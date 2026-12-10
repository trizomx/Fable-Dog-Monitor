import { describe, expect, it } from "vitest";
import { formatNoticeBilling, noticeIsUnread, parseSeen, readNoticeLedger, readPublicNotices } from "../lib/public-notices";

describe("Fable public notice capability", () => {
	const item = { id: "expiry:demo:2027-01-01", name: "Demo", expires_on: "2027-01-01" };
	it("requires the branded v1 feed, not truthiness or just an array", () => {
		for (const unknown of [undefined, false, true, [], {}, { version: 2, items: [] }, { version: 1 }, { version: 1, items: {} }])
			expect(readPublicNotices(unknown)).toBeNull();
		expect(readPublicNotices({version:1,items:[]})).toEqual([]);
		expect(readPublicNotices({version:1,items:[item]})).toEqual([item]);
	});
	it("rejects incomplete, unrecognized and oversized feeds", () => {
		for (const invalid of [null, {...item,id:"unknown"}, {...item,name:"  "}, {...item,expires_on:"invalid"}, {...item,read:"true"}])
			expect(readPublicNotices({version:1,items:[item, invalid]})).toBeNull();
		expect(readPublicNotices({version:1,items:Array(101).fill(item)})).toBeNull();
	});
	it("uses backend flags only for a signed-in session", () => {
		expect(noticeIsUnread({...item,read:false}, true, [item.id])).toBe(true);
		expect(noticeIsUnread({...item,read:true}, true, [])).toBe(false);
		expect(noticeIsUnread(item, true, [item.id])).toBe(true);
		expect(noticeIsUnread({...item,read:true}, false, [])).toBe(true);
		expect(noticeIsUnread({...item,read:false}, false, [item.id])).toBe(false);
	});
	it("treats damaged or inaccessible seen-state as unread and caps its lifetime by entry count", () => {
		for (const raw of [null, "", "malformed", "false","{}"]) expect(parseSeen(raw)).toEqual([]);
		expect(parseSeen(JSON.stringify([42,item.id]))).toEqual([item.id]);
		const ids=Array.from({length:220},(_,i)=>String(i));
		expect(parseSeen(JSON.stringify(ids))).toEqual(ids.slice(-200));
	});
});

it("merges active episodes with existing expirations without changing signed-in read state", () => {
	const item = {id:"expiry:demo:2027-01-01",name:"Demo",expires_on:"2027-01-01"};
	const active = {id:"alert:"+"a".repeat(32),name:"Test node",kind:"offline",started_at:Date.now(),read:false};
	expect(readPublicNotices({version:1,items:[item],alerts:[active]})).toEqual([active,item]);
	expect(readPublicNotices({version:1,items:[item],alerts:[]})).toEqual([item]);
	expect(readPublicNotices({version:1,items:[item],alerts:[{...active,kind:"unrecognized"}]})).toBeNull();
	expect(readPublicNotices({version:1,items:[],alerts:[{...active,metric:"private data"}]})).toBeNull();
});

it("formats actual renewal costs and cycles without inventing unavailable fields", () => {
	const item = { id: "expiry:demo:2027-01-01", name: "Demo", expires_on: "2027-01-01" };
	expect(formatNoticeBilling(item, "en-US")).toEqual({amount:undefined,period:undefined});
	expect(formatNoticeBilling({...item,price:12.5,currency:"USD",billing_cycle:"quarter"},"en-US"))
		.toEqual({amount:"$12.50",period:"3 months"});
	expect(formatNoticeBilling({...item,price:0,currency:"¥",billing_cycle:"year"},"zh-CN"))
		.toEqual({amount:"¥0",period:"1年"});
	expect(formatNoticeBilling({...item,price:-20,billing_cycle:"unknown"},"en-US"))
		.toEqual({amount:undefined,period:undefined});
});

it("uses a separate dot-only ledger for visitors without administrator read flags", () => {
	const event = { id:"bill:demo", name:"Example", kind:"expiry", phase:"notice", started_at:123, expires_on:"2026-12-15" };
	const guest = readNoticeLedger({version:1,mode:"guest-dot",more:false,events:[event]});
	expect(guest).toMatchObject({guestDot:true,events:[event]});
	expect(guest?.events[0]).not.toHaveProperty("read");
	const standard = readNoticeLedger({version:1,more:false,events:[{...event,read:false}],unread:1});
	expect(standard).toMatchObject({guestDot:false,unread:1,events:[{...event,read:false}]});
	expect(readNoticeLedger({version:1,more:false,events:[event]})?.events).toEqual([]);
});
