import { listNoticeEvents } from './events.js';
import { listActiveAlerts, seedNoticeEvents } from './alerts.js';
import { listNoticeItems } from './store.js';

// Opt-in capability, not inferred from the theme, version string or installed plugins.
export async function publicNoticeFeature(db, settings, mayView, isAdministrator = false, now = Date.now(), eventPage = 0) {
  if (!mayView || settings.public_notice_enabled !== 'true') return {};

  try {
    const view = isAdministrator ? 'signed-in' : 'visitor';
    const [items, alerts] = await Promise.all([
      settings.show_expire === 'true' ? listNoticeItems(db, settings, view, now) : [],
      listActiveAlerts(db, settings, view)
    ]);
    // Older v1 themes ignore alerts and still understand the original expiry array.
    const legacy = { fable_public_notices: { version: 1, items, ...(alerts.length ? {alerts} : {}) } };
    try {
      await seedNoticeEvents(db, settings);
      const ledger = await listNoticeEvents(db, 'public', eventPage);
      return {...legacy, fable_notice_events: {version:1, ...ledger}};
    } catch {
      return {...legacy, fable_notice_events: {version:1, events:[], more:false, unread:0}};
    }
  } catch {
    // Never serve all notices without suppression if state lookup fails.
    return {};
  }
}
