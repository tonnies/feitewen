import { beforeEach, describe, expect, it } from "vitest";
import { EmDashApi } from "../src/emdash";
import { NotionApi } from "../src/notion";
import { reconcile, requestedPublishTime, type Deps } from "../src/reconcile";
import type { ArticleInput, SyncState } from "../src/types";

const DB = "db000000000000000000000000000001";
const DS = "ds000000000000000000000000000001";
const PAGE = "page0000-0000-0000-0000-000000000001";

// ---------- fake Notion ----------
type Props = Record<string, unknown>;
const rich = (s: string) => ({ type: "rich_text", rich_text: s ? [{ plain_text: s }] : [] });

function notionPage(over: Partial<Record<string, unknown>> = {}): { props: Props; blocks: unknown[]; archived: boolean } {
	return {
		archived: false,
		props: {
			Title: { type: "title", title: [{ plain_text: "Cow Elected Mayor" }] },
			Status: { type: "status", status: { name: "Publish" } },
			Excerpt: rich("Landslide win."),
			Category: { type: "select", select: { name: "Politics" } },
			Tags: { type: "multi_select", multi_select: [{ name: "Farm Life" }] },
			"Featured image": { type: "files", files: [] },
			"SEO Title": rich(""),
			"SEO Description": rich(""),
			Slug: rich(""),
			"Publish date": { type: "date", date: null },
			Site: { type: "select", select: null },
			"EmDash ID": rich(""),
			"EmDash rev": rich(""),
			...over,
		},
		blocks: [
			{
				id: "b1",
				type: "paragraph",
				has_children: false,
				paragraph: { rich_text: [{ plain_text: "Moo.", annotations: {} }] },
			},
		],
	};
}

function fakeNotion(page: ReturnType<typeof notionPage>) {
	const updates: Props[] = [];
	const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		const path = url.pathname.replace("/v1/", "");
		if (path.startsWith("pages/") && (!init?.method || init.method === "GET")) {
			return Response.json({
				object: "page",
				id: PAGE,
				archived: page.archived,
				parent: { type: "data_source_id", data_source_id: DS, database_id: DB },
				last_edited_time: "2026-12-11T10:00:00.000Z",
				properties: page.props,
			});
		}
		if (path.startsWith("pages/") && init?.method === "PATCH") {
			const body = JSON.parse(String(init.body)) as { properties: Props };
			updates.push(body.properties);
			// Mirror the write into the page, the way Notion would.
			for (const [name, value] of Object.entries(body.properties)) {
				const v = value as Record<string, unknown>;
				if ("rich_text" in v) {
					page.props[name] = rich(((v.rich_text as { text: { content: string } }[])[0]?.text.content) ?? "");
				} else if ("select" in v) page.props[name] = { type: "select", select: v.select };
				else if ("date" in v) page.props[name] = { type: "date", date: v.date };
				else if ("url" in v) page.props[name] = { type: "url", url: v.url };
			}
			return Response.json({ object: "page", id: PAGE });
		}
		if (path.startsWith("blocks/")) {
			return Response.json({ results: page.blocks, has_more: false, next_cursor: null });
		}
		return Response.json({ message: "not found" }, { status: 404 });
	}) as typeof fetch;
	return { api: new NotionApi("token", fetchFn), updates };
}

// ---------- fake EmDash ----------
interface Entry {
	id: string;
	slug: string;
	status: string;
	data: Record<string, unknown>;
	publishedAt: string | null;
	scheduledAt: string | null;
	version: number;
	seo?: unknown;
	taxonomies?: unknown;
}

function fakeEmDash() {
	const entries = new Map<string, Entry>();
	const terms = new Set<string>();
	const calls: string[] = [];
	let n = 0;
	const ok = (data: unknown) => Response.json({ success: true, data });
	const err = (status: number, code: string) => Response.json({ success: false, error: { code, message: code } }, { status });
	const result = (e: Entry) => ok({ item: { ...e, liveRevisionId: null }, _rev: `rev${e.version}` });

	const fetcher = async (req: Request) => {
		const url = new URL(req.url);
		const path = url.pathname.replace("/_emdash/api", "");
		calls.push(`${req.method} ${path}`);
		const body = req.method === "GET" || req.method === "DELETE" ? null : await req.clone().json().catch(() => null);
		let m: RegExpMatchArray | null;

		if (path === "/media" && req.method === "POST") {
			return ok({ item: { id: `M${++n}`, filename: "f.jpg", mimeType: "image/jpeg", width: 10, height: 5, storageKey: `k${n}.jpg` } });
		}
		if ((m = path.match(/^\/taxonomies\/(\w+)\/terms\/(.+)$/))) {
			return terms.has(`${m[1]}:${m[2]}`) ? ok({ term: {} }) : err(404, "NOT_FOUND");
		}
		if ((m = path.match(/^\/taxonomies\/(\w+)\/terms$/)) && req.method === "POST") {
			terms.add(`${m[1]}:${(body as { slug: string }).slug}`);
			return ok({ term: {} });
		}
		if (path === "/content/posts" && req.method === "GET") {
			const filter = JSON.parse(url.searchParams.get("fieldFilters") ?? "{}") as { notion_id?: string };
			return ok({ items: [...entries.values()].filter((e) => e.data.notion_id === filter.notion_id) });
		}
		if (path === "/content/posts" && req.method === "POST") {
			const b = body as { data: Record<string, unknown>; slug: string };
			const e: Entry = { id: `E${++n}`, slug: b.slug, status: "draft", data: b.data, publishedAt: null, scheduledAt: null, version: 1 };
			entries.set(e.id, e);
			return result(e);
		}
		if ((m = path.match(/^\/content\/posts\/(\w+)(?:\/(\w+))?$/))) {
			const e = entries.get(m[1]!);
			if (!e) return err(404, "NOT_FOUND");
			const action = m[2];
			const b = (body ?? {}) as Record<string, unknown>;
			if (b._rev && b._rev !== `rev${e.version}`) return err(409, "CONFLICT");
			if (!action && req.method === "GET") return result(e);
			if (!action && req.method === "PUT") Object.assign(e, { data: b.data, slug: b.slug });
			else if (action === "publish") Object.assign(e, { status: "published", publishedAt: (b.publishedAt as string) ?? e.publishedAt ?? "2026-12-11T10:05:00.000Z" });
			else if (action === "schedule" && req.method === "POST") Object.assign(e, { status: "scheduled", scheduledAt: b.scheduledAt });
			else if (action === "schedule" && req.method === "DELETE") Object.assign(e, { scheduledAt: null, status: e.publishedAt ? "published" : "draft" });
			else if (action === "unpublish") Object.assign(e, { status: "draft" });
			e.version++;
			return result(e);
		}
		return err(404, "NOT_FOUND");
	};
	return { api: new EmDashApi("https://feitewen.test", "tok", "posts", fetcher), entries, terms, calls };
}

// ---------- harness ----------
function setup(page = notionPage()) {
	const notion = fakeNotion(page);
	const emdash = fakeEmDash();
	let state: SyncState = {};
	const deps: Deps = {
		notion: notion.api,
		emdash: emdash.api,
		config: { databaseId: DB, dataSourceId: DS, siteUrl: "https://feitewen.test", articlePath: "/posts/", collection: "posts" },
		loadState: async () => structuredClone(state),
		saveState: async (s) => {
			state = structuredClone(s);
		},
		downloadFile: async () => new Blob(["img"], { type: "image/jpeg" }),
		now: () => new Date("2026-12-11T10:05:00.000Z"),
	};
	return { page, notion, emdash, deps, state: () => state };
}

const prop = (page: ReturnType<typeof notionPage>, name: string) => page.props[name] as Record<string, any>;

describe("reconcile", () => {
	let t: ReturnType<typeof setup>;
	beforeEach(() => {
		t = setup();
	});

	it("creates and publishes a new article and writes the result back to Notion", async () => {
		expect(await reconcile(PAGE, t.deps)).toBe("published");
		const entry = [...t.emdash.entries.values()][0]!;
		expect(entry.status).toBe("published");
		expect(entry.slug).toBe("cow-elected-mayor");
		expect(entry.data).toMatchObject({ title: "Cow Elected Mayor", excerpt: "Landslide win.", notion_id: PAGE });
		expect(t.emdash.terms.has("tag:farm-life")).toBe(true);
		expect(t.emdash.terms.has("category:politics")).toBe(true);

		expect(prop(t.page, "Site").select.name).toBe("Live");
		expect(prop(t.page, "Live URL").url).toBe("https://feitewen.test/posts/cow-elected-mayor");
		expect(prop(t.page, "EmDash ID").rich_text[0].plain_text).toBe(entry.id);
		expect(prop(t.page, "Slug").rich_text[0].plain_text).toBe("cow-elected-mayor");
		expect(prop(t.page, "Publish date").date.start).toBe("2026-12-11T10:05:00.000Z");
	});

	it("does nothing on a second run when nothing changed", async () => {
		await reconcile(PAGE, t.deps);
		const before = t.emdash.calls.length;
		expect(await reconcile(PAGE, t.deps)).toBe("unchanged");
		expect(t.emdash.calls.length).toBe(before);
	});

	it("updates the live article after an edit", async () => {
		await reconcile(PAGE, t.deps);
		t.page.blocks[0] = { id: "b1", type: "paragraph", has_children: false, paragraph: { rich_text: [{ plain_text: "Moo moo.", annotations: {} }] } };
		expect(await reconcile(PAGE, t.deps)).toBe("published");
		const entry = [...t.emdash.entries.values()][0]!;
		expect(t.emdash.entries.size).toBe(1);
		expect(JSON.stringify(entry.data.content)).toContain("Moo moo.");
	});

	it("refuses to overwrite an edit made in the EmDash admin", async () => {
		await reconcile(PAGE, t.deps);
		const entry = [...t.emdash.entries.values()][0]!;
		entry.version += 1; // someone saved in the admin
		t.page.props.Excerpt = rich("Changed in Notion.");
		expect(await reconcile(PAGE, t.deps)).toBe("error");
		expect(prop(t.page, "Site").select.name).toBe("Error");
		expect(prop(t.page, "Site message").rich_text[0].plain_text).toContain("EmDash admin");

		// Clearing EmDash rev in Notion lets the next run publish over it.
		t.page.props["EmDash rev"] = rich("");
		expect(await reconcile(PAGE, t.deps)).toBe("published");
		expect(entry.data.excerpt).toBe("Changed in Notion.");
	});

	it("takes the article off the site when status moves back to Draft", async () => {
		await reconcile(PAGE, t.deps);
		t.page.props.Status = { type: "status", status: { name: "Draft" } };
		expect(await reconcile(PAGE, t.deps)).toBe("unpublished");
		expect([...t.emdash.entries.values()][0]!.status).toBe("draft");
		expect(prop(t.page, "Site").select.name).toBe("Not on site");
		expect(prop(t.page, "Live URL").url).toBeNull();

		// And back to Publish reuses the same entry.
		t.page.props.Status = { type: "status", status: { name: "Publish" } };
		expect(await reconcile(PAGE, t.deps)).toBe("published");
		expect(t.emdash.entries.size).toBe(1);
	});

	it("leaves ideas and drafts alone", async () => {
		t.page.props.Status = { type: "status", status: { name: "Idea" } };
		expect(await reconcile(PAGE, t.deps)).toBe("not-on-site");
		expect(t.emdash.calls).toEqual([]);
		expect(t.notion.updates).toEqual([]);
	});

	it("schedules an article with a future publish date", async () => {
		t.page.props["Publish date"] = { type: "date", date: { start: "2026-12-12T06:00:00.000+02:00" } };
		expect(await reconcile(PAGE, t.deps)).toBe("scheduled");
		const entry = [...t.emdash.entries.values()][0]!;
		expect(entry.status).toBe("scheduled");
		expect(entry.scheduledAt).toBe("2026-12-12T04:00:00.000Z");
		expect(prop(t.page, "Site").select.name).toBe("Scheduled");
	});

	it("uploads the featured image once and sends SEO fields", async () => {
		t.page.props["Featured image"] = {
			type: "files",
			files: [{ name: "cow.jpg", type: "file", file: { url: "https://files.notion.test/ws/x/cow.jpg?sig=1" } }],
		};
		t.page.props["SEO Title"] = rich("Cow wins");
		await reconcile(PAGE, t.deps);
		const entry = [...t.emdash.entries.values()][0]!;
		expect(entry.data.featured_image).toMatchObject({ provider: "local", id: "M1", src: "/_emdash/api/media/file/k1.jpg" });
		t.page.props.Excerpt = rich("New excerpt");
		await reconcile(PAGE, t.deps);
		expect(t.emdash.calls.filter((c) => c === "POST /media")).toHaveLength(1);
	});

	it("reports a missing title in Notion", async () => {
		t.page.props.Title = { type: "title", title: [] };
		expect(await reconcile(PAGE, t.deps)).toBe("error");
		expect(prop(t.page, "Site message").rich_text[0].plain_text).toContain("title");
	});
});

describe("requestedPublishTime", () => {
	const base = { publishDate: null } as unknown as ArticleInput;
	const now = new Date("2026-12-11T10:00:00Z");
	it("treats today's date without a time as now", () => {
		expect(requestedPublishTime({ ...base, publishDate: { start: "2026-12-11", hasTime: false } }, {}, now)).toBeNull();
	});
	it("ignores the publish time the sync wrote back itself", () => {
		const start = "2026-12-01T08:00:00.000Z";
		expect(requestedPublishTime({ ...base, publishDate: { start, hasTime: true } }, { publishedAt: start }, now)).toBeNull();
	});
	it("matches the written-back time after Notion rounds it to the minute", () => {
		expect(
			requestedPublishTime(
				{ ...base, publishDate: { start: "2026-12-11T09:27:00.000+00:00", hasTime: true } },
				{ publishedAt: "2026-12-11T09:27:41.512Z" },
				now,
			),
		).toBeNull();
	});
	it("backdates to a past date", () => {
		const r = requestedPublishTime({ ...base, publishDate: { start: "2026-12-01", hasTime: false } }, {}, now);
		expect(r).toEqual({ at: new Date("2026-11-30T22:00:00.000Z"), future: false });
	});
});
