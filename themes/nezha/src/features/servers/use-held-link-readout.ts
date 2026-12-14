import { useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect } from "react";

type Rates = { at: string; up: number; down: number };
type Readout = { contributors: string; rates: Rates | null; invalidatedAt: number };
const cachePrefix = ["link-held-readout"] as const;
const readoutMaxAge = 30 * 60_000;

export function useHeldLinkReadout(
	current: Rates | null,
	allowed: boolean,
	contributors: string,
	scope: string,
) {
	const queryClient = useQueryClient();
	const key = [...cachePrefix, scope];
	const saved = queryClient.getQueryData<Readout>(key);
	const previous = saved?.contributors === contributors ? saved : null;
	const invalidatedAt = previous?.invalidatedAt ?? 0;
	const previousAt = Date.parse(previous?.rates?.at ?? "");
	const accepted = current && Date.parse(current.at) > invalidatedAt &&
		(!Number.isFinite(previousAt) || Date.parse(current.at) >= previousAt);
	const held = previousAt >= Date.now() - readoutMaxAge ? previous?.rates : null;
	const rates = !allowed ? null : accepted ? current : held ?? null;
	// Keep the readout through a route unmount, not across an identity or
	// contributing-member change. It is never written into the chart feed.
	useLayoutEffect(() => {
		const invalid = allowed ? invalidatedAt :
			Math.max(invalidatedAt, Number.isFinite(previousAt) ? previousAt : 0);
		if (saved?.contributors === contributors &&
			saved.invalidatedAt === invalid && saved.rates === rates) return;
		if (!saved && !rates && !invalid) return;
		queryClient.setQueryDefaults(cachePrefix, { gcTime: readoutMaxAge });
		queryClient.setQueryData<Readout>([...cachePrefix, scope], {
			contributors, rates, invalidatedAt: invalid,
		});
	}, [allowed, contributors, invalidatedAt, previousAt, queryClient, rates, saved, scope]);
	return rates;
}
