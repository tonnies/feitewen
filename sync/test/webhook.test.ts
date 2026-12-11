import { describe, expect, it } from "vitest";
import { pageIdFromEvent, verifySignature } from "../src/webhook";

async function sign(body: string, token: string): Promise<string> {
	const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(token), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
	return `sha256=${[...sig].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

describe("verifySignature", () => {
	it("accepts Notion's HMAC-SHA256 signature and rejects others", async () => {
		const body = '{"type":"page.content_updated"}';
		const header = await sign(body, "secret_abc");
		expect(await verifySignature(body, header, "secret_abc")).toBe(true);
		expect(await verifySignature(body, header, "secret_other")).toBe(false);
		expect(await verifySignature(body + " ", header, "secret_abc")).toBe(false);
		expect(await verifySignature(body, null, "secret_abc")).toBe(false);
		expect(await verifySignature(body, "sha256=zz", "secret_abc")).toBe(false);
	});
});

describe("pageIdFromEvent", () => {
	it("returns page ids for edits by people", () => {
		expect(
			pageIdFromEvent({ type: "page.content_updated", entity: { id: "p1", type: "page" }, authors: [{ type: "person" }] }),
		).toBe("p1");
	});
	it("ignores the sync's own edits and non-page events", () => {
		expect(pageIdFromEvent({ entity: { id: "p1", type: "page" }, authors: [{ type: "bot" }] })).toBeNull();
		expect(pageIdFromEvent({ entity: { id: "d1", type: "database" }, authors: [{ type: "person" }] })).toBeNull();
	});
});

describe("NotionApi default fetch", () => {
	it("calls the global fetch without an illegal this", async () => {
		const { NotionApi } = await import("../src/notion");
		const original = globalThis.fetch;
		globalThis.fetch = function (this: unknown) {
			// Workers' fetch throws "Illegal invocation" when called as a method of another object.
			if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
			return Promise.resolve(Response.json({ id: "p" }));
		} as typeof fetch;
		try {
			await expect(new NotionApi("t").getPage("p")).resolves.toEqual({ id: "p" });
		} finally {
			globalThis.fetch = original;
		}
	});
});
