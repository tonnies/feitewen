/**
 * Minimal Notion REST client for the endpoints the sync uses.
 * API version 2025-09-03 (databases expose data sources).
 */

export const NOTION_VERSION = "2025-09-03";

export class NotionError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string,
	) {
		super(message);
		this.name = "NotionError";
	}

	get transient(): boolean {
		return this.status === 429 || this.status >= 500;
	}
}

export interface NotionBlock {
	id: string;
	type: string;
	has_children: boolean;
	in_trash?: boolean;
	[key: string]: unknown;
	children?: NotionBlock[];
}

// Notion returns loosely typed JSON; the sync reads it defensively.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type NotionPage = Record<string, any>;

type FetchFn = typeof fetch;

export class NotionApi {
	constructor(
		private readonly token: string,
		private readonly fetchFn: FetchFn = (input, init) => fetch(input, init),
	) {}

	private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
		for (let attempt = 0; ; attempt++) {
			const res = await this.fetchFn(`https://api.notion.com/v1/${path}`, {
				method,
				headers: {
					Authorization: `Bearer ${this.token}`,
					"Notion-Version": NOTION_VERSION,
					"Content-Type": "application/json",
				},
				body: body === undefined ? undefined : JSON.stringify(body),
			});
			if (res.status === 429 && attempt < 3) {
				const wait = Number(res.headers.get("Retry-After") ?? "1");
				await sleep(Math.min(Math.max(wait, 1), 10) * 1000);
				continue;
			}
			const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
			if (!res.ok) {
				throw new NotionError(
					res.status,
					String(json.code ?? "unknown"),
					`Notion ${method} ${path}: ${String(json.message ?? res.statusText)}`,
				);
			}
			return json as T;
		}
	}

	getPage(pageId: string): Promise<NotionPage> {
		return this.request("GET", `pages/${pageId}`);
	}

	updatePage(pageId: string, properties: Record<string, unknown>): Promise<NotionPage> {
		return this.request("PATCH", `pages/${pageId}`, { properties });
	}

	/** All children of a block, with nested children loaded where Notion says they exist. */
	async getBlockTree(blockId: string, depth = 0): Promise<NotionBlock[]> {
		const blocks: NotionBlock[] = [];
		let cursor: string | undefined;
		do {
			const qs = new URLSearchParams({ page_size: "100" });
			if (cursor) qs.set("start_cursor", cursor);
			const res = await this.request<{
				results: NotionBlock[];
				has_more: boolean;
				next_cursor: string | null;
			}>("GET", `blocks/${blockId}/children?${qs}`);
			blocks.push(...res.results);
			cursor = res.has_more && res.next_cursor ? res.next_cursor : undefined;
		} while (cursor);

		if (depth < 4) {
			for (const block of blocks) {
				// Child pages and databases are separate documents, not article content.
				if (block.has_children && block.type !== "child_page" && block.type !== "child_database") {
					block.children = await this.getBlockTree(block.id, depth + 1);
				}
			}
		}
		return blocks;
	}

	/** Pages in the data source edited at or after `since`. */
	async queryEditedSince(dataSourceId: string, since: string): Promise<NotionPage[]> {
		const pages: NotionPage[] = [];
		let cursor: string | undefined;
		do {
			const res = await this.request<{
				results: NotionPage[];
				has_more: boolean;
				next_cursor: string | null;
			}>("POST", `data_sources/${dataSourceId}/query`, {
				page_size: 100,
				start_cursor: cursor,
				filter: { timestamp: "last_edited_time", last_edited_time: { on_or_after: since } },
			});
			pages.push(...res.results);
			cursor = res.has_more && res.next_cursor ? res.next_cursor : undefined;
		} while (cursor);
		return pages;
	}
}

export function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Notion ids appear with and without dashes; compare them in one form. */
export function normalizeId(id: string | undefined | null): string {
	return (id ?? "").replace(/-/g, "").toLowerCase();
}
