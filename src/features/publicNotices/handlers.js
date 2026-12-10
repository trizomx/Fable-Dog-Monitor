import { listActiveAlertPage } from './alerts.js';
import { createBadRequestResponse, createSuccessResponse } from '../../utils/errors.js';
import { listNoticeItems, parseNoticeStateUpdate, setNoticeState } from './store.js';

function noticePage(data) {
  const page = data?.alert_page ?? 0;
  return Number.isSafeInteger(page) && page >= 0 && page <= 100000 ? page : null;
}

async function getNotices({ env, sys, data }) {
  const page = noticePage(data);
  if (page === null) return createBadRequestResponse('operationFailed');
  try {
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
  async set_public_notice_state(context) {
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
