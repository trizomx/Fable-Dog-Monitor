import { createBadRequestResponse, createSuccessResponse } from '../../utils/errors.js';
import { listNoticeItems, parseNoticeStateUpdate, setNoticeState } from './store.js';

async function getNotices({ env, sys }) {
  try {
    const items = await listNoticeItems(env.DB, sys, 'management');
    return createSuccessResponse({
      items, enabled: sys.public_notice_enabled === 'true', show_expire: sys.show_expire === 'true'
    }, { 'Cache-Control': 'private, no-store' });
  } catch {
    return createBadRequestResponse('operationFailed');
  }
}

export const publicNoticeAdminActions = {
  list_public_notices: getNotices,
  async set_public_notice_state(context) {
    const update = parseNoticeStateUpdate(context.data);
    if (!update) return createBadRequestResponse('operationFailed');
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
