# Nezha network chart: bounded HTTP updates

Network → 1 day requests one authenticated 24-hour task history. While visible, it reconciles every 5 minutes using the canonical 30-second buckets, not the raw latest-result API. Probe cadence and ingestion are unchanged. The tail overlaps the preceding 15 minutes and rounds its start down to an hour (15–75 minutes) to preserve hourly fallback on legacy or mixed storage. New data replaces the matching task, revision, series and bucket; points older than 24 hours roll off. Late direct-archive updates outside the tail can trigger at most one closed-hour repair per cycle. Legacy replay older than the overlap, or manual edits that preserve a direct hour's counter, require **Refresh task history**.

A hidden page stops polling. On return with a valid cursor it requests missing data in at most hour-sized chunks; an expired 24-hour window or a changed roster requires a new seed. An ordinary fetch failure keeps the plotted points and backs off; confirmed permission loss clears task history. Remount, other node, access scope, old Worker compatibility and manual full refresh are handled separately. Existing 7- and 30-day timer behavior is unchanged. There is no new WebSocket or background write.

Worker JSON bodies and single-flight records are per binding, isolate, access class, visible roster, node, mode and range. Every request rechecks current access. Memory limits: 48 entries, 6 MiB size estimate, eight active owners. New requests can share a recent response for 25 seconds; an **old tab still sending plain 24-hour requests** receives its original schema. Its Worker reuses the 24-hour seed for five minutes, then updates that same seed via a short tail and at most one changed hour using the identical merge routine. Packed-history nodes with NextTrace also refresh its live endpoint fields via indexed latest records, not history scans. On older installations without packed storage, plain clients splice a short tail on each request to preserve the original immediate read-after-write behavior. After 15 minutes without maintaining the seed, on eviction, or in a different cold isolate, a full load is still needed. This is not an account-wide quota guarantee; refreshing old tabs moves the seed to browser memory, avoiding dependence on a warm isolate for continuity. The new theme with an old Worker falls back to a single snapshot and manual refresh rather than restarting full-day polling.

Local checks: build the Nezha theme and run its Vitest tests, run the SQLite-backed Worker tests (`node --test test/monitor-packed-preview.test.js`), and run the built-theme browser check (`CHROMIUM_BIN=/path/to/chrome python test/monitor-latency-browser.py`). To measure workerd D1 rows, run `BASELINE_ROOT=/path/to/b94bbb8 ROLLOVER=1 BENCH_HOURS=24 node scripts/bench-monitor-http.mjs`; use `ROLLOVER=0 VIEWERS=1,20` for original, HTTP and retained old-tab traffic. All checks are local and exclude unrelated account work and isolate churn.


## Existing Agent WSS schedule

There is no new toggle, Agent configuration, or transport. The original 1-day HTTP seed advertises the existing UTC Agent WSS window only for public, non-Turnstile direct nodes with chartable tasks. In that window the chart can subscribe on the detail page's **existing** browser socket. Only validated, current TCP/ICMP samples from Agent WSS are sent; Agent POST is unchanged. Ordinary metrics, NextTrace, and other page sockets are unaffected. The browser won't treat a mere open socket or ready message as a live stream. An actual recent, progressing frame enables a 10-minute incremental archive audit; disabled scheduling, silence, unsupported Agents, password-only/Turnstile sites and browsers without the existing socket use the normal 5-minute incremental fallback. For mixed NextTrace histories the five-minute checks stay. Delayed data is still repaired through HTTP; no duplicate archive writes or scan are added per publication. Existing visibility cleanup and authorization rules apply and transport switches preserve the plotted curve.

Workerd accounting (synthetic one node, four probes every 30s, existing Agent preview once a minute; real metered D1 and chart messages with a simulated clock):
```sh
SCHEDULE=on BENCH_HOURS=24 node scripts/bench-monitor-scheduled.mjs
SCHEDULE=off BENCH_HOURS=24 node scripts/bench-monitor-scheduled.mjs
SCHEDULE=mixed BENCH_HOURS=24 node scripts/bench-monitor-scheduled.mjs
```
Mixed excludes UTC hours 19–22 (03:00–07:00 UTC+8). This measures chart D1 rows read/written and serialized egress, not total account usage or Cloudflare duration. The harness simulates existing chart sockets, with no new per-probe DO call. In production a visible chart on an active public node adds small permission queries and broadcasts using the already-awake Agent connection.

## Original 30-second chart on the indexed archive

**Network → 1 day** renders the original 30-second probe graph by default, with no overview/details switch, added labels or refresh control. The existing error retry affordance remains only when a request fails. The physical archive remains segmented in five-minute D1 rows; this does not set the graph's resolution. The initial 24-hour chart waits for nine disjoint slices under one backend time anchor (each at most three hours; at most three requests in parallel after the anchor). In entirely direct slices the Worker selects each physical row once, expands validated/deduplicated events itself, and emits the original 30-second shape, including genuine zero latency and all-timeout buckets. ICMP loss uses the actual packet totals, not an average of percentages. Startup, late repair, scoped cache, WSS, the five-minute HTTP fallback and existing clock/retention continue to work. A true mixed legacy/direct slice keeps the old read path instead of omitting legacy points; it can still be more expensive.

The five-minute aggregate column is retained for older deployed themes already browsing with `grain=300`. Old raw clients still use their old unsharded SQL cold seed; routine short updates remain bounded. A continuation uses a distinct operation so the preceding Worker cannot mistake an in-flight slice for a full-day query during rollout. No schema or data rollback is required for this change, and original raw blocks, packed retention, Agent writes, pre-existing main dashboard charts and NextTrace are unchanged. The original dense graph also restores its original larger response size relative to the five-minute theme. Quota savings are in D1 rows read, not a promise of reduced response bytes or Worker CPU.

For local Workerd billing and byte comparison with the last deployed worker:
```bash
BASELINE_ROOT=../fable-main-d1-overview-5m node scripts/bench-monitor-worker-fine.mjs
```

## Parallel first chart slices

The authorized detail response advertises a short-lived Worker clock sample.
With a recent sample, the browser can request parts 0, 1 and 2 together under
one shared anchor. The Worker accepts only its current 10-second slot for this
first wave. The remaining six requests use the ordinary anchored protocol.
This reduces four request rounds to three without changing the original
30-second graph, adding requests normally, or increasing concurrency above
three. There is no new preflight or background polling.

A stale or unsupported hint falls back to the ordinary first-anchor handshake
once. An older Worker that already returned a complete unsliced chart is not
asked to do it again. Authorization failures are not retried as a fallback.
Mixed Worker versions use `window.seed_prime_version: 1` to verify that the
first three parts came from Workers that enforce the strict freshness check.
The assembler removes this protocol-only field.
