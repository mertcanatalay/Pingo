import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import type { Server } from 'node:http'
import { createApp } from '../src/app.ts'
import { connect, migrate, type Db } from '../src/db.ts'

// Geliştirme verisine dokunmamak için her koşuda ayrı bir veritabanı açılır ve silinir.
const adminUrl = process.env.DATABASE_URL
if (!adminUrl) throw new Error('DATABASE_URL tanımlı değil (.env)')
const name = `pingo_test_${process.pid}_${Date.now()}`
const testUrl = Object.assign(new URL(adminUrl), { pathname: `/${name}` }).href
const admin = connect(adminUrl)
let db: Db, server: Server, base = ''

const listen = (app: ReturnType<typeof createApp>) => new Promise<Server>((r) => { const s: Server = app.listen(0, '127.0.0.1', () => r(s)) })
before(async () => {
  await admin.query(`CREATE DATABASE ${name}`)
  db = connect(testUrl)
  // İki sunucu aynı anda açılsa da şema bir kez kurulur.
  const results = await Promise.all([migrate(db), migrate(db)])
  assert.deepEqual(results.map((r) => r.length).sort(), [0, 1])
  server = await listen(createApp(db, { authLimit: 1000 }))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
after(async () => {
  server?.closeAllConnections(); server?.close()
  await db?.end()
  await admin.query(`DROP DATABASE IF EXISTS ${name}`)
  await admin.end()
})

async function call(method: string, path: string, body?: unknown, token?: string, root = base) {
  const res = await fetch(root + path, {
    method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {})
  })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}
let n = 0
async function user() {
  const email = `u${++n}@example.com`, password = 'uzun-parola-1'
  const r = await call('POST', '/auth/register', { email, name: 'Ali', password })
  assert.equal(r.status, 201)
  const ws = await call('POST', '/workspaces', { name: 'Koleksiyon' }, r.body.token)
  return { email, password, token: r.body.token as string, ws: `/workspaces/${ws.body.workspace.id}` }
}
const req = (url: string) => ({ name: 'İstek', method: 'GET', url, body: { type: 'json', content: '{"n":12345678901234567890}' } })

test('kayıt, giriş, çıkış', async () => {
  const u = await user()
  assert.equal((await call('POST', '/auth/register', { email: u.email.toUpperCase(), name: 'x', password: 'uzun-parola-1' })).body.error.code, 'email_taken')
  const wrong = await call('POST', '/auth/login', { email: u.email, password: 'yanlis' })
  const unknown = await call('POST', '/auth/login', { email: 'yok@example.com', password: 'yanlis' })
  assert.equal(wrong.status, 401)
  assert.deepEqual(wrong, unknown)
  const { body } = await call('POST', '/auth/login', { email: ` ${u.email.toUpperCase()} `, password: u.password })
  assert.equal((await call('GET', '/me', undefined, body.token)).body.user.email, u.email)
  assert.equal((await call('POST', '/auth/logout', undefined, body.token)).status, 204)
  assert.equal((await call('GET', '/me', undefined, body.token)).status, 401)
  assert.equal((await call('GET', '/me', undefined, u.token)).status, 200)
})
test('parola ve token veritabanında açık durmaz', async () => {
  const u = await user()
  const dump = JSON.stringify([(await db.query('SELECT * FROM users')).rows, (await db.query("SELECT encode(token_hash, 'escape') FROM sessions")).rows])
  assert.ok(!dump.includes(u.password) && !dump.includes(u.token))
})
test('parola değişince diğer oturumlar kapanır; süresi dolan oturum geçmez', async () => {
  const u = await user()
  const other = (await call('POST', '/auth/login', u)).body.token
  assert.equal((await call('POST', '/me/password', { currentPassword: 'yanlis', newPassword: 'yeni-parola-1' }, u.token)).status, 403)
  assert.equal((await call('POST', '/me/password', { currentPassword: u.password, newPassword: 'yeni-parola-1' }, u.token)).status, 204)
  assert.equal((await call('GET', '/me', undefined, other)).status, 401)
  assert.equal((await call('GET', '/me', undefined, u.token)).status, 200)
  await db.query("UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = (SELECT id FROM users WHERE email = $1)", [u.email])
  assert.equal((await call('GET', '/me', undefined, u.token)).status, 401)
})
test('iki cihaz: ekle, çek, güncelle, sil', async () => {
  const { token, ws } = await user()
  const push = (changes: unknown[]) => call('POST', `${ws}/changes`, { changes }, token)
  const pull = (since: number) => call('GET', `${ws}/changes?since=${since}`, undefined, token)
  const a = await push([{ path: 'a.json', baseVersion: 0, data: req('1') }, { path: 'klasör/b.json', baseVersion: 0, data: req('2') }])
  assert.deepEqual(a.body, { revision: 1, applied: [{ path: 'a.json', version: 1 }, { path: 'klasör/b.json', version: 1 }], conflicts: [] })
  const first = await pull(0)
  assert.equal(first.body.items.length, 2)
  assert.deepEqual(first.body.items[0].data, req('1'))
  await push([{ path: 'a.json', baseVersion: 1, data: req('1b') }])
  await push([{ path: 'klasör/b.json', baseVersion: 1, data: null }])
  assert.deepEqual((await pull(1)).body, { revision: 3, items: [{ path: 'a.json', version: 2, data: req('1b') }, { path: 'klasör/b.json', version: 3, data: null }] })
  assert.deepEqual((await pull(3)).body, { revision: 3, items: [] })
  // Silinmiş yola yeni dosya açılabilir.
  assert.equal((await push([{ path: 'klasör/b.json', baseVersion: 0, data: req('yeni') }])).body.applied[0].version, 4)
})
test('çakışma sunucudaki hâli döndürür, diğer değişiklikleri engellemez, tekrar güvenlidir', async () => {
  const { token, ws } = await user()
  const push = (changes: unknown[]) => call('POST', `${ws}/changes`, { changes }, token)
  await push([{ path: 'a.json', baseVersion: 0, data: req('1') }])
  await push([{ path: 'a.json', baseVersion: 1, data: req('birinci cihaz') }])
  const r = await push([{ path: 'a.json', baseVersion: 1, data: req('ikinci cihaz') }, { path: 'c.json', baseVersion: 0, data: req('c') }])
  assert.deepEqual(r.body.conflicts, [{ path: 'a.json', version: 2, data: req('birinci cihaz') }])
  assert.deepEqual(r.body.applied, [{ path: 'c.json', version: 3 }])
  const again = await push([{ path: 'a.json', baseVersion: 1, data: req('birinci cihaz') }])
  assert.deepEqual(again.body, { revision: 3, applied: [{ path: 'a.json', version: 2 }], conflicts: [] })
  assert.equal((await push([{ path: 'a.json', baseVersion: 1, data: null }])).body.conflicts.length, 1)
})
test('eşzamanlı gönderimlerde yalnızca biri kazanır', async () => {
  const { token, ws } = await user()
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) =>
    call('POST', `${ws}/changes`, { changes: [{ path: 'a.json', baseVersion: 0, data: req(`${i}`) }, { path: `${i}.json`, baseVersion: 0, data: req('x') }] }, token)))
  assert.equal(results.filter((r) => r.body.applied.some((a: { path: string }) => a.path === 'a.json')).length, 1)
  assert.deepEqual(results.map((r) => r.body.revision).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
})
test('başkasının verisine erişilemez', async () => {
  const a = await user(), b = await user()
  for (const [m, p, body] of [['GET', `${a.ws}/changes`], ['DELETE', a.ws], ['PATCH', a.ws, { name: 'x' }],
    ['POST', `${a.ws}/changes`, { changes: [{ path: 'a.json', baseVersion: 0, data: req('1') }] }]] as const) {
    assert.equal((await call(m, p, body, b.token)).status, 404, `${m} ${p}`)
    assert.equal((await call(m, p, body)).status, 401)
  }
  assert.equal((await call('GET', '/workspaces', undefined, b.token)).body.workspaces.length, 1)
})
test('geçersiz veri reddedilir, gizli değer kabul edilmez', async () => {
  const { token, ws } = await user()
  const push = (path: string, data: unknown) => call('POST', `${ws}/changes`, { changes: [{ path, baseVersion: 0, data }] }, token)
  for (const p of ['../a.json', '/a.json', 'a/b/c.json', '.gizli.json', 'a\\b.json', 'a.txt', 'a/../b.json', '.pingo/x.json', '']) {
    assert.equal((await push(p, req('1'))).status, 400, p)
  }
  assert.equal((await push('a.json', { x: 1 })).status, 400)
  assert.equal((await call('POST', `${ws}/changes`, { changes: [{ path: 'a.json', baseVersion: 0 }] }, token)).status, 400)
  assert.equal((await push('a.json', req('a\u0000b'))).status, 400)
  const env = (value: string) => ({ environments: [{ id: 'e', name: 'Dev', variables: [{ id: 'v', key: 'token', value, secret: true }] }] })
  assert.match((await push('.pingo/environments.json', env('abc'))).body.error.message, /Gizli/)
  assert.equal((await push('.pingo/environments.json', env(''))).status, 200)
  assert.equal((await call('POST', '/auth/login', '{')).body.error.code, 'invalid_json')
  assert.equal((await call('GET', '/workspaces/abc/changes', undefined, token)).status, 400)
  assert.equal((await call('GET', '/yok')).status, 404)
})
test('hesap silinince bütün verisi silinir', async () => {
  const u = await user()
  await call('POST', `${u.ws}/changes`, { changes: [{ path: 'a.json', baseVersion: 0, data: req('1') }] }, u.token)
  assert.equal((await call('DELETE', '/me', { password: 'yanlis' }, u.token)).status, 403)
  assert.equal((await call('DELETE', '/me', { password: u.password }, u.token)).status, 204)
  const id = u.ws.split('/')[2]
  assert.equal((await db.query('SELECT 1 FROM items WHERE workspace_id = $1', [id])).rowCount, 0)
  assert.equal((await call('GET', '/me', undefined, u.token)).status, 401)
})
test('giriş denemeleri sınırlanır', async () => {
  const limited = await listen(createApp(db, { authLimit: 3 }))
  const root = `http://127.0.0.1:${(limited.address() as AddressInfo).port}`
  const codes = []
  for (let i = 0; i < 4; i++) codes.push((await call('POST', '/auth/login', { email: 'a@example.com', password: 'x' }, undefined, root)).status)
  limited.closeAllConnections(); limited.close()
  assert.deepEqual(codes, [401, 401, 401, 429])
})
