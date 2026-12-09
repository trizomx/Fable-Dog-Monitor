export type ExpiryNotice = { id: string; name: string; expires_on: string; read?: boolean };

// Only the Fable v1 capability enables the bell. Old, partial or unknown payloads stay hidden.
export function readPublicNotices(value: unknown): ExpiryNotice[] | null {
	if (!value || typeof value !== "object" || !("version" in value) || value.version !== 1 ||
		!("items" in value) || !Array.isArray(value.items) || value.items.length > 100) return null;
	const valid = value.items.every((n: unknown): n is ExpiryNotice =>
		typeof n === "object" && n !== null && "id" in n && typeof n.id === "string" && n.id.startsWith("expiry:") &&
		"name" in n && typeof n.name === "string" && Boolean(n.name.trim()) &&
		"expires_on" in n && typeof n.expires_on === "string" && /^\d{4}-\d{2}-\d{2}$/.test(n.expires_on) &&
		(!("read" in n) || typeof n.read === "boolean")
	);
	return valid ? value.items : null;
}

export function noticeIsUnread(item: ExpiryNotice, signedIn: boolean, seen: readonly string[]): boolean {
	return signedIn ? item.read !== true : !seen.includes(item.id);
}

export function parseSeen(raw: string | null): string[] {
	try {
		const ids: unknown = JSON.parse(raw || "[]");
		return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string").slice(-200) : [];
	} catch { return []; }
}
