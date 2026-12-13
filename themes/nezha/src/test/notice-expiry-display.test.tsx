// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { StructuredNoticeDetails } from "../components/StructuredNoticeDetails";
import { formatExpiryInstant, formatNoticeExpiry } from "../lib/expiry";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key, i18n: { resolvedLanguage: "zh-CN" } }),
}));

afterEach(cleanup);
const instant = Date.parse("2027-01-01T21:04:05Z");
const props = { at: new Date(instant), Icon: () => null, dotColor: "" };

test("notice labels preserve provider local time, omit the zone and pad date-only values", () => {
	expect(formatNoticeExpiry("2027-01-02", instant, "Asia/Shanghai")).toBe("2027-01-02 05:04:05");
	expect(formatNoticeExpiry("2027-01-02", undefined, undefined)).toBe("2027-01-02 00:00:00");
	expect(formatNoticeExpiry(undefined, undefined, undefined)).toBeUndefined();
	expect(formatExpiryInstant(instant, "Asia/Shanghai", "en-US")).toContain("GMT+8");
});

test("billing notice details display precise provider time without a zone suffix", () => {
	render(<StructuredNoticeDetails {...props} item={{
		id: "billing:test:2027-01-02", name: "Test", kind: "billing", phase: "notice",
		expires_on: "2027-01-02", expire_at_ms: instant, expire_timezone: "Asia/Shanghai",
	}} />);
	expect(screen.getByText("2027-01-02 05:04:05")).toBeTruthy();
	expect(screen.getByText("publicNotice.detailExpiryTime")).toBeTruthy();
});

test("renewal notice details show midnight for the old date and keep the new exact time", () => {
	render(<StructuredNoticeDetails {...props} item={{
		id: "renewal:test", name: "Test", kind: "renewal_manual", phase: "notice",
		renewal_from_date: "2026-12-02", renewal_to_date: "2027-01-02",
		renewal_to_ms: instant, renewal_to_timezone: "Asia/Shanghai",
	}} />);
	expect(screen.getByText("2026-12-02 00:00:00")).toBeTruthy();
	expect(screen.getByText("2027-01-02 05:04:05")).toBeTruthy();
});

test("monthly traffic gap notice renders both UTC+8 timestamps and verification hint", () => {
	render(<StructuredNoticeDetails {...props} item={{
		id:"traffic-pool-gap:test",name:"Traffic pool",kind:"traffic_pool_gap",phase:"notice",
		gap_from:instant-5460000,gap_to:instant-1800000,
	}} />);
	expect(screen.getByText("2027-01-02 03:33:05")).toBeTruthy();
	expect(screen.getByText("2027-01-02 04:34:05")).toBeTruthy();
	expect(screen.getByText("publicNotice.traffic_pool_gap_review")).toBeTruthy();
});
