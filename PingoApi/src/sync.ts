import type pg from 'pg'
import { transaction, type Db } from './db.ts'
import { ApiError } from './errors.ts'
import type { Change } from './schemas.ts'

export interface Item { path: string; version: number; data: unknown }

async function findWorkspace(client: Db | pg.PoolClient, id: string, userId: string, lock = '') {
  // Başkasının çalışma alanı da "bulunamadı" görünür; varlığı belli edilmez.
  const row = (await client.query(`SELECT id, name, revision FROM workspaces WHERE id = $1 AND owner_id = $2 ${lock}`, [id, userId])).rows[0]
  if (!row) throw new ApiError(404, 'not_found', 'Çalışma alanı bulunamadı.')
  return row as { id: string; name: string; revision: number }
}

export async function pull(db: Db, workspaceId: string, userId: string, since: number) {
  return transaction(db, async (client) => {
    // Kilit, revizyon ile listenin aynı ana ait olmasını sağlar.
    const { revision } = await findWorkspace(client, workspaceId, userId, 'FOR SHARE')
    const { rows } = await client.query<Item>(
      'SELECT path, version, data FROM items WHERE workspace_id = $1 AND version > $2 ORDER BY path', [workspaceId, since])
    return { revision, items: rows }
  })
}

/**
 * Çakışmayan değişiklikleri kaydeder, çakışanların sunucudaki hâlini döndürür.
 * Aynı içerik yeniden gönderilirse çakışma sayılmaz; istemci yarım kalan isteği güvenle tekrarlayabilir.
 */
export async function push(db: Db, workspaceId: string, userId: string, changes: Change[]) {
  return transaction(db, async (client) => {
    const workspace = await findWorkspace(client, workspaceId, userId, 'FOR UPDATE')
    const { rows } = await client.query<Item & { exists: boolean; same: boolean; base: number }>(`
      SELECT c.path, c."baseVersion" AS base, i.path IS NOT NULL AS exists, i.version, i.data,
             i.path IS NOT NULL AND i.data IS NOT DISTINCT FROM c.data AS same
      FROM jsonb_to_recordset($2::jsonb) AS c(path text, "baseVersion" bigint, data jsonb)
      LEFT JOIN items i ON i.workspace_id = $1 AND i.path = c.path`, [workspaceId, JSON.stringify(changes)])

    const applied: { path: string; version: number }[] = []
    const conflicts: Item[] = []
    const writes = new Set<string>()
    const revision = workspace.revision + 1
    for (const r of rows) {
      const recreated = r.data === null && r.base === 0
      if (r.same) applied.push({ path: r.path, version: r.version })
      else if (!r.exists || r.version === r.base || recreated) {
        applied.push({ path: r.path, version: revision })
        writes.add(r.path)
      } else conflicts.push({ path: r.path, version: r.version, data: r.data })
    }
    if (writes.size) {
      await client.query(`
        INSERT INTO items (workspace_id, path, data, version)
        SELECT $1, c.path, c.data, $3 FROM jsonb_to_recordset($2::jsonb) AS c(path text, data jsonb)
        ON CONFLICT (workspace_id, path) DO UPDATE SET data = excluded.data, version = excluded.version, updated_at = now()`,
      [workspaceId, JSON.stringify(changes.filter((c) => writes.has(c.path))), revision])
      await client.query('UPDATE workspaces SET revision = $2 WHERE id = $1', [workspaceId, revision])
    }
    return { revision: writes.size ? revision : workspace.revision, applied, conflicts }
  })
}
