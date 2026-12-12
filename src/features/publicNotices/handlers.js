import { batchUpdateNoticeEvents, collectDateNotices, listNoticeEvents, readVisibleNoticeEvent, updateNoticeEvent } from './events.js';
import { listActiveAlertPage, seedNoticeEvents } from './alerts.js';
import { createBadRequestResponse, createSuccessResponse } from '../../utils/errors.js';
import { listNoticeItems, parseNoticeStateUpdate, setNoticeState } from './store.js';

function noticePage(data) {
  const page = data?.alert_page ?? 0;
  return Number.isSafeInteger(page) && page >= 0 && page <= 100000 ? page : null;
}

async function getNotices({ env, sys, data }, batchResult = {}) {
  const page = noticePage(data);
  if (page === null) return createBadRequestResponse('operationFailed');
  try {
    if (data?.ledger === true) {
      if (data.archive !== undefined && typeof data.archive !== 'boolean') return createBadRequestResponse('operationFailed');
      await Promise.all([collectDateNotices(env.DB, sys), seedNoticeEvents(env.DB, sys)]);
      const {events, more} = await listNoticeEvents(env.DB, data.archive ? 'archive' : 'management', page);
      return createSuccessResponse({...batchResult, items:events, alert_page:page, more_alerts:more,
        enabled:sys.public_notice_enabled === 'true'}, {'Cache-Control':'private, no-store'});
    }
    const [alerts, expiry] = await Promise.all([listActiveAlertPage(env.DB, sys, 'management', page), page === 0 ? listNoticeItems(env.DB, sys, 'management') : []]);
    const items = [...alerts.items,...expiry];
    return createSuccessResponse({
      items, alert_page: page, more_alerts: alerts.more, enabled: sys.public_notice_enabled === 'true', show_expire: sys.show_expire === 'true'
    }, { 'Cache-Control': 'private, no-store' });
  } catch {
    return createBadRequestResponse('operationFailed');
  }
}

export const publicNoticeAdminActions = {
  list_public_notices: getNotices,
  async batch_public_notice_state(context) {
    const {env,data}=context;
    if (noticePage(data) === null || typeof data.operation !== 'string')
      return createBadRequestResponse('operationFailed');
    try {
      const updated=await batchUpdateNoticeEvents(env.DB,data.ids,data.operation,data.archive);
      if (updated === null) return createBadRequestResponse('operationFailed');
      return getNotices({...context,data:{...data,ledger:true}}, {processed:updated});
    } catch {
      return createBadRequestResponse('operationFailed');
    }
  },
  async read_public_notice({request, env, data}) {
    // Require the same JSON request shape as other authenticated settings actions.
    if (request.headers.get('Content-Type')?.split(';',1)[0].trim().toLowerCase() !== 'application/json')
      return createBadRequestResponse('operationFailed');
    try {
      const unread = await readVisibleNoticeEvent(env.DB, data.id, true);
      if (unread === null) return createBadRequestResponse('publicNoticeRefreshNeeded');
      return createSuccessResponse({success:true,unread}, {'Cache-Control':'private, no-store'});
    } catch {
      return createBadRequestResponse('operationFailed');
    }
  },
  async set_public_notice_state(context) {
    if (context.data?.ledger === true) {
      try {
        if (noticePage(context.data) === null ||
            (context.data.archive !== undefined && typeof context.data.archive !== 'boolean') || !await updateNoticeEvent(context.env.DB, context.data.id, context.data))
          return createBadRequestResponse('publicNoticeRefreshNeeded');
        return getNotices(context);
      } catch {
        return createBadRequestResponse('operationFailed');
      }
    }
    const update = parseNoticeStateUpdate(context.data);
    if (!update || noticePage(context.data) === null) return createBadRequestResponse('operationFailed');
    try {
      if (!await setNoticeState(context.env.DB, context.sys, update)) {
        return createBadRequestResponse('publicNoticeRefreshNeeded');
      }
      return getNotices(context);
    } catch {
      return createBadRequestResponse('operationFailed');
    }
  }
};
