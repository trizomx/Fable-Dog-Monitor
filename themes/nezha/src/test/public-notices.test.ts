import { describe, expect, it } from "vitest";
import { cloudflareUsageSeverity, formatNoticeBilling, noticeIsUnread, parseSeen, readNoticeLedger, readPublicNotices } from "../lib/public-notices";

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

it("accepts and sanitizes only the five public Cloudflare notice metrics", () => {
	const cloud = {id:"cf:demo", name:"Cloudflare", kind:"cloudflare", phase:"notice", started_at:123, pinned:true};
	const metrics = ["d1Read","d1Write","workersRequests","doRequests","doDuration"];
	const fixtures = metrics.map(metric => ({...cloud, metric, account_id:"must not copy", token:"not copied", actual:99887766, limit:88664422}));
	const existing = {id:"offline:demo", name:"Demo", kind:"offline", phase:"recovery", started_at:124};
	const invalid = [{...cloud}, {...fixtures[0],name:"not Cloudflare"}, {...fixtures[0],phase:"recovery"}, {...fixtures[0],metric:"cpu"}];
	const events = readNoticeLedger({version:1,mode:"guest-dot",more:false,events:[...fixtures,existing,...invalid]})?.events;
	expect(events).toEqual([...metrics.map(metric=>({...cloud,metric})),existing]);
	const first = {...cloud,metric:"doRequests",read:false};
	expect(readNoticeLedger({version:1,more:false,events:[first]})?.events).toEqual([first]);
	expect(readNoticeLedger({version:1,mode:"guest-dot",more:false,events:[first]})?.events).toEqual([]);
});

it("accepts a privacy-preserving Cloudflare summary without a metric and does not clamp its displayed percentage", () => {
	const cloud = {id:"cf:summary", name:"Cloudflare", kind:"cloudflare", phase:"notice", started_at:123};
	const unsafe = {account_id:"secret", quota:3000, used:2141, metric:"unexpected private data"};
	const events = [0,125.5,1e6,-1,1e6+1,Infinity,NaN,null,"80"].map(usage_percent => ({...cloud,usage_percent,...unsafe}));
	expect(readNoticeLedger({version:1,mode:"guest-dot",more:false,events})?.events).toEqual(
		[0,125.5,1e6].map(usage_percent=>({...cloud,usage_percent})),
	);
});

it("preserves the winning Cloudflare metric and distinguishes the three exact warning bands", () => {
	const cloud = {id:"cf:winner", name:"Cloudflare", kind:"cloudflare", phase:"notice", started_at:123};
	const levels = [[0,"green"],[69.999,"green"],[70,"orange"],[89.999,"orange"],[90,"red"],[100,"red"],[150,"red"]] as const;
	const events = levels.map(([usage_percent])=>({...cloud,metric:"d1Read",usage_percent}));
	expect(readNoticeLedger({version:1,mode:"guest-dot",more:false,events})?.events).toEqual(events);
	expect(levels.map(([percent])=>cloudflareUsageSeverity(percent))).toEqual(levels.map(([,color])=>color));
	expect(cloudflareUsageSeverity(undefined)).toBeUndefined();
});

it("accepts the expired-but-still-online notice only with an expiry date and a notice phase", () => {
	const event = {id:"expired",name:"Test node",kind:"expiry_online",phase:"notice",started_at:1800000000000,read:false,expires_on:"2026-12-10"};
	const read = (events:unknown[]) => readNoticeLedger({version:1,events,more:false})?.events;
	expect(read([event])).toEqual([event]);
	expect(read([{...event,expires_on:undefined},{...event,phase:"recovery"}])).toEqual([]);
});

it("reads renewal facts without passing through price, private metadata or invalid dates", () => {
	const event = {id:"renew",name:"Test node",kind:"renewal_manual",phase:"notice",started_at:1800000000000,read:false,
		renewal_from_date:"2026-12-10",renewal_to_date:"2027-01-10"};
	const read = (events:unknown[]) => readNoticeLedger({version:1,events,more:false})?.events;
	expect(read([{...event,price:5,manual_renewal_record:"private"}])).toEqual([event]);
	expect(read([{...event,renewal_to_date:"unavailable"}])).toEqual([]);
});

it("opts into guest detail with an explicit flag independent of guest-dot mode", () => {
	const feed = {version:1,more:false,events:[]};
	expect(readNoticeLedger(feed)?.guestDetails).toBe(false);
	expect(readNoticeLedger({...feed,guest_details:"true"})?.guestDetails).toBe(false);
	expect(readNoticeLedger({...feed,guest_details:true})).toMatchObject({guestDetails:true,guestDot:false});
	expect(readNoticeLedger({...feed,guest_details:true,mode:"guest-dot"})).toMatchObject({guestDetails:true,guestDot:true});
});

it("accepts a clean CF reset event as an unread recovery", () => {
	const event = {id:"cloudflare-reset:2026-12-12", name:"Cloudflare", kind:"cloudflare", phase:"recovery", started_at:1797033600000, read:false};
	const config = {version:1,more:false,events:[event],unread:1};
	expect(readNoticeLedger(config)?.events).toEqual([event]);
});

it("reads only validated public fields of a monthly traffic pool gap", () => {
	const gap={id:"traffic-pool-gap:hash",name:"Traffic pool",kind:"traffic_pool_gap",phase:"notice",
		started_at:1_800_000_000_000,gap_from:1_799_998_000_000,gap_to:1_799_999_000_000};
	const value={version:1,more:false,mode:"guest-dot",events:[] as unknown[]};
	expect(readNoticeLedger({...value,events:[{...gap,poolId:"hidden",nodeName:"private"}]})?.events).toEqual([gap]);
	for (const invalid of [{...gap,gap_to:gap.gap_from},{...gap,gap_to:gap.started_at+1},
		{...gap,gap_from:"bad"},{...gap,name:"private"},{...gap,phase:"recovery"}]) {
		expect(readNoticeLedger({...value,events:[invalid]})?.events).toEqual([]);
	}
});
