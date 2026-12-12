import test from 'node:test';
import assert from 'node:assert/strict';
import { formatNoticeExpiry, formatServerExpiry } from '../src/shared/expiry-schedule.js';

test('admin notice display keeps provider wall time without the zone and pads legacy dates', () => {
  const instant = Date.parse('2027-01-01T21:04:05Z');
  assert.equal(formatNoticeExpiry('2027-01-02', instant, 'Asia/Shanghai'), '2027-01-02 05:04:05');
  assert.equal(formatNoticeExpiry('2027-01-02', null, null), '2027-01-02 00:00:00');
  assert.equal(formatNoticeExpiry(), '');
  assert.equal(formatServerExpiry({expire_at_ms: instant, expire_timezone: 'Asia/Shanghai'}),
    '2027-01-02 05:04:05 (Asia/Shanghai)');
});
