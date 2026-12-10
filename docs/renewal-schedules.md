# Panel expiry rollover rules

In **Edit server → Expiry rollover rule**, each server can keep the legacy behavior (the default), use manual updates, move forward after a fixed number of days, or move forward by calendar months. This is **panel bookkeeping**, not a payment or a check with the provider.

- **Legacy behavior** continues to use the old billing-cycle field and automatic-renewal checkbox, with the same advancement timing. An upgrade does not opt any old node into a new rule.
- **Fixed days**: set any positive number of days. For a provider-confirmed precise time, one day is 24 hours; after a daylight-saving change the wall clock may differ. A date-only rule advances calendar dates and becomes due on that date in the chosen provider time zone.
- **Calendar months**: enter 1 (monthly), 3 (quarterly), 6 (half-yearly), 12 (yearly), 24 or 36, or another positive number of months. Use the first expiry’s day, or enter a day from 1 to 31. A short month temporarily clamps to its last day; later months resume the original anchor (Jan 31 → Feb 28 → Mar 31). Precise mode preserves the provider's local clock, using the date rule's DST disambiguation for generated times.
- **Manual**: set each new date yourself; automatic renewal is unavailable in this mode.

**Automatic renewal** is independent of the fixed-day or calendar-month rule. Turning it off keeps the current expiry as-is and retains the interval and original anchor. Turning it back on resumes that rule; if already past expiry, the next scan advances to the first future cycle. Previously enabled schedules stay enabled. A paused node is eligible for expiry reminders again, subject to existing notification settings.

The minute scanner is only enabled after the site first opts a node into a new automatic rule. For a new automatic rule the minute task only advances at or after the due boundary, independent of notification lead time. After downtime spanning several cycles, it calculates the first future date from the original calendar anchor and writes once, with a conditional update to avoid double-advancing. Existing history is not rewritten. The editor previews the next cycle rather than moving the date before save.

The rule is an optional versioned per-node value. The original date, precise time, billing cycle, legacy settings, Agent protocol, and traffic reset remain separate. Copies/backups preserve the anchor and paused state. Paused rules use the existing manual mode with nested resume settings, so older Workers do not renew them. Old editors that omit the rule preserve it. A deliberate expiry change re-anchors a configured rule. Stale edits are rejected if a scan advanced the date first. There is no public schedule API.
