import { HISTORY_MAX_PARTITION_ID, HISTORY_MAX_TIME_KEY, HISTORY_PARTITION_MULTIPLIER } from '../../database/indexOptimization.js';
import { SERVER_ONLINE_WINDOW_MS } from '../../utils/config.js';

const THREE_DAYS_MS=3*86400000;

export const openDateNotices="is_deleted=0 AND phase='notice' AND kind IN ('expiry','billing')";
export const deletableDateNotices=`${openDateNotices} AND expires_on IS NOT NULL`;
// Date reminder detail is otherwise empty; this internal marker distinguishes
// system retirement from an operator's explicit deletion without new columns.
export const offlineRetiredDateDetail='{"retired":"long_offline"}';
export const retiredDateNotices=`is_deleted=1 AND phase='notice' AND kind IN ('expiry','billing')
  AND detail='${offlineRetiredDateDetail}'`;
export const staleDateNoticeCutoff=(now) => now-SERVER_ONLINE_WINDOW_MS-THREE_DAYS_MS;

// Same live history as the offline detector, but no isolate cache/replica
// snapshot. One primary-key range seek; a recycled partition or a node with
// no observed live sample is not proof of a 72-hour outage. Backfill uses a
// distinct table. HTTP and WSS both persist live rows (WSS at 30–180 seconds).
export const longOfflineSql=s => `(
  ${s}.history_partition_id BETWEEN 1 AND ${HISTORY_MAX_PARTITION_ID} AND COALESCE((
    SELECT CASE WHEN h.server_id=${s}.id AND h.timestamp >= MAX(1,CASE
      WHEN ${s}.timestamp > 0 AND ${s}.timestamp < 10000000000 THEN ${s}.timestamp * 1000
      ELSE COALESCE(${s}.timestamp,0) END) THEN h.timestamp < ? ELSE 0 END
    FROM metrics_history h WHERE h.id BETWEEN ${s}.history_partition_id * ${HISTORY_PARTITION_MULTIPLIER}
      AND ${s}.history_partition_id * ${HISTORY_PARTITION_MULTIPLIER} + ${HISTORY_MAX_TIME_KEY}
    ORDER BY h.id DESC LIMIT 1
  ),0))`;
