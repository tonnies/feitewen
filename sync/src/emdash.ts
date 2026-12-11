/**
 * Minimal client for the EmDash REST API (/_emdash/api), authenticated with a
 * personal access token. Shapes follow emdash 1.7.1's OpenAPI schemas.
 */
import type { MediaValue } from "./types";

export class EmDashError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string,
	) {
		super(message);
		this.name = "EmDashError";
	}

	get transient(): boolean {
		return this.status === 429 || this.status >= 500 || this.status === 0;
	}
}

export interface ContentItem {
	id: string;
	slug: string | null;
	status: string;
	data: Record<string, unknown>;
	publishedAt: string | null;
	scheduledAt: string | null;
	liveRevisionId: string | null;
	draftRevisionId?: string | null;
}

export interface ContentResult {
	item: ContentItem;
	_rev?: string;
}

export interface MediaItem {
	id: string;
	filename: string;
	mimeType: string;
	width: number | null;
	height: number | null;
	storageKey: string;
}

export interface SaveBody {
	data?: Record<string, unknown>;
	slug?: string | null;
	seo?: { title?: string | null; description?: string | null };
	taxonomies?: Record<string, string[]>;
	_rev?: string;
}

type Fetcher = (request: Request) => Promise<Response>;

export class EmDashApi {
	private readonly base: string;

	constructor(
		baseUrl: string,
		private readonly token: string,
		private readonly collection: string,
		private readonly fetcher: Fetcher = (r) => fetch(r),
	) {
		this.base = `${baseUrl.replace(/\/+$/, "")}/_emdash/api`;
	}

	private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
		const isForm = body instanceof FormData;
		const headers: Record<string, string> = { Authorization: `Bearer ${this.token}` };
		if (body !== undefined && !isForm) headers["Content-Type"] = "application/json";
		let res: Response;
		try {
			res = await this.fetcher(
				new Request(`${this.base}${path}`, {
					method,
					headers,
					body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
				}),
			);
		} catch (err) {
			throw new EmDashError(0, "NETWORK", `EmDash ${method} ${path}: ${String(err)}`);
		}
		const json = (await res.json().catch(() => null)) as
			| { success?: boolean; data?: T; error?: { code?: string; message?: string } }
			| null;
		if (!res.ok || !json || json.success === false) {
			throw new EmDashError(
				res.status,
				json?.error?.code ?? "HTTP_ERROR",
				json?.error?.message ?? `EmDash ${method} ${path} failed with ${res.status}`,
			);
		}
		return json.data as T;
	}

	private contentPath(id?: string, action?: string): string {
		let path = `/content/${encodeURIComponent(this.collection)}`;
		if (id) path += `/${encodeURIComponent(id)}`;
		if (action) path += `/${action}`;
		return path;
	}

	async get(id: string): Promise<ContentResult | null> {
		try {
			return await this.request<ContentResult>("GET", this.contentPath(id));
		} catch (err) {
			if (err instanceof EmDashError && err.status === 404) return null;
			throw err;
		}
	}

	/** Finds the entry created for a Notion page through the indexed notion_id field. */
	async findByNotionId(notionId: string): Promise<ContentItem | null> {
		const qs = new URLSearchParams({
			status: "all",
			limit: "1",
			fieldFilters: JSON.stringify({ notion_id: notionId }),
		});
		const res = await this.request<{ items: ContentItem[] }>("GET", `${this.contentPath()}?${qs}`);
		return res.items[0] ?? null;
	}

	create(body: SaveBody): Promise<ContentResult> {
		return this.request("POST", this.contentPath(), body);
	}

	update(id: string, body: SaveBody): Promise<ContentResult> {
		return this.request("PUT", this.contentPath(id), body);
	}

	publish(id: string, rev?: string, publishedAt?: string): Promise<ContentResult> {
		return this.request("POST", this.contentPath(id, "publish"), {
			...(rev ? { _rev: rev } : {}),
			...(publishedAt ? { publishedAt } : {}),
		});
	}

	schedule(id: string, scheduledAt: string, rev?: string): Promise<ContentResult> {
		return this.request("POST", this.contentPath(id, "schedule"), {
			scheduledAt,
			...(rev ? { _rev: rev } : {}),
		});
	}

	unschedule(id: string): Promise<ContentResult> {
		return this.request("DELETE", this.contentPath(id, "schedule"));
	}

	unpublish(id: string, rev?: string): Promise<ContentResult> {
		return this.request("POST", this.contentPath(id, "unpublish"), rev ? { _rev: rev } : {});
	}

	/** Creates a taxonomy term if it does not exist yet. */
	async ensureTerm(taxonomy: string, slug: string, label: string): Promise<void> {
		const path = `/taxonomies/${encodeURIComponent(taxonomy)}/terms`;
		try {
			await this.request("GET", `${path}/${encodeURIComponent(slug)}`);
			return;
		} catch (err) {
			if (!(err instanceof EmDashError && err.status === 404)) throw err;
		}
		try {
			await this.request("POST", path, { slug, label });
		} catch (err) {
			// Another run may have created it in the meantime.
			if (!(err instanceof EmDashError && err.status === 409)) throw err;
		}
	}

	async uploadMedia(file: Blob, filename: string, alt?: string): Promise<MediaValue> {
		const form = new FormData();
		form.set("file", file, filename);
		form.set("deduplicate", "true");
		if (alt) form.set("alt", alt);
		const res = await this.request<{ item: MediaItem }>("POST", "/media", form);
		const item = res.item;
		return {
			provider: "local",
			id: item.id,
			src: `/_emdash/api/media/file/${item.storageKey}`,
			filename: item.filename,
			mimeType: item.mimeType,
			...(item.width ? { width: item.width } : {}),
			...(item.height ? { height: item.height } : {}),
			...(alt ? { alt } : {}),
		};
	}
}
