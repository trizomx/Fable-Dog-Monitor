import { createContext } from "react";

const MINIMUM_WAVE_MS = 500;
const PEER_WAIT_MS = 1_200;

type Member = {
	visible: boolean;
	ready: boolean;
	start: () => void;
};

export function createLinkCollapseGroup() {
	const members = new Set<Member>();
	let released = false;
	let firstVisibleAt: number | undefined;
	let firstReadyAt: number | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;

	function schedule() {
		clearTimeout(timer);
		timer = undefined;
		if (released) return;
		const visible = [...members].filter(member => member.visible);
		if (!visible.length) {
			firstVisibleAt = firstReadyAt = undefined;
			return;
		}
		const now = performance.now();
		firstVisibleAt ??= now;
		const ready = visible.filter(member => member.ready);
		if (!ready.length) {
			firstReadyAt = undefined;
			return;
		}
		firstReadyAt ??= now;
		const earliest = firstVisibleAt + MINIMUM_WAVE_MS;
		const deadline = firstReadyAt + PEER_WAIT_MS;
		const at = ready.length === visible.length ? earliest : Math.max(earliest, deadline);
		if (now < at) {
			timer = setTimeout(schedule, Math.ceil(at - now));
			return;
		}

		// One synchronous release, before the next canvas paint. A slow peer
		// keeps its wave and can start on its own when it finally has data.
		released = true;
		for (const member of ready) member.start();
	}

	return {
		register(start: () => void) {
			const member = { visible: false, ready: false, start };
			members.add(member);
			return {
				update(visible: boolean, ready: boolean) {
					if (released) return false;
					if (member.visible !== visible || member.ready !== ready) {
						member.visible = visible;
						member.ready = ready;
						schedule();
					}
					return true;
				},
				remove() {
					members.delete(member);
					schedule();
				},
			};
		},
	};
}

export const LinkCollapseGroup = createContext<ReturnType<typeof createLinkCollapseGroup> | null>(null);
