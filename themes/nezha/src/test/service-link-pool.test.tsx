// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ServiceLinkPoolQuota } from "../features/servers/service-link-pool";
import { readServiceLinks, readServiceLinkPool } from "../lib/monitor-api";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key }),
}));

afterEach(cleanup);
const GiB=1024 ** 3;
const next=Date.parse("2026-12-22T17:50:00Z");
const billingWindow={quota:250*GiB,used:100*GiB,remaining:150*GiB,nextResetAt:next};
const monthlyWindow={quota:250*GiB,used:50*GiB,remaining:200*GiB};

test("decodes real public-link response and ignores a bad secondary window", () => {
	const [link]=readServiceLinks([{
		name:"Bound card", node:{uuid:"10000000-0000-4000-8000-000000000001",traffic_limit:99},
		pool:{available:false,reason:"history",billingWindow,monthlyWindow:{...monthlyWindow,remaining:220*GiB}},
	}]);
	expect(link).toHaveProperty("pool",{available:false,reason:"history",billingWindow});
	expect(readServiceLinkPool({available:false,reason:"schedule"})).toEqual({available:false,reason:"schedule"});
	expect(readServiceLinkPool(undefined)).toBeUndefined();
});

test("draws the confirmed billing window and not an empty or synthetic month ring", () => {
	const {container}=render(<ServiceLinkPoolQuota pool={{available:false,reason:"history",billingWindow}} />);
	expect(container.querySelector("[data-window=billing]")?.textContent).toBe("100.0GiB");
	expect(container.querySelector("[data-window=billing]")?.getAttribute("title")).toContain("100.0 GiB / 250.0 GiB");
	expect(container.querySelector("[data-window=monthly]")).toBeNull();
	expect(container.querySelectorAll(".link-ring-cycle-fill")).toHaveLength(1);
	expect(container.querySelector(".link-ring-cycle-fill")?.getAttribute("r")).toBe("15");
	expect(container.querySelector(".link-ring-cycles")?.hasAttribute("data-limiting")).toBe(false);
	expect(container.querySelector("details")).toBeNull();
});

test("single-ring details open only with sharing enabled and show only the confirmed window", async () => {
	const pool=readServiceLinkPool({available:false,billingWindow,showDetails:true});
	const {container}=render(<><button>Elsewhere</button><ServiceLinkPoolQuota pool={pool!} /></>);
	const details=container.querySelector("details")!;
	expect(details.open).toBe(false);
	fireEvent.click(details.querySelector("summary")!);
	expect(details.open).toBe(true);
	expect(details.querySelector("[data-detail-window=billing]")?.textContent).toContain("100.0 GiB / 250.0 GiB");
	expect(details.querySelector("[data-detail-window=monthly]")).toBeNull();
	await waitFor(() => {
		fireEvent.click(container.querySelector("button")!);
		expect(details.open).toBe(false);
	});
	expect(readServiceLinkPool({available:false,showDetails:true})).toEqual({available:false});
});

test("shows independently available monthly reading and preserves a true zero billing sample", () => {
	const verified=readServiceLinkPool({available:false,billingWindow:{...billingWindow,used:0,remaining:250*GiB},monthlyWindow});
	const {container,rerender}=render(<ServiceLinkPoolQuota pool={verified!} />);
	expect(container.querySelector("[data-window=billing]")?.getAttribute("title")).toContain("0.0 GiB / 250.0 GiB");
	expect(container.querySelector("[data-window=monthly]")?.textContent).toBe("50.0GiB");
	expect(container.textContent).not.toContain("≈");
	expect(container.querySelectorAll("[data-window]")).toHaveLength(2);
	expect(container.querySelector(".link-pool-segments")).toBeNull();
	rerender(<ServiceLinkPoolQuota pool={{available:false,monthlyWindow}} />);
	expect(container.querySelector("[data-window=billing]")).toBeNull();
	expect(container.querySelector(".link-ring-cycle-fill")?.getAttribute("r")).toBe("9");
});

test("keeps the existing full double-ring result and optional breakdown backwards compatible", () => {
	const result = {available:true as const,remaining:150*GiB,nextResetAt:next,approximate:true,billingRatio:.6,monthlyRatio:.8};
	const {container,rerender}=render(<ServiceLinkPoolQuota pool={readServiceLinkPool(result)!} />);
	expect(container.querySelectorAll(".link-ring-cycle-fill")).toHaveLength(2);
	expect(container.querySelector(".link-ring-cycles")?.getAttribute("data-limiting")).toBe("billing");
	expect(container.querySelector("[data-cycle=billing] .link-ring-cycle-fill")?.getAttribute("style")).toContain("--ring-hue: 66");
	expect(container.querySelector("[data-cycle=monthly] .link-ring-cycle-fill")?.getAttribute("style")).toContain("--ring-hue: 146");
	expect(container.querySelector("strong")?.textContent).toBe("150.0");
	expect(container.querySelector("details")).toBeNull();
	rerender(<ServiceLinkPoolQuota pool={{...result,details:{
		quota:250*GiB,billingUsed:100*GiB,monthlyUsed:50*GiB,used:50*GiB,locked:50*GiB,
		billingResetAt:next,monthlyResetAt:Date.parse("2026-12-31T16:00:00Z"),limiting:"billing",
	}}} />);
	expect(container.querySelector("details")).not.toBeNull();
	expect(container.querySelector("[data-limiting=true]")?.textContent).toContain("150.0 GiB");
});


test("equal full windows keep both rings at the same emphasis", () => {
	const {container}=render(<ServiceLinkPoolQuota pool={{
		available:true,remaining:150*GiB,nextResetAt:next,approximate:false,billingRatio:.6,monthlyRatio:.6,
	}} />);
	expect(container.querySelector(".link-ring-cycles")?.getAttribute("data-limiting")).toBe("both");
});

const fullPool = {
	available:true as const, remaining:150*GiB, nextResetAt:next, approximate:true, billingRatio:.6, monthlyRatio:.8,
	details:{
		quota:250*GiB,billingUsed:100*GiB,monthlyUsed:50*GiB,used:50*GiB,locked:50*GiB,
		billingResetAt:next,monthlyResetAt:Date.parse("2026-12-31T16:00:00Z"),limiting:"billing" as const,
	},
};

test("keeps a click inside the breakdown open and dismisses an outside click", async () => {
	const {container,getByRole} = render(<><button>Elsewhere</button><ServiceLinkPoolQuota pool={fullPool}/></>);
	const details = container.querySelector("details")!;
	fireEvent.click(details.querySelector("summary")!);
	expect(details.open).toBe(true);
	await waitFor(() => {
		fireEvent.click(details.querySelector("dd")!);
		expect(details.open).toBe(true);
		fireEvent.click(getByRole("button", {name:"Elsewhere"}));
		expect(details.open).toBe(false);
	});
});

test.each(["scroll", "wheel", "swipe"])("dismisses a pool breakdown on %s", async (gesture) => {
	const {container} = render(<div><ServiceLinkPoolQuota pool={fullPool}/></div>);
	const details = container.querySelector("details")!;
	fireEvent.click(details.querySelector("summary")!);
	expect(details.open).toBe(true);
	await waitFor(() => {
		if (gesture === "scroll") fireEvent.scroll(container.firstElementChild!);
		if (gesture === "wheel") fireEvent.wheel(details, {deltaY:30});
		if (gesture === "swipe") {
			fireEvent.touchStart(details, {touches:[{clientX:5,clientY:20}]});
			fireEvent.touchMove(details, {touches:[{clientX:6,clientY:22}]});
			expect(details.open).toBe(true);
			fireEvent.touchMove(details, {touches:[{clientX:5,clientY:50}]});
		}
		expect(details.open).toBe(false);
	});
});
