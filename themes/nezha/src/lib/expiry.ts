function expiryFormatter(
	milliseconds: unknown,
	timeZone: unknown,
	locale: string,
	includeOffset: boolean,
): Intl.DateTimeFormat | undefined {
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
			...(includeOffset ? { timeZoneName: "shortOffset" } : {}),
		});
	} catch {
		return undefined;
	}
}

export function formatExpiryInstant(
	milliseconds: unknown,
	timeZone: unknown,
	locale: string,
): string | undefined {
	return expiryFormatter(milliseconds, timeZone, locale, true)?.format(milliseconds as number);
}

// Match the admin notice format without changing the expiry stored for scheduling.
export function formatNoticeExpiry(
	date: unknown,
	milliseconds: unknown,
	timeZone: unknown,
): string | undefined {
	const parts = expiryFormatter(milliseconds, timeZone, "en-CA", false)?.formatToParts(milliseconds as number);
	if (parts) {
		const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
		return `${values.year.padStart(4, "0")}-${values.month}-${values.day} ${values.hour}:${values.minute}:${values.second}`;
	}
	return typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date} 00:00:00` : undefined;
}
