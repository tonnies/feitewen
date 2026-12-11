import { normalizeId, type NotionPage } from "./notion";
import type { ArticleInput, ArticleStatus, NotionFile, SiteState } from "./types";

/** Notion property names in the "Feite Wen articles" database. */
export const P = {
	title: "Title",
	status: "Status",
	excerpt: "Excerpt",
	category: "Category",
	tags: "Tags",
	featuredImage: "Featured image",
	seoTitle: "SEO Title",
	seoDescription: "SEO Description",
	slug: "Slug",
	publishDate: "Publish date",
	site: "Site",
	siteMessage: "Site message",
	liveUrl: "Live URL",
	lastPublished: "Last published",
	emdashId: "EmDash ID",
	emdashRev: "EmDash rev",
} as const;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Prop = Record<string, any> | undefined;

export function plainText(richText: unknown): string {
	if (!Array.isArray(richText)) return "";
	return richText.map((t) => (typeof t?.plain_text === "string" ? t.plain_text : "")).join("");
}

function text(prop: Prop): string {
	if (!prop) return "";
	if (prop.type === "title") return plainText(prop.title).trim();
	if (prop.type === "rich_text") return plainText(prop.rich_text).trim();
	return "";
}

function selectName(prop: Prop): string | null {
	if (!prop) return null;
	if (prop.type === "select") return prop.select?.name ?? null;
	if (prop.type === "status") return prop.status?.name ?? null;
	return null;
}

/** Turn a Notion file object into a cache key and a download URL. */
export function notionFile(file: Prop, ownerId: string): NotionFile | null {
	if (!file) return null;
	const url: string | undefined = file.type === "external" ? file.external?.url : file.file?.url;
	if (!url) return null;
	let path = url;
	try {
		path = new URL(url).pathname;
	} catch {
		// keep the raw value
	}
	const name = typeof file.name === "string" && file.name ? file.name : path.split("/").pop() || "image";
	return { key: `${normalizeId(ownerId)}:${path}`, url, name };
}

export function readArticle(page: NotionPage, databaseId: string, dataSourceId: string): ArticleInput {
	const props: Record<string, Prop> = page.properties ?? {};
	const parent = page.parent ?? {};
	const parentIds = [parent.database_id, parent.data_source_id].map(normalizeId);
	const inDatabase =
		parentIds.includes(normalizeId(databaseId)) || parentIds.includes(normalizeId(dataSourceId));

	const status = selectName(props[P.status]);
	const files = props[P.featuredImage]?.files;
	const date = props[P.publishDate]?.date;

	return {
		pageId: page.id,
		archived: Boolean(page.archived || page.in_trash),
		inDatabase,
		lastEditedTime: page.last_edited_time ?? "",
		title: text(props[P.title]),
		status: status === "Idea" || status === "Draft" || status === "Publish" ? (status as ArticleStatus) : null,
		excerpt: text(props[P.excerpt]),
		category: selectName(props[P.category]),
		tags: Array.isArray(props[P.tags]?.multi_select)
			? props[P.tags]!.multi_select.map((t: { name: string }) => t.name).filter(Boolean)
			: [],
		featuredImage: Array.isArray(files) && files.length > 0 ? notionFile(files[0], page.id) : null,
		seoTitle: text(props[P.seoTitle]),
		seoDescription: text(props[P.seoDescription]),
		slug: text(props[P.slug]),
		publishDate: date?.start ? { start: date.start, hasTime: date.start.includes("T") } : null,
		site: (selectName(props[P.site]) as SiteState | null) ?? null,
		emdashId: text(props[P.emdashId]),
		emdashRev: text(props[P.emdashRev]),
	};
}

function richText(value: string) {
	return { rich_text: value ? [{ type: "text", text: { content: value.slice(0, 2000) } }] : [] };
}

export interface WriteBack {
	site?: SiteState;
	message?: string;
	liveUrl?: string | null;
	lastPublished?: string | null;
	emdashId?: string;
	emdashRev?: string;
	slug?: string;
	publishDate?: string;
}

/** Notion property payload for the fields the sync owns. */
export function writeBackProperties(w: WriteBack): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	if (w.site !== undefined) out[P.site] = { select: { name: w.site } };
	if (w.message !== undefined) out[P.siteMessage] = richText(w.message);
	if (w.liveUrl !== undefined) out[P.liveUrl] = { url: w.liveUrl };
	if (w.lastPublished !== undefined) {
		out[P.lastPublished] = { date: w.lastPublished ? { start: w.lastPublished } : null };
	}
	if (w.emdashId !== undefined) out[P.emdashId] = richText(w.emdashId);
	if (w.emdashRev !== undefined) out[P.emdashRev] = richText(w.emdashRev);
	if (w.slug !== undefined) out[P.slug] = richText(w.slug);
	if (w.publishDate !== undefined) out[P.publishDate] = { date: { start: w.publishDate } };
	return out;
}

/** URL-safe slug from a title: lowercase ASCII, words joined by hyphens. */
export function slugify(input: string): string {
	return input
		.normalize("NFKD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase()
		.replace(/['’]/g, "")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 80)
		.replace(/-+$/g, "");
}
