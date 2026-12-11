/**
 * Feite Wen Notion sync Worker.
 *
 * POST /notion/webhook  Notion integration webhook (signed with X-Notion-Signature)
 * GET  /health          liveness check
 * cron (hourly)         safety run for edits whose webhook went missing
 */
import { NotionApi } from "./notion";
import type { Env } from "./types";
import { pageIdFromEvent, verifySignature, type WebhookEvent } from "./webhook";

export { ArticleSync } from "./article-sync";

async function notifyArticle(env: Env, pageId: string): Promise<void> {
	const stub = env.ARTICLES.get(env.ARTICLES.idFromName(pageId.replace(/-/g, "")));
	await stub.notify(pageId);
}

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname === "/health") return new Response("ok");
		if (url.pathname !== "/notion/webhook" || request.method !== "POST") {
			return new Response("Not found", { status: 404 });
		}

		const body = await request.text();
		const signature = request.headers.get("X-Notion-Signature");
		let event: WebhookEvent;
		try {
			event = JSON.parse(body) as WebhookEvent;
		} catch {
			return new Response("Bad request", { status: 400 });
		}

		// Subscription handshake: Notion sends the token once, unsigned. It is
		// logged so it can be pasted into Notion and stored as NOTION_WEBHOOK_TOKEN.
		// Notion may send a signature header on this request too, so don't require its absence.
		if (typeof event.verification_token === "string" && !event.type) {
			console.log(JSON.stringify({ notionVerificationToken: event.verification_token }));
			return new Response("ok");
		}

		if (!env.NOTION_WEBHOOK_TOKEN) return new Response("Webhook token not configured", { status: 503 });
		if (!(await verifySignature(body, signature, env.NOTION_WEBHOOK_TOKEN))) {
			return new Response("Invalid signature", { status: 401 });
		}

		const pageId = pageIdFromEvent(event);
		if (pageId) ctx.waitUntil(notifyArticle(env, pageId));
		return new Response("ok");
	},

	async scheduled(_controller, env, ctx): Promise<void> {
		const since = new Date(Date.now() - 2 * 3600_000).toISOString();
		const pages = await new NotionApi(env.NOTION_TOKEN).queryEditedSince(env.NOTION_DATA_SOURCE_ID, since);
		ctx.waitUntil(Promise.allSettled(pages.map((p) => notifyArticle(env, String(p.id)))));
	},
} satisfies ExportedHandler<Env>;
