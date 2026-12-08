// One atomic setting keeps installation and activation consistent during concurrent writes.
// Missing = legacy installed/on. Unexpected legacy values are installed/off (fail closed).
const KEY = 'plugin:advanced_history:enabled';
const REMOVED = 'uninstalled';
export async function getHistoryInstallation(db) {
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(KEY).first();
  return { installed: row?.value !== REMOVED, enabled: row === null || row.value === 'true' };
}

export async function reinstallHistory(db) {
  // Missing is already installed, not a new installation; never reset an existing installation.
  const { meta } = await db.prepare("UPDATE settings SET value = 'false' WHERE key = ? AND value = ?")
    .bind(KEY, REMOVED).run();
  return meta.changes > 0;
}

async function updateInstalled(db, value) {
  // The first mutation on a legacy database can insert the row. Once removed, neither
  // a stale toggle nor a second remove may resurrect it. IS NOT also handles SQL NULL.
  const { meta } = await db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE settings.value IS NOT ?'
  ).bind(KEY, value, REMOVED).run();
  return meta.changes > 0;
}

export const setHistoryEnabled = (db, enabled) => updateInstalled(db, String(enabled));
export const uninstallHistory = (db) => updateInstalled(db, REMOVED);
