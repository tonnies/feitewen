/**
 * One Durable Object per Notion page. It debounces change notifications and
 * runs one reconcile at a time for that article.
 */
import { DurableObject } from "cloudflare:workers";
import { EmDashApi } from "./emdash";
import { NotionApi } from "./notion";
import { readArticle } from "./props";
import { isTransient, reconcile, type Config, type Deps } from "./reconcile";
import type { Env, SyncState } from "./types";

const MAX_ATTEMPTS = 5;

export function configFromEnv(env: Env): Config {
	return {
		databaseId: env.NOTION_DATABASE_ID,
		dataSourceId: env.NOTION_DATA_SOURCE_ID,
		siteUrl: env.EMDASH_URL,
		articlePath: env.ARTICLE_PATH,
		collection: env.COLLECTION,
	};
}

export function emdashFromEnv(env: Env): EmDashApi {
	const binding = env.EMDASH;
	return new EmDashApi(
		env.EMDASH_URL,
		env.EMDASH_TOKEN,
		env.COLLECTION,
		binding ? (req) => binding.fetch(req) : (req) => fetch(req),
	);
}

export class ArticleSync extends DurableObject<Env> {
	/** Called for every Notion change to this page. Sets or moves the alarm. */
	async notify(pageId: string): Promise<{ delaySeconds: number | null }> {
		await this.ctx.storage.put("pageId", pageId);
		const notion = new NotionApi(this.env.NOTION_TOKEN);
		const page = await notion.getPage(pageId);
		const config = configFromEnv(this.env);
		const article = readArticle(page, config.databaseId, config.dataSourceId);
		if (!article.inDatabase) return { delaySeconds: null };

		const onSite = article.site === "Live" || article.site === "Scheduled";
		let delaySeconds: number | null;
		if (article.status === "Publish" && onSite && !article.archived) {
			// Live article being edited: wait until the writer has been quiet for a while.
			delaySeconds = Number(this.env.LIVE_EDIT_DELAY_SECONDS) || 300;
		} else if (article.status === "Publish" || onSite || article.site === "Error") {
			// First publish, or taking an article off the site: act soon.
			delaySeconds = Number(this.env.FIRST_PUBLISH_DELAY_SECONDS) || 20;
		} else {
			delaySeconds = null;
		}
		if (delaySeconds !== null) {
			await this.ctx.storage.put("attempts", 0);
			await this.ctx.storage.setAlarm(Date.now() + delaySeconds * 1000);
		}
		return { delaySeconds };
	}

	async alarm(): Promise<void> {
		const pageId = await this.ctx.storage.get<string>("pageId");
		if (!pageId) return;
		const attempts = (await this.ctx.storage.get<number>("attempts")) ?? 0;
		try {
			const outcome = await reconcile(pageId, this.deps());
			console.log(JSON.stringify({ pageId, outcome }));
			await this.ctx.storage.put("attempts", 0);
		} catch (err) {
			console.error(JSON.stringify({ pageId, attempt: attempts + 1, error: String(err) }));
			if (isTransient(err) && attempts + 1 < MAX_ATTEMPTS) {
				await this.ctx.storage.put("attempts", attempts + 1);
				await this.ctx.storage.setAlarm(Date.now() + 30_000 * 2 ** attempts);
				return;
			}
			await this.ctx.storage.put("attempts", 0);
			try {
				await new NotionApi(this.env.NOTION_TOKEN).updatePage(pageId, {
					Site: { select: { name: "Error" } },
					"Site message": {
						rich_text: [
							{
								type: "text",
								text: { content: `The sync could not reach the site or Notion: ${String(err)}`.slice(0, 2000) },
							},
						],
					},
				});
			} catch {
				// Nothing more to do; the hourly run will try again after the next edit.
			}
		}
	}

	private deps(): Deps {
		const storage = this.ctx.storage;
		return {
			notion: new NotionApi(this.env.NOTION_TOKEN),
			emdash: emdashFromEnv(this.env),
			config: configFromEnv(this.env),
			loadState: async () => (await storage.get<SyncState>("state")) ?? {},
			saveState: (state) => storage.put("state", state),
			downloadFile: async (url) => {
				const res = await fetch(url);
				if (!res.ok) throw new Error(`Could not download image (${res.status})`);
				return res.blob();
			},
			now: () => new Date(),
		};
	}
}
