import { describe, expect, it } from "vitest";
import { attachMedia, notionToPortableText } from "../src/convert";
import type { NotionBlock } from "../src/notion";

const rt = (text: string, extra: Record<string, unknown> = {}) => ({
	type: "text",
	plain_text: text,
	text: { content: text, link: null },
	annotations: { bold: false, italic: false, underline: false, strikethrough: false, code: false },
	href: null,
	...extra,
});

const block = (id: string, type: string, data: Record<string, unknown>, children?: NotionBlock[]): NotionBlock => ({
	id,
	type,
	has_children: Boolean(children?.length),
	[type]: data,
	...(children ? { children } : {}),
});

describe("notionToPortableText", () => {
	it("converts paragraphs with marks and links", () => {
		const { blocks } = notionToPortableText([
			block("aaaa-1", "paragraph", {
				rich_text: [
					rt("Hello "),
					rt("world", { annotations: { bold: true, italic: true } }),
					rt(" link", { text: { content: " link", link: { url: "https://example.com" } }, href: "https://example.com" }),
				],
			}),
		]);
		expect(blocks).toHaveLength(1);
		const b = blocks[0] as unknown as { style: string; children: { text: string; marks: string[] }[]; markDefs: { href: string; _key: string }[] };
		expect(b.style).toBe("normal");
		expect(b.children.map((c) => c.text).join("")).toBe("Hello world link");
		expect(b.children[1]!.marks).toEqual(["strong", "em"]);
		expect(b.markDefs[0]!.href).toBe("https://example.com");
		expect(b.children[2]!.marks).toEqual([b.markDefs[0]!._key]);
	});

	it("drops links into the Notion workspace but keeps the text", () => {
		const { blocks } = notionToPortableText([
			block("aaaa-2", "paragraph", {
				rich_text: [rt("see", { href: "https://www.notion.so/abc" })],
			}),
		]);
		const b = blocks[0] as unknown as { children: { marks: string[] }[]; markDefs: unknown[] };
		expect(b.markDefs).toEqual([]);
		expect(b.children[0]!.marks).toEqual([]);
	});

	it("skips empty paragraphs and shifts headings down one level", () => {
		const { blocks } = notionToPortableText([
			block("h1", "heading_1", { rich_text: [rt("Big")] }),
			block("p0", "paragraph", { rich_text: [] }),
			block("h3", "heading_3", { rich_text: [rt("Small")] }),
		]);
		expect(blocks.map((b) => b.style)).toEqual(["h2", "h4"]);
	});

	it("nests list items by level", () => {
		const { blocks } = notionToPortableText([
			block("l1", "bulleted_list_item", { rich_text: [rt("one")] }, [
				block("l2", "numbered_list_item", { rich_text: [rt("one.a")] }),
			]),
		]);
		expect(blocks.map((b) => [b.listItem, b.level])).toEqual([
			["bullet", 1],
			["number", 2],
		]);
	});

	it("keeps quotes, dividers and code", () => {
		const { blocks } = notionToPortableText([
			block("q", "quote", { rich_text: [rt("Said")] }),
			block("d", "divider", {}),
			block("c", "code", { rich_text: [rt("x = 1")], language: "python" }),
		]);
		expect(blocks.map((b) => b._type)).toEqual(["block", "break", "code"]);
		expect(blocks[0]!.style).toBe("blockquote");
		expect(blocks[2]).toMatchObject({ code: "x = 1", language: "python" });
	});

	it("collects images and reports blocks it cannot show", () => {
		const result = notionToPortableText([
			block("img-1", "image", {
				type: "file",
				file: { url: "https://files.notion.test/ws/abc/photo.jpg?X-Amz=1" },
				caption: [rt("A cow")],
			}),
			block("t", "table", {}),
			block("e", "embed", {}),
		]);
		expect(result.images).toHaveLength(1);
		expect(result.images[0]!.key).toBe("img1:/ws/abc/photo.jpg");
		expect(result.skipped).toEqual(["table", "embed"]);
		expect(result.blocks[0]).toMatchObject({ _type: "image", alt: "A cow", caption: "A cow" });

		const attached = attachMedia(result.blocks, {
			"img1:/ws/abc/photo.jpg": { provider: "local", id: "M1", src: "/_emdash/api/media/file/k.jpg", width: 800 },
		});
		expect(attached[0]).toMatchObject({ asset: { _ref: "M1", url: "/_emdash/api/media/file/k.jpg" }, width: 800 });
	});

	it("uses stable keys from Notion block ids", () => {
		const a = notionToPortableText([block("1234-5678", "paragraph", { rich_text: [rt("x")] })]);
		const b = notionToPortableText([block("1234-5678", "paragraph", { rich_text: [rt("x")] })]);
		expect(a.blocks[0]!._key).toBe(b.blocks[0]!._key);
	});
});
