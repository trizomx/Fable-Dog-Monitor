import { listNoticeItems } from './store.js';

// Opt-in capability, not inferred from the theme, version string or installed plugins.
export async function publicNoticeFeature(db, settings, mayView, isAdministrator = false, now = Date.now()) {
  if (!mayView || settings.public_notice_enabled !== 'true') return {};
  const present = items => ({ fable_public_notices: { version: 1, items } });
  if (settings.show_expire !== 'true') return present([]);

  try {
    return present(await listNoticeItems(db, settings, isAdministrator ? 'signed-in' : 'visitor', now));
  } catch {
    // Never serve all notices without suppression if state lookup fails.
    return {};
  }
}
