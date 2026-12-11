/**
 * Brings one EmDash article in line with its Notion page.
 *
 * Notion is where people write; EmDash serves the site. Status decides:
 *   Idea / Draft  -> not on the site (unpublished if it was live)
 *   Publish       -> created or updated in EmDash and published
 */
import { attachMedia, notionToPortableText } from "./convert";
import { EmDashApi, EmDashError, type ContentResult, type SaveBody } from "./emdash";
import { NotionApi, NotionError } from "./notion";
import { readArticle, slugify, writeBackProperties, type WriteBack } from "./props";
import type { ArticleInput, MediaValue, SyncState } from "./types";

export interface Config {
	databaseId: string;
	dataSourceId: string;
	siteUrl: string;
	articlePath: string;
	collection: string;
}

export interface Deps {
	notion: NotionApi;
	emdash: EmDashApi;
	config: Config;
	loadState(): Promise<SyncState>;
	saveState(state: SyncState): Promise<void>;
	downloadFile(url: string): Promise<Blob>;
	now(): Date;
}

export type Outcome =
	| "ignored"
	| "unchanged"
	| "published"
	| "scheduled"
	| "unpublished"
	| "not-on-site"
	| "error";

/** Category labels in Notion mapped to EmDash term slugs. */
export function categorySlug(label: string): string {
	return slugify(label);
}

/** A problem the writer has to fix in Notion; retrying will not help. */
export class ArticleProblem extends Error {}

export async function reconcile(pageId: string, deps: Deps): Promise<Outcome> {
	const { notion, config } = deps;
	const page = await notion.getPage(pageId);
	const article = readArticle(page, config.databaseId, config.dataSourceId);
	if (!article.inDatabase) return "ignored";

	const state = await deps.loadState();
	try {
		if (article.archived || article.status !== "Publish") {
			return await takeDown(article, state, deps);
		}
		return await publish(article, state, deps);
	} catch (err) {
		if (isTransient(err)) throw err;
		const message =
			err instanceof ArticleProblem || err instanceof EmDashError
				? err.message
				: `Unexpected error: ${String(err instanceof Error ? err.message : err)}`;
		if (!article.archived) {
			await notion.updatePage(pageId, writeBackProperties({ site: "Error", message }));
		}
		return "error";
	}
}

export function isTransient(err: unknown): boolean {
	return (err instanceof EmDashError || err instanceof NotionError) && err.transient;
}

async function takeDown(article: ArticleInput, state: SyncState, deps: Deps): Promise<Outcome> {
	const emdashId = article.emdashId || state.emdashId;
	const wasOnSite = article.site === "Live" || article.site === "Scheduled";
	if (emdashId && (wasOnSite || article.site === "Error")) {
		const current = await deps.emdash.get(emdashId);
		if (current?.item.scheduledAt) await deps.emdash.unschedule(emdashId);
		if (current && current.item.status === "published") {
			const res = await deps.emdash.unpublish(emdashId, current._rev);
			if (!article.archived) {
				await deps.notion.updatePage(
					article.pageId,
					writeBackProperties({
						site: "Not on site",
						message: "",
						liveUrl: null,
						emdashRev: res._rev ?? "",
					}),
				);
			}
			await deps.saveState({ ...state, emdashId, hash: undefined });
			return "unpublished";
		}
	}
	if (!article.archived && article.site && article.site !== "Not on site") {
		await deps.notion.updatePage(
			article.pageId,
			writeBackProperties({ site: "Not on site", message: "", liveUrl: null }),
		);
	}
	if (state.hash) await deps.saveState({ ...state, hash: undefined });
	return "not-on-site";
}

/** The publish moment the writer asked for, or null for "now". */
export function requestedPublishTime(
	article: ArticleInput,
	state: SyncState,
	now: Date,
): { at: Date; future: boolean } | null {
	const pd = article.publishDate;
	if (!pd) return null;
	// The sync writes the first publish time back; that value is not a request.
	if (state.publishedAt && sameInstant(pd.start, state.publishedAt)) return null;
	const at = new Date(pd.hasTime ? pd.start : `${pd.start}T00:00:00+02:00`);
	if (Number.isNaN(at.getTime())) return null;
	if (!pd.hasTime && pd.start === johannesburgDate(now)) return null;
	return { at, future: at.getTime() > now.getTime() + 60_000 };
}

function sameInstant(a: string, b: string): boolean {
	const ta = new Date(a).getTime();
	const tb = new Date(b).getTime();
	// Notion stores times to the minute, so compare at that precision.
	return !Number.isNaN(ta) && !Number.isNaN(tb) && Math.floor(ta / 60_000) === Math.floor(tb / 60_000);
}

function johannesburgDate(d: Date): string {
	return new Date(d.getTime() + 2 * 3600_000).toISOString().slice(0, 10);
}

async function sha256(value: unknown): Promise<string> {
	const bytes = new TextEncoder().encode(JSON.stringify(value));
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function publish(article: ArticleInput, state: SyncState, deps: Deps): Promise<Outcome> {
	const { emdash, notion, config } = deps;
	const now = deps.now();

	if (!article.title) throw new ArticleProblem("The article needs a title before it can be published.");
	const slug = slugify(article.slug || article.title);
	if (!slug) throw new ArticleProblem("Could not make a web address from the title; fill in Slug.");

	const tree = await notion.getBlockTree(article.pageId);
	const body = notionToPortableText(tree);
	const when = requestedPublishTime(article, state, now);

	const input = {
		title: article.title,
		excerpt: article.excerpt,
		body: body.blocks,
		featuredImage: article.featuredImage?.key ?? null,
		category: article.category,
		tags: article.tags,
		seoTitle: article.seoTitle,
		seoDescription: article.seoDescription,
		slug,
		when: when?.at.toISOString() ?? null,
	};
	const hash = await sha256(input);
	const onSite = article.site === "Live" || article.site === "Scheduled";
	if (state.hash === hash && onSite && (article.emdashId || state.emdashId)) return "unchanged";

	// Upload images that are new since the last publish.
	const media: Record<string, MediaValue> = { ...(state.media ?? {}) };
	const files = [...(article.featuredImage ? [article.featuredImage] : []), ...body.images];
	for (const file of files) {
		if (media[file.key]) continue;
		const blob = await deps.downloadFile(file.url);
		media[file.key] = await emdash.uploadMedia(blob, file.name);
	}
	await deps.saveState({ ...state, media });

	const data: Record<string, unknown> = {
		title: article.title,
		excerpt: article.excerpt || null,
		content: attachMedia(body.blocks, media),
		featured_image: article.featuredImage ? media[article.featuredImage.key] : null,
		notion_id: article.pageId,
	};

	const taxonomies: Record<string, string[]> = { category: [], tag: [] };
	if (article.category) {
		const termSlug = categorySlug(article.category);
		await emdash.ensureTerm("category", termSlug, article.category);
		taxonomies.category!.push(termSlug);
	}
	for (const tag of article.tags) {
		const tagSlug = slugify(tag);
		if (!tagSlug) continue;
		await emdash.ensureTerm("tag", tagSlug, tag);
		taxonomies.tag!.push(tagSlug);
	}

	const save: SaveBody = {
		data,
		slug,
		seo: { title: article.seoTitle || null, description: article.seoDescription || null },
		taxonomies,
	};

	// Find the EmDash entry: Notion's record first, then our own, then by notion_id.
	let emdashId = article.emdashId || state.emdashId || "";
	let current: ContentResult | null = emdashId ? await emdash.get(emdashId) : null;
	if (!current) {
		const found = await emdash.findByNotionId(article.pageId);
		if (found) {
			emdashId = found.id;
			current = await emdash.get(found.id);
		}
	}

	let saved: ContentResult;
	if (current) {
		// A changed revision means someone edited the article in the EmDash admin.
		// Clearing "EmDash rev" in Notion tells the sync to overwrite it.
		if (article.emdashRev && current._rev && current._rev !== article.emdashRev) {
			throw new ArticleProblem(
				"This article was changed in the EmDash admin since it was last published from Notion. " +
					'Copy any changes you want to keep into Notion, then clear "EmDash rev" to publish over them.',
			);
		}
		saved = await emdash.update(current.item.id, { ...save, _rev: current._rev });
	} else {
		saved = await emdash.create(save);
	}
	emdashId = saved.item.id;

	let outcome: Outcome;
	let final: ContentResult;
	if (when?.future) {
		final = await emdash.schedule(emdashId, when.at.toISOString(), saved._rev);
		outcome = "scheduled";
	} else {
		if (saved.item.scheduledAt) await emdash.unschedule(emdashId);
		final = await emdash.publish(emdashId, undefined, when?.at.toISOString());
		outcome = "published";
	}

	const publishedAt = final.item.publishedAt ?? when?.at.toISOString() ?? now.toISOString();
	const liveSlug = final.item.slug ?? slug;
	const write: WriteBack = {
		site: outcome === "scheduled" ? "Scheduled" : "Live",
		message:
			body.skipped.length > 0
				? `Published without these Notion blocks, which the site can't show: ${[...new Set(body.skipped)].join(", ")}.`
				: "",
		liveUrl: `${config.siteUrl.replace(/\/+$/, "")}${config.articlePath}${liveSlug}`,
		lastPublished: outcome === "published" ? now.toISOString() : undefined,
		emdashId,
		emdashRev: final._rev ?? "",
	};
	if (!article.slug) write.slug = slug;
	if (!article.publishDate && outcome === "published") write.publishDate = publishedAt;
	await notion.updatePage(article.pageId, writeBackProperties(write));

	await deps.saveState({
		emdashId,
		hash,
		media,
		publishedAt: write.publishDate ?? state.publishedAt,
	});
	return outcome;
}
