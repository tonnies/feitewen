/**
 * Converts a Notion page body (block tree) to EmDash Portable Text.
 *
 * Block keys come from Notion block ids, so an unchanged paragraph keeps its
 * key between publishes.
 */
import { normalizeId, type NotionBlock } from "./notion";
import { notionFile } from "./props";
import type { MediaValue, NotionFile, PortableTextBlock, PortableTextSpan } from "./types";

export interface ConversionResult {
	blocks: PortableTextBlock[];
	/** Images to upload, in document order. */
	images: NotionFile[];
	/** Human-readable names of Notion blocks that could not be converted. */
	skipped: string[];
}

const IMAGE_PLACEHOLDER = "notion-image:";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type RichTextItem = Record<string, any>;

const HEADING_STYLE: Record<string, string> = {
	// The article title is the page's h1, so Notion headings start at h2.
	heading_1: "h2",
	heading_2: "h3",
	heading_3: "h4",
	heading_4: "h5",
};

const SKIPPED_NAMES: Record<string, string> = {
	table: "table",
	embed: "embed",
	video: "video",
	audio: "audio",
	file: "file",
	pdf: "PDF",
	child_page: "sub-page",
	child_database: "database",
	link_to_page: "link to page",
	equation: "equation",
	table_of_contents: "table of contents",
	breadcrumb: "breadcrumb",
	link_preview: "link preview",
	unsupported: "unsupported block",
};

function key(id: string): string {
	return `n${normalizeId(id).slice(0, 20)}`;
}

/** Notion rich text to Portable Text spans and mark definitions. */
export function convertRichText(
	items: RichTextItem[] | undefined,
	blockKey: string,
): { children: PortableTextSpan[]; markDefs: PortableTextBlock[] } {
	const children: PortableTextSpan[] = [];
	const markDefs: PortableTextBlock[] = [];
	(items ?? []).forEach((item, i) => {
		const text: string = item.plain_text ?? item.text?.content ?? "";
		if (!text) return;
		const a = item.annotations ?? {};
		const marks: string[] = [];
		if (a.bold) marks.push("strong");
		if (a.italic) marks.push("em");
		if (a.underline) marks.push("underline");
		if (a.strikethrough) marks.push("strike-through");
		if (a.code) marks.push("code");

		const href: string | undefined = item.text?.link?.url ?? item.href ?? undefined;
		if (href && isPublicLink(href)) {
			const linkKey = `${blockKey}l${i}`;
			markDefs.push({ _type: "link", _key: linkKey, href });
			marks.push(linkKey);
		}
		children.push({ _type: "span", _key: `${blockKey}s${i}`, text, marks });
	});
	if (children.length === 0) {
		children.push({ _type: "span", _key: `${blockKey}s0`, text: "", marks: [] });
	}
	return { children, markDefs };
}

/** Links into the Notion workspace mean nothing to site visitors. */
function isPublicLink(href: string): boolean {
	if (href.startsWith("/")) return false;
	try {
		const host = new URL(href).hostname;
		return !/(^|\.)notion\.(so|site|com)$/.test(host);
	} catch {
		return false;
	}
}

function isEmpty(spans: PortableTextSpan[]): boolean {
	return spans.every((s) => s.text.trim() === "");
}

export function notionToPortableText(tree: NotionBlock[]): ConversionResult {
	const result: ConversionResult = { blocks: [], images: [], skipped: [] };
	walk(tree, result, 1);
	return result;
}

function textBlock(
	block: NotionBlock,
	extra: Record<string, unknown>,
): PortableTextBlock & { children: PortableTextSpan[] } {
	const data = block[block.type] as { rich_text?: RichTextItem[] } | undefined;
	const k = key(block.id);
	const { children, markDefs } = convertRichText(data?.rich_text, k);
	return { _type: "block", _key: k, style: "normal", ...extra, children, markDefs };
}

function walk(blocks: NotionBlock[], out: ConversionResult, listLevel: number): void {
	for (const block of blocks) {
		if (block.in_trash) continue;
		const children = block.children ?? [];
		switch (block.type) {
			case "paragraph": {
				const b = textBlock(block, {});
				if (!isEmpty(b.children)) out.blocks.push(b);
				// Indented content under a paragraph is flattened.
				walk(children, out, listLevel);
				break;
			}
			case "heading_1":
			case "heading_2":
			case "heading_3":
			case "heading_4": {
				const b = textBlock(block, { style: HEADING_STYLE[block.type] });
				if (!isEmpty(b.children)) out.blocks.push(b);
				// Toggle headings hold their content as children.
				walk(children, out, listLevel);
				break;
			}
			case "bulleted_list_item":
			case "numbered_list_item": {
				const listItem = block.type === "bulleted_list_item" ? "bullet" : "number";
				out.blocks.push(textBlock(block, { listItem, level: listLevel }));
				walk(children, out, listLevel + 1);
				break;
			}
			case "to_do": {
				const b = textBlock(block, { listItem: "bullet", level: listLevel });
				out.blocks.push(b);
				walk(children, out, listLevel + 1);
				break;
			}
			case "quote":
			case "callout": {
				const b = textBlock(block, { style: "blockquote" });
				if (!isEmpty(b.children)) out.blocks.push(b);
				for (const child of children) {
					if (child.type === "paragraph") {
						const c = textBlock(child, { style: "blockquote" });
						if (!isEmpty(c.children)) out.blocks.push(c);
					} else {
						walk([child], out, listLevel);
					}
				}
				break;
			}
			case "toggle": {
				// The toggle's label becomes a paragraph and its content follows.
				const b = textBlock(block, {});
				if (!isEmpty(b.children)) out.blocks.push(b);
				walk(children, out, listLevel);
				break;
			}
			case "divider":
				out.blocks.push({ _type: "break", _key: key(block.id), style: "lineBreak" });
				break;
			case "code": {
				const data = block.code as { rich_text?: RichTextItem[]; language?: string } | undefined;
				const code = (data?.rich_text ?? []).map((t) => t.plain_text ?? "").join("");
				out.blocks.push({
					_type: "code",
					_key: key(block.id),
					code,
					...(data?.language && data.language !== "plain text" ? { language: data.language } : {}),
				});
				break;
			}
			case "image": {
				const data = block.image as Record<string, unknown> | undefined;
				const file = notionFile(data, block.id);
				if (!file) {
					out.skipped.push("image without a file");
					break;
				}
				const caption = convertRichText(data?.caption as RichTextItem[], key(block.id))
					.children.map((s) => s.text)
					.join("")
					.trim();
				out.images.push(file);
				out.blocks.push({
					_type: "image",
					_key: key(block.id),
					asset: { _ref: `${IMAGE_PLACEHOLDER}${file.key}` },
					...(caption ? { alt: caption, caption } : {}),
				});
				break;
			}
			case "bookmark": {
				const url = (block.bookmark as { url?: string } | undefined)?.url;
				if (url && isPublicLink(url)) {
					const k = key(block.id);
					out.blocks.push({
						_type: "block",
						_key: k,
						style: "normal",
						children: [{ _type: "span", _key: `${k}s0`, text: url, marks: [`${k}l0`] }],
						markDefs: [{ _type: "link", _key: `${k}l0`, href: url }],
					});
				}
				break;
			}
			case "column_list":
			case "column":
			case "synced_block":
				walk(children, out, listLevel);
				break;
			default:
				out.skipped.push(SKIPPED_NAMES[block.type] ?? block.type.replace(/_/g, " "));
		}
	}
}

/** Replace image placeholders with uploaded EmDash media. */
export function attachMedia(
	blocks: PortableTextBlock[],
	media: Record<string, MediaValue>,
): PortableTextBlock[] {
	return blocks.map((block) => {
		if (block._type !== "image") return block;
		const ref = (block.asset as { _ref: string })._ref;
		if (!ref.startsWith(IMAGE_PLACEHOLDER)) return block;
		const value = media[ref.slice(IMAGE_PLACEHOLDER.length)];
		if (!value) throw new Error(`Image was not uploaded: ${ref}`);
		return {
			...block,
			asset: { _ref: value.id, url: value.src },
			...(value.width ? { width: value.width } : {}),
			...(value.height ? { height: value.height } : {}),
		};
	});
}
