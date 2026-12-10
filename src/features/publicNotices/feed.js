import { listActiveAlerts } from './alerts.js';
import { listNoticeItems } from './store.js';

// Opt-in capability, not inferred from the theme, version string or installed plugins.
export async function publicNoticeFeature(db, settings, mayView, isAdministrator = false, now = Date.now()) {
  if (!mayView || settings.public_notice_enabled !== 'true') return {};

  try {
    const view = isAdministrator ? 'signed-in' : 'visitor';
    const [items, alerts] = await Promise.all([
      settings.show_expire === 'true' ? listNoticeItems(db, settings, view, now) : [],
      listActiveAlerts(db, settings, view)
    ]);
    // Older v1 themes ignore alerts and still understand the original expiry array.
    return { fable_public_notices: { version: 1, items, ...(alerts.length ? {alerts} : {}) } };
  } catch {
    // Never serve all notices without suppression if state lookup fails.
    return {};
  }
}
