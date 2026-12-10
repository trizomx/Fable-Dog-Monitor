export function formatExpiryInstant(
	milliseconds: unknown,
	timeZone: unknown,
	locale: string,
): string | undefined {
	if (typeof milliseconds !== "number" || !Number.isSafeInteger(milliseconds) ||
		milliseconds < 0 || milliseconds >= 253402300800000 || typeof timeZone !== "string" || !timeZone)
		return undefined;
	try {
		return new Intl.DateTimeFormat(locale, {
			timeZone,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
			hourCycle: "h23",
			timeZoneName: "shortOffset",
		}).format(milliseconds);
	} catch {
		return undefined;
	}
}
