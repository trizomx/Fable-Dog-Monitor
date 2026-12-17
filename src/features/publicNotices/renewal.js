import { ensureEventLog } from './events.js';
import { linkManualDateNotices } from './renewalDates.js';

export const RENEWAL_KINDS = ['renewal_manual','renewal_auto','renewal_undo'];

// Must follow the conditional UPDATE in the same D1 batch. SQLite changes()
// then describes exactly that previous statement; a lost CAS cannot emit.
function appendRenewalEvent(db,id,kind,now,before,after,actionId = null) {
  if (!RENEWAL_KINDS.includes(kind)) throw new Error('Invalid renewal event kind');
  const bound = before.expire_at_ms ?? before.expire_date;
  const eventId = `${kind}:${id}:${actionId ?? bound}`;
  return db.prepare(`INSERT INTO fable_notice_events
    (id,server_id,kind,phase,occurred_at,renewal_from_date,renewal_from_ms,renewal_from_timezone,
     renewal_to_date,renewal_to_ms,renewal_to_timezone)
    SELECT ?,?,?,'notice',?,?,?,?,?,?,? WHERE changes()>0
    ON CONFLICT(id) DO ${kind==='renewal_auto' ? 'UPDATE SET id=excluded.id' : 'NOTHING'}`).bind(eventId,id,kind,now,
      before.expire_date || null,before.expire_at_ms ?? null,before.expire_timezone || null,
      after.expire_date || null,after.expire_at_ms ?? null,after.expire_timezone || null);
}

// The collector already checks the current expiry in its INSERT. If it wins
// the race first, the renewal removes its row; if renewal wins, the collector
// cannot insert the obsolete occurrence. Preserve explicit user dismissals as
// tombstones, so an undo doesn't republish an alert the user deleted.
function removeOverdueNotice(db,id,before,guard,params=[]) {
  const bound=before.expire_at_ms ?? before.expire_date;
  return db.prepare(`DELETE FROM fable_notice_events
    WHERE id=? AND server_id=? AND kind='expiry_online' AND phase='notice'
      AND expire_at_ms IS ? AND (expire_at_ms IS NOT NULL OR expires_on IS ?)
      AND is_deleted=0 AND ${guard}`).bind(`expiry-online:${id}:${bound}`,id,
      before.expire_at_ms ?? null,before.expire_date ?? null,...params);
}

export function autoRenewalStatements(db,statement,id,now,before,after) {
  // A repeated auto advance from the same occurrence preserves its existing
  // audit row, but the successful CAS must still remove an overdue notice.
  return [statement,appendRenewalEvent(db,id,'renewal_auto',now,before,after),
    removeOverdueNotice(db,id,before,'changes()>0')];
}

export async function writeRenewalWithEvent(db,statement,id,kind,now,before,after,actionId = null,settings = {}) {
  await ensureEventLog(db);
  if (kind==='renewal_auto') {
    const [update]=await db.batch(autoRenewalStatements(db,statement,id,now,before,after));
    return update;
  }
  const statements=[statement,appendRenewalEvent(db,id,kind,now,before,after,actionId)];
  if (kind==='renewal_manual' || kind==='renewal_undo') {
    statements.push(linkManualDateNotices(db,id,before,after,actionId,kind==='renewal_undo',now,settings));
  }
  if (kind==='renewal_manual' && actionId) {
    // The date-linkage statement uses changes() from the audit insert, so
    // check this operation's unique audit key after it rather than inserting
    // any SQL between those two statements.
    statements.push(removeOverdueNotice(db,id,before,
      "EXISTS (SELECT 1 FROM fable_notice_events WHERE id=? AND kind='renewal_manual')",
      [`renewal_manual:${id}:${actionId}`]));
  }
  const [update]=await db.batch(statements);
  return update;
}
