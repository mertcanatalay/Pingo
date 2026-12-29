import fs from 'node:fs/promises'
import path from 'node:path'
import pg from 'pg'

// Sürüm numaraları (bigint) 2^53'ü aşmayacağı için sayı olarak okunur.
pg.types.setTypeParser(pg.types.builtins.INT8, Number)

export type Db = pg.Pool

export function connect(connectionString: string): Db {
  const pool = new pg.Pool({ connectionString, max: 10, connectionTimeoutMillis: 5000 })
  // Boştaki bağlantı koparsa süreç çökmesin; havuz yenisini açar.
  pool.on('error', (e) => console.error('Veritabanı bağlantısı koptu:', e.message))
  return pool
}

export async function transaction<T>(db: Db, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect()
  let broken: Error | undefined
  try {
    await client.query('BEGIN')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (e) {
    await client.query('ROLLBACK').catch((r: Error) => { broken = r })
    throw e
  } finally { client.release(broken) }
}

/** migrations/ içindeki uygulanmamış .sql dosyalarını sırayla çalıştırır. */
export async function migrate(db: Db): Promise<string[]> {
  const dir = path.join(import.meta.dirname, '../migrations')
  const files = (await fs.readdir(dir)).filter((f) => f.endsWith('.sql')).sort()
  return transaction(db, async (client) => {
    // Aynı anda açılan iki sunucu birbirini beklesin.
    await client.query('SELECT pg_advisory_xact_lock(727401)')
    await client.query('CREATE TABLE IF NOT EXISTS migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())')
    const done = new Set((await client.query('SELECT name FROM migrations')).rows.map((r) => r.name))
    const applied = files.filter((f) => !done.has(f))
    for (const f of applied) {
      await client.query(await fs.readFile(path.join(dir, f), 'utf8'))
      await client.query('INSERT INTO migrations (name) VALUES ($1)', [f])
    }
    return applied
  })
}
