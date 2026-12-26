// The browser's wall clock is not trusted. Use a recent Worker timestamp
// from the detail response plus elapsed monotonic time, then have the
// Worker confirm the slot again on all three priming requests.
const MAX_SAMPLE_RTT_MS=4_000;
const MAX_CLOCK_AGE_MS=30_000;
const SLOT_MS=10_000;

export type SampledLatencySeedClock={serverNow:number;received:number};

export function sampleLatencySeedClock(value:unknown,started:number,received:number):SampledLatencySeedClock|null {
	if (!value || typeof value!=="object" || !("v" in value) || value.v!==1 || !("now" in value) ||
		typeof value.now!=="number" || !Number.isSafeInteger(value.now) || value.now<=0) return null;
	const roundTrip=received-started;
	if (!Number.isFinite(roundTrip) || roundTrip<0 || roundTrip>MAX_SAMPLE_RTT_MS) return null;
	return {serverNow:value.now,received};
}

export function latencySeedPrimeAnchor(sample:SampledLatencySeedClock|null,now:number):number|null {
	if (!sample) return null;
	const age=now-sample.received;
	if (!Number.isFinite(age) || age<0 || age>=MAX_CLOCK_AGE_MS) return null;
	const anchor=Math.floor((sample.serverNow+age)/SLOT_MS)*SLOT_MS;
	return Number.isSafeInteger(anchor) && anchor>0 ? anchor : null;
}
