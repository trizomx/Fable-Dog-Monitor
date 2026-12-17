const schemas = new WeakMap()

export const UNINSTALL_ACTIVE = "(state IS 'running' OR state IS 'confirmed' OR (state IS 'queued' AND expires_at>?))"

export function ensureAgentUninstall(db) {
  if (!schemas.has(db)) {
    // The live row follows the node, including delete/restore of the same
    // UUID and timestamp. Completed ACKs live independently and are never
    // reinterpreted as work for a restored installation.
    const task = db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS fable_agent_uninstall (
        node_id TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
        generation INTEGER NOT NULL, key_hash TEXT NOT NULL UNIQUE,
        seen_at INTEGER, job_id TEXT UNIQUE, keep_data INTEGER, expires_at INTEGER,
        started_at INTEGER, state TEXT, updated_at INTEGER, failure TEXT
      ) WITHOUT ROWID`),
      db.prepare(`CREATE TABLE IF NOT EXISTS fable_agent_uninstall_receipt (
        job_id TEXT PRIMARY KEY, node_id TEXT NOT NULL, generation INTEGER NOT NULL, key_hash TEXT NOT NULL,
        keep_data INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('succeeded','failed')), failure TEXT,
        finalized INTEGER NOT NULL CHECK(finalized IN (0,1))
      ) WITHOUT ROWID`),
      db.prepare(`CREATE INDEX IF NOT EXISTS fable_agent_uninstall_receipt_node
        ON fable_agent_uninstall_receipt(node_id, updated_at DESC) WHERE finalized=1`),
      db.prepare(`CREATE INDEX IF NOT EXISTS fable_agent_uninstall_receipt_key
        ON fable_agent_uninstall_receipt(key_hash) WHERE finalized=1`)
    ]).catch(e => { schemas.delete(db); throw e })
    schemas.set(db, task)
  }
  return schemas.get(db)
}

export const uninstallReceipt = (db, id, job) => db.prepare(
  'SELECT * FROM fable_agent_uninstall_receipt WHERE job_id=? AND node_id=? AND finalized=1'
).bind(job, id).first()

export const latestUninstallReceipt = (db, id) => db.prepare(`
  SELECT * FROM fable_agent_uninstall_receipt WHERE node_id=? AND finalized=1 AND state='succeeded'
  ORDER BY updated_at DESC LIMIT 1
`).bind(id).first()

export const uninstallRow = (db, id) => db.prepare('SELECT * FROM fable_agent_uninstall WHERE node_id=?').bind(id).first()

// Used by the existing panel-only delete to prevent it racing a claimed uninstall.
export async function uninstallConflict(db, id, now = Date.now()) {
  await ensureAgentUninstall(db)
  return !!await db.prepare(`SELECT 1 AS locked FROM fable_agent_uninstall WHERE node_id=? AND ${UNINSTALL_ACTIVE}`).bind(id, now).first()
}

export async function prepareNodeDeletion(db, id, guard, guardParams) {
  const queries = []
  for (const name of ['metrics_history', 'metrics_history_old']) {
    const { results } = await db.prepare(`PRAGMA foreign_key_list(${name})`).all()
    if (results.length) queries.push(db.prepare(`DELETE FROM ${name} WHERE server_id=? AND (${guard})`).bind(id, ...guardParams))
  }
  queries.push(db.prepare(`DELETE FROM servers WHERE id=? AND (${guard})`).bind(id, ...guardParams))
  return queries
}
