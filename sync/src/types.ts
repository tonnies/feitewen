/** Configuration read from Worker vars and secrets. */
export interface Env {
	ARTICLES: DurableObjectNamespace<import("./article-sync").ArticleSync>;
	/** Optional service binding to the EmDash site Worker. Used instead of the public URL when present. */
	EMDASH?: Fetcher;
	EMDASH_URL: string;
	ARTICLE_PATH: string;
	COLLECTION: string;
	NOTION_DATA_SOURCE_ID: string;
	NOTION_DATABASE_ID: string;
	LIVE_EDIT_DELAY_SECONDS: string;
	FIRST_PUBLISH_DELAY_SECONDS: string;
	NOTION_TOKEN: string;
	EMDASH_TOKEN: string;
	NOTION_WEBHOOK_TOKEN?: string;
}

export type ArticleStatus = "Idea" | "Draft" | "Publish";
export type SiteState = "Not on site" | "Live" | "Scheduled" | "Error";

export interface NotionFile {
	/** Stable identity for caching uploads; excludes Notion's expiring query string. */
	key: string;
	url: string;
	name: string;
}

/** An article as read from its Notion page properties. */
export interface ArticleInput {
	pageId: string;
	archived: boolean;
	inDatabase: boolean;
	lastEditedTime: string;
	title: string;
	status: ArticleStatus | null;
	excerpt: string;
	category: string | null;
	tags: string[];
	featuredImage: NotionFile | null;
	seoTitle: string;
	seoDescription: string;
	slug: string;
	publishDate: { start: string; hasTime: boolean } | null;
	site: SiteState | null;
	emdashId: string;
	emdashRev: string;
}

/** EmDash media value stored in an image field. */
export interface MediaValue {
	provider: "local";
	id: string;
	src: string;
	filename?: string;
	mimeType?: string;
	width?: number;
	height?: number;
	alt?: string;
}

/** What the Durable Object remembers between runs for one article. */
export interface SyncState {
	emdashId?: string;
	/** Hash of the Notion input that was last published successfully. */
	hash?: string;
	/** publishedAt as last written back to Notion's Publish date. */
	publishedAt?: string;
	/** Uploaded media by NotionFile.key. */
	media?: Record<string, MediaValue>;
}

export interface PortableTextSpan {
	_type: "span";
	_key: string;
	text: string;
	marks: string[];
}

export interface PortableTextBlock {
	_type: string;
	_key: string;
	[key: string]: unknown;
}
