import { useLayoutEffect, useRef } from "react";

type Rates = { at: string; up: number; down: number };

export function useHeldLinkReadout(
	current: Rates | null,
	allowed: boolean,
	contributors: string,
) {
	const state = useRef<{ contributors: string; rates: Rates | null; invalidatedAt: number }>(null);
	const previous = state.current?.contributors === contributors ? state.current : null;
	const invalidatedAt = previous?.invalidatedAt ?? 0;
	const previousAt = Date.parse(previous?.rates?.at ?? "");
	const accepted = current && Date.parse(current.at) > invalidatedAt &&
		(!Number.isFinite(previousAt) || Date.parse(current.at) >= previousAt);
	const rates = !allowed ? null : accepted ? current : previous?.rates ?? null;
	// Commit only on a completed render, not in a concurrent render that could
	// be discarded after an auth/membership transition.
	useLayoutEffect(() => {
		state.current = {
			contributors,
			rates,
			invalidatedAt: allowed ? invalidatedAt :
				Math.max(invalidatedAt, Number.isFinite(previousAt) ? previousAt : 0),
		};
	}, [allowed, contributors, invalidatedAt, previousAt, rates]);
	return rates;
}
