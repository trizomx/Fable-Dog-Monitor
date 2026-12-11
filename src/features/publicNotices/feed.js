import { archivedLegacyNoticeIds, listNoticeEvents } from './events.js';
import { listActiveAlerts, seedNoticeEvents } from './alerts.js';
import { listNoticeItems } from './store.js';

// Opt-in capability, not inferred from the theme, version string or installed plugins.
export async function publicNoticeFeature(db, settings, mayView, isAdministrator = false, now = Date.now(), eventPage = 0) {
  if (!mayView || settings.public_notice_enabled !== 'true') return {};

  try {
    let guestDot = false;
    let guestDetails = false;
    if (!isAdministrator) {
      // Do not let a stale per-isolate settings cache disclose notices after guest access is disabled.
      const primary = typeof db.withSession === 'function' ? db.withSession('first-primary') : db;
      const policy = await primary.prepare(`SELECT
        json_extract(value,'$.public_notice_enabled') AS enabled,
        COALESCE(json_extract(value,'$.public_notice_guest_enabled'),'true') AS guest,
        COALESCE(json_extract(value,'$.public_notice_guest_shared'),'true') AS shared,
        json_extract(value,'$.public_notice_guest_details') AS details
        FROM settings WHERE key = 'site_options'`).first();
      if (!policy || policy.enabled !== 'true' || policy.guest !== 'true') return {};
      guestDot = policy.shared === 'false';
      guestDetails = policy.details === 'true';
    }
    const view = isAdministrator ? 'signed-in' : 'visitor';
    const [items, alerts] = await Promise.all([
      settings.show_expire === 'true' ? listNoticeItems(db, settings, view, now) : [],
      listActiveAlerts(db, settings, view)
    ]);
    // Older themes still read this separate payload. Never fall back to
    // unfiltered rows if the archive state cannot be loaded.
    const archived = await archivedLegacyNoticeIds(db,[...items,...alerts].map(item=>item.id));
    const visibleAlerts = alerts.filter(item=>!archived.has(item.id));
    const legacy = { fable_public_notices: { version: 1, items:items.filter(item=>!archived.has(item.id)), ...(visibleAlerts.length ? {alerts:visibleAlerts} : {}) } };
    const detailCapability = guestDetails ? {guest_details:true} : {};
    try {
      await seedNoticeEvents(db, settings);
      const ledger = await listNoticeEvents(db, isAdministrator ? 'signed-in' : 'public', eventPage);
      if (guestDot) {
        const events = ledger.events.map(({read, ...event}) => event);
        return {...legacy, fable_notice_events: {version:1, mode:'guest-dot', events, more:ledger.more, ...detailCapability}};
      }
      return {...legacy, fable_notice_events: {version:1, ...ledger, ...detailCapability}};
    } catch {
      return {...legacy, fable_notice_events: {version:1, events:[], more:false, unread:0, ...(guestDot ? {mode:'guest-dot'} : {})}};
    }
  } catch {
    // Never serve all notices without suppression if state lookup fails.
    return {};
  }
}
