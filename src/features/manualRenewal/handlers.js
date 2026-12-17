import { writeRenewalWithEvent } from '../publicNotices/renewal.js';
import { ensureManualRenewalColumn, ensureTrafficResetColumns, ensureServerExpiryColumns } from '../../database/updateDatabase.js';
import { AppError,createErrorResponse,createBadRequestResponse, createNotFoundResponse, createSuccessResponse } from '../../utils/errors.js';
import { clearServersListCache } from '../../utils/cache.js';
import { scheduleAgentConfigChanged } from '../../utils/agentConfigNotify.js';
import { normalizeExpiryZone, parseExpiryWallTime } from '../../shared/expiry-schedule.js';
import { makeRenewalSchedule } from '../renewal/schedule.js';
import { expiryTrafficBoundary, isExpiryTrafficMode, newExpiryTrafficRevision } from '../trafficExpiry/follow.js';

const expiryFields = ['expire_date','expire_at_ms','expire_timezone','renewal_schedule'];
const protectedFields = [...expiryFields,'auto_renewal','traffic_reset_recurrence','traffic_expiry_revision','traffic_expiry_zone','traffic_expiry_due_ms'];
const capture = (row, keys = protectedFields) => Object.fromEntries(keys.map(k=>[k,row[k] ?? null]));
const matches = (a, b, keys = protectedFields) => !!b && keys.every(k=>Object.hasOwn(b,k) && (a[k] ?? null) === b[k]);
const isId = id=>typeof id==='string' && /^[a-z0-9_-]{1,128}$/i.test(id);

function parseManualRecord(raw) {
  try {
    const r=JSON.parse(raw || 'null');
    if (!r || r.v!==1 || !/^[0-9a-f]{32}$/.test(r.id) ||
        !Number.isSafeInteger(r.recorded_at) || !r.before || !r.after) return null;
    return r;
  } catch { return null; }
}

// The full CAS record is kept private. The list exposes only the display
// values and only while the current date is still the recorded after state.
export function currentManualRenewal(row) {
  const r=parseManualRecord(row?.manual_renewal_record);
  if (!r || r.undone_at != null || !matches(row,r.after,expiryFields)) return null;
  return {id:r.id,recorded_at:r.recorded_at,before:capture(r.before,expiryFields.slice(0,3)),
    after:capture(r.after,expiryFields.slice(0,3)),can_undo:matches(row,r.after)};
}

function manualResult(row) {
  return {...capture(row,expiryFields),auto_renewal:row.auto_renewal,manual_renewal:currentManualRenewal(row)};
}

async function persist(db,row,after,record,undo,now,settings) {
  const changes = [...expiryFields,'traffic_expiry_revision','traffic_expiry_due_ms'];
  const update=db.prepare(`UPDATE servers SET ${changes.map(k=>`${k}=?`).join(',')},manual_renewal_record=?
    WHERE id=? AND manual_renewal_record IS ? AND ${protectedFields.map(k=>`${k} IS ?`).join(' AND ')}`)
    .bind(...changes.map(k=>after[k] ?? null),JSON.stringify(record),row.id,row.manual_renewal_record ?? null,
      ...protectedFields.map(k=>row[k] ?? null));
  const result=await writeRenewalWithEvent(db,update,row.id,undo?'renewal_undo':'renewal_manual',now,row,after,record.id,settings);
  return Number(result.meta?.changes || 0)===1;
}

async function execute({env,data,ctx,sys},undo) {
  if (!isId(data.id)) return createBadRequestResponse('invalidIdFormat');
  const db=env.DB;
  await ensureServerExpiryColumns(db);
  await ensureTrafficResetColumns(db);
  await ensureManualRenewalColumn(db);
  const primary=(typeof db.withSession==='function' ? db.withSession('first-primary') : null) || db;
  const row=await primary.prepare('SELECT * FROM servers WHERE id=?').bind(data.id).first();
  if (!row) return createNotFoundResponse('serverNotFound');
  const now=Date.now();
  let after,record;
  if (undo) {
    const r=parseManualRecord(row.manual_renewal_record);
    if (!r || r.undone_at != null || r.id!==data.renewal_id || !matches(row,r.after)) return createBadRequestResponse('manualRenewalConflict');
    after=r.before;
    if (isExpiryTrafficMode(row)) {
      // Never undo traffic accounting. An elapsed boundary retained at
      // registration stays valid; an early, canceled plan uses a fresh revision.
      const due=Number(row.traffic_expiry_due_ms || 0);
      after={...after,traffic_expiry_due_ms:due || null,
        traffic_expiry_revision:due>0 && row.traffic_expiry_revision ? row.traffic_expiry_revision : newExpiryTrafficRevision()};
    }
    record={...r,undone_at:now};
  } else {
    if (!matches(row,data.expected_expiry,expiryFields)) return createBadRequestResponse('manualRenewalConflict');
    const expiry=parseExpiryWallTime(data.expire_at_local,data.expire_timezone,data.expire_disambiguation);
    const oldBoundary=expiryTrafficBoundary({...row,traffic_expiry_zone:row.traffic_expiry_zone || normalizeExpiryZone(sys?.expire_notification_timezone || sys?.notification_timezone)});
    if (!expiry || expiry.expire_at_ms<=now || (oldBoundary && expiry.expire_at_ms<=oldBoundary))
      return createBadRequestResponse('manualRenewalLater');
    const schedule=makeRenewalSchedule(undefined,expiry,row,row.renewal_schedule);
    if (schedule===false) return createBadRequestResponse('invalidRenewalSchedule');
    const before=capture(row);
    after={...before,...capture(expiry,expiryFields),renewal_schedule:schedule};
    if (isExpiryTrafficMode(row)) {
      const past=Math.max(Number(row.traffic_expiry_due_ms || 0),oldBoundary && oldBoundary<=now ? oldBoundary : 0);
      after.traffic_expiry_due_ms=past || null;
      after.traffic_expiry_revision=past && row.traffic_expiry_revision ? row.traffic_expiry_revision : newExpiryTrafficRevision();
    }
    record={v:1,id:newExpiryTrafficRevision(),recorded_at:now,before,after,undone_at:null};
  }
  if (!await persist(db,row,after,record,undo,now,sys)) return createBadRequestResponse('manualRenewalConflict');
  clearServersListCache();
  scheduleAgentConfigChanged(env,ctx,row.id);
  return createSuccessResponse({server:manualResult({...row,...after,manual_renewal_record:JSON.stringify(record)}),
    message:undo ? 'manualRenewalUndone' : 'manualRenewalSaved'},{'Cache-Control':'private, no-store'});
}

async function handle(params,undo) {
  try { return await execute(params,undo); }
  catch (e) {
    console.warn('[manual-renewal] Could not persist the expiry and its ledger event:', e?.message || e);
    return createErrorResponse(new AppError('operationFailed',500),false);
  }
}

export const manualRenewalAdminActions = {
  record_manual_renewal: params => handle(params,false),
  undo_manual_renewal: params => handle(params,true)
};
