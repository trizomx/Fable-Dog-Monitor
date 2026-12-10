import { ensureEventLog } from './events.js';

export const RENEWAL_KINDS = ['renewal_manual','renewal_auto','renewal_undo'];

// Must follow the conditional UPDATE in the same D1 batch. SQLite changes()
// then describes exactly that previous statement; a lost CAS cannot emit.
export function appendRenewalEvent(db,id,kind,now,before,after,actionId = null) {
  if (!RENEWAL_KINDS.includes(kind)) throw new Error('Invalid renewal event kind');
  const bound = before.expire_at_ms ?? before.expire_date;
  const eventId = `${kind}:${id}:${actionId ?? bound}`;
  return db.prepare(`INSERT INTO fable_notice_events
    (id,server_id,kind,phase,occurred_at,renewal_from_date,renewal_from_ms,renewal_from_timezone,
     renewal_to_date,renewal_to_ms,renewal_to_timezone)
    SELECT ?,?,?,'notice',?,?,?,?,?,?,? WHERE changes()>0
    ON CONFLICT(id) DO NOTHING`).bind(eventId,id,kind,now,
      before.expire_date || null,before.expire_at_ms ?? null,before.expire_timezone || null,
      after.expire_date || null,after.expire_at_ms ?? null,after.expire_timezone || null);
}

export async function writeRenewalWithEvent(db,statement,id,kind,now,before,after,actionId = null) {
  await ensureEventLog(db);
  const [update]=await db.batch([statement,appendRenewalEvent(db,id,kind,now,before,after,actionId)]);
  return update;
}
