import { getHistoryPackage, HISTORY_PACKAGE } from './package.js';

// Missing, "true", and "false" belong specifically to the #75 baseline,
// never to the newest package. Keep the old boolean storage for that release.
const KEY = 'plugin:advanced_history:enabled';
const BASE = HISTORY_PACKAGE.version;
const REMOVED = 'uninstalled';
const structured = "json_valid(value) AND substr(value,1,1) = '{'";
const versionExpression = `CASE WHEN ${structured} THEN json_extract(value,'$.version') ELSE ? END`;
const enabledExpression = `CASE WHEN ${structured} THEN json_extract(value,'$.enabled') ELSE value = 'true' END`;
const encode = (version, enabled) => version === BASE ? String(enabled) : JSON.stringify({ version, enabled });

export async function getHistoryInstallation(db) {
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(KEY).first();
  if (!row || row.value === 'true' || row.value === 'false') {
    return { installed: true, enabled: !row || row.value === 'true', version: BASE };
  }
  if (row.value === REMOVED) return { installed: false, enabled: false, version: BASE };
  try {
    const { version, enabled } = JSON.parse(row.value);
    if (typeof version === 'string') return { installed: true, enabled: !!getHistoryPackage(version) && enabled === true, version };
  } catch {}
  return { installed: true, enabled: false, version: BASE };
}

export async function reinstallHistory(db, version = BASE) {
  if (!getHistoryPackage(version)) return false;
  // Missing is already installed, not a new installation; never reset an existing installation.
  const { meta } = await db.prepare("UPDATE settings SET value = ? WHERE key = ? AND value = ?")
    .bind(encode(version, false), KEY, REMOVED).run();
  return meta.changes > 0;
}

export async function setHistoryEnabled(db, enabled) {
  const { meta } = await db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value =
      CASE WHEN ${structured} THEN json_set(value,'$.enabled',json(excluded.value)) ELSE excluded.value END
    WHERE settings.value IS NOT ?
  `).bind(KEY, String(enabled), REMOVED).run();
  return meta.changes > 0;
}

export async function uninstallHistory(db) {
  const { meta } = await db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE settings.value IS NOT ?
  `).bind(KEY, REMOVED, REMOVED).run();
  return meta.changes > 0;
}

export async function setHistoryVersion(db, expected, next) {
  if (!getHistoryPackage(next)) return false;
  const saved = next === BASE
    ? `CASE WHEN (${enabledExpression}) = 1 THEN 'true' ELSE 'false' END`
    : `json_object('version', ?, 'enabled', json(CASE WHEN (${enabledExpression}) = 1 THEN 'true' ELSE 'false' END))`;
  // The boolean expression reads the latest enabled flag from the same write.
  // A stale catalogue action never resurrects an uninstalled history plugin.
  const { meta } = await db.prepare(`
    INSERT INTO settings (key,value)
      SELECT ?, ? WHERE ? = ? OR EXISTS (SELECT 1 FROM settings WHERE key = ?)
    ON CONFLICT(key) DO UPDATE SET value = ${saved}
    WHERE settings.value IS NOT ? AND (${versionExpression}) = ?
  `).bind(KEY, encode(next, true), expected, BASE, KEY, ...(next === BASE ? [] : [next]), REMOVED, BASE, expected).run();
  return meta.changes > 0;
}
