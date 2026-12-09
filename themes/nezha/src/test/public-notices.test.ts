import { describe, expect, it } from "vitest";
import { parseSeen, readPublicNotices } from "../lib/public-notices";

describe("Fable public notice capability", () => {
	const item = { id: "expiry:demo:2027-01-01", name: "Demo", expires_on: "2027-01-01" };
	it("requires the branded v1 feed, not truthiness or just an array", () => {
		for (const unknown of [undefined, false, true, [], {}, { version: 2, items: [] }, { version: 1 }, { version: 1, items: {} }])
			expect(readPublicNotices(unknown)).toBeNull();
		expect(readPublicNotices({version:1,items:[]})).toEqual([]);
		expect(readPublicNotices({version:1,items:[item]})).toEqual([item]);
	});
	it("rejects incomplete, unrecognized and oversized feeds", () => {
		for (const invalid of [null, {...item,id:"unknown"}, {...item,name:"  "}, {...item,expires_on:"invalid"}])
			expect(readPublicNotices({version:1,items:[item, invalid]})).toBeNull();
		expect(readPublicNotices({version:1,items:Array(101).fill(item)})).toBeNull();
	});
	it("treats damaged or inaccessible seen-state as unread and caps its lifetime by entry count", () => {
		for (const raw of [null, "", "malformed", "false","{}"]) expect(parseSeen(raw)).toEqual([]);
		expect(parseSeen(JSON.stringify([42,item.id]))).toEqual([item.id]);
		const ids=Array.from({length:220},(_,i)=>String(i));
		expect(parseSeen(JSON.stringify(ids))).toEqual(ids.slice(-200));
	});
});
