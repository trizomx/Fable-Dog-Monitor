import { digest, matchStep, unseal } from './crypto.js';
const initialized = new WeakSet();
export async function ensure(db) {
  if (initialized.has(db)) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS admin_totp (
      id INTEGER PRIMARY KEY CHECK (id=1), gen TEXT NOT NULL DEFAULT '', seed TEXT NOT NULL DEFAULT '',
      last_step INTEGER NOT NULL DEFAULT -1, recovery TEXT NOT NULL DEFAULT '[]',
      pending TEXT, owner TEXT, expires INTEGER)`),
    db.prepare('INSERT OR IGNORE INTO admin_totp (id) VALUES (1)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS admin_totp_logins (
      ticket TEXT PRIMARY KEY, binding TEXT NOT NULL, gen TEXT NOT NULL, expires INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0)`),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_admin_totp_expiry ON admin_totp_logins(expires)'),
    db.prepare('CREATE TABLE IF NOT EXISTS admin_totp_rate (scope TEXT PRIMARY KEY, bucket INTEGER NOT NULL, count INTEGER NOT NULL)')
  ]);
  initialized.add(db);
}
export const state = db => db.prepare('SELECT * FROM admin_totp WHERE id=1').first();
export async function reserve(db, scope, limit) {
  const bucket = Math.floor(Date.now() / 60000);
  return Boolean(await db.prepare(`INSERT INTO admin_totp_rate(scope,bucket,count) VALUES(?,?,1)
    ON CONFLICT(scope) DO UPDATE SET bucket=excluded.bucket,
      count=CASE WHEN bucket=excluded.bucket THEN count+1 ELSE 1 END
    WHERE bucket!=excluded.bucket OR count<? RETURNING count`).bind(scope,bucket,limit).first());
}
export async function useFactor(db, env, row, value) {
  if (!row?.seed || typeof value !== 'string' || value.length > 32) return false;
  const input = value.trim();
  if (/^\d{6}$/.test(input)) {
    const step = await matchStep(await unseal(env, row.seed), input);
    if (step < 0) return false;
    return Boolean(await db.prepare('UPDATE admin_totp SET last_step=? WHERE id=1 AND gen=? AND last_step<? RETURNING id').bind(step,row.gen,step).first());
  }
  const normalized = input.toUpperCase().replace(/-/g, '');
  if (!/^[A-Z2-7]{16}$/.test(normalized)) return false;
  const hash = await digest(normalized);
  // Select the matching index within the same UPDATE so concurrent consumptions
  // cannot reuse a code or overwrite consumption of a different recovery code.
  return Boolean(await db.prepare(`UPDATE admin_totp SET recovery=json_remove(recovery,'$[' || (SELECT key FROM json_each(recovery) WHERE value=?) || ']')
    WHERE id=1 AND gen=? AND EXISTS(SELECT 1 FROM json_each(recovery) WHERE value=?) RETURNING id`).bind(hash,row.gen,hash).first());
}
