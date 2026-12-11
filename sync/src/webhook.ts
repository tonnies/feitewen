/** Notion webhook signature check and event filtering. */

const SIGNATURE_PREFIX = "sha256=";

export async function verifySignature(body: string, header: string | null, token: string): Promise<boolean> {
	if (!header?.startsWith(SIGNATURE_PREFIX)) return false;
	const hex = header.slice(SIGNATURE_PREFIX.length).toLowerCase();
	if (!/^[0-9a-f]{64}$/.test(hex)) return false;
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(token),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["verify"],
	);
	const sig = new Uint8Array(hex.match(/../g)!.map((b) => Number.parseInt(b, 16)));
	return crypto.subtle.verify("HMAC", key, sig, new TextEncoder().encode(body));
}

export interface WebhookEvent {
	type?: string;
	entity?: { id?: string; type?: string };
	authors?: { id?: string; type?: string }[];
	verification_token?: string;
}

/** Page ids from a webhook event that the sync should look at, if any. */
export function pageIdFromEvent(event: WebhookEvent): string | null {
	if (event.entity?.type !== "page" || !event.entity.id) return null;
	// Edits made only by integrations are the sync's own write-backs.
	const authors = event.authors ?? [];
	if (authors.length > 0 && authors.every((a) => a.type === "bot")) return null;
	return event.entity.id;
}
