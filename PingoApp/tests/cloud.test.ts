import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { Cloud, serverUrl } from '../src/main/cloud'
import { Storage } from '../src/main/storage'
import { emptyRequest } from '../src/shared/core'

test('sunucu adresi: parola yalnızca https veya localhost üzerinden gider', () => {
  expect(serverUrl('localhost:4000/')).toBe('http://localhost:4000')
  expect(serverUrl('api.example.com')).toBe('https://api.example.com')
  expect(() => serverUrl('http://api.example.com')).toThrow('https')
  expect(() => serverUrl('http://localhost.evil.com')).toThrow('https')
})

// npm run test:cloud ile, gerçek PingoApi ve PostgreSQL'e karşı çalışır.
describe.skipIf(!process.env.DATABASE_URL)('eşitleme', () => {
  let api: { url: string; db: any; stop(): Promise<void> }, dir = '', n = 0
  beforeAll(async () => {
    const helper = './api-server.mjs'
    api = await (await import(/* @vite-ignore */ helper)).startApi()
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pingo-cloud-'))
  })
  afterAll(async () => { await api?.stop(); await fs.rm(dir, { recursive: true }) })

  const cipher = { encrypt: (x: string) => Buffer.from(x).toString('base64'), decrypt: (x: string) => Buffer.from(x, 'base64').toString() }
  async function device() {
    const home = path.join(dir, `d${++n}`), root = path.join(home, 'ws')
    const storage = new Storage(path.join(home, 'data'), cipher, (f) => fs.rm(f))
    await storage.setWorkspace(root)
    const cloud = new Cloud(path.join(home, 'data'), cipher, storage)
    return { storage, cloud, root, home, save: (name: string, url: string, p: string | null = null) => storage.saveRequest(p, '', { ...emptyRequest(), name, url }),
      urls: async () => Object.fromEntries((await storage.loadWorkspace()).requests.map((r) => [r.path, r.request.url])) }
  }
  async function pair() {
    const email = `c${++n}@example.com`, a = await device(), b = await device()
    await a.cloud.signIn(api.url, email, 'uzun-parola-1', 'Ali')
    await a.cloud.linkWorkspace(null, 'Ortak')
    await b.cloud.signIn(api.url, email, 'uzun-parola-1', null)
    const [w] = await b.cloud.workspaces()
    await b.cloud.linkWorkspace(w.id, w.name)
    return { a, b, email }
  }

  test('ekleme, güncelleme, silme iki yönde taşınır', async () => {
    const { a, b } = await pair()
    await a.save('Bir', '1'); await a.save('İki', '2')
    expect(await a.cloud.sync(false)).toEqual({ pulled: 0, pushed: 2, conflicts: [] })
    await b.save('Üç', '3')
    expect(await b.cloud.sync(false)).toEqual({ pulled: 2, pushed: 1, conflicts: [] })
    await b.save('Bir', '1b', 'bir.json')
    await b.storage.deleteRequest('iki.json')
    expect(await b.cloud.sync(false)).toMatchObject({ pulled: 0, pushed: 2 })
    expect(await a.cloud.sync(false)).toMatchObject({ pulled: 3, pushed: 0 })
    expect(await a.urls()).toEqual({ 'bir.json': '1b', 'uc.json': '3' })
    for (const d of [a, b]) expect(await d.cloud.sync(false)).toEqual({ pulled: 0, pushed: 0, conflicts: [] })
  })
  test('çakışma: hiçbir taraf sessizce ezilmez, iki karar da uygulanır', async () => {
    const { a, b } = await pair()
    await a.save('X', '0'); await a.save('Y', '0'); await a.cloud.sync(false); await b.cloud.sync(false)
    await a.save('X', 'a', 'x.json'); await a.save('Y', 'a', 'y.json'); await a.cloud.sync(false)
    await b.save('X', 'b', 'x.json'); await b.storage.deleteRequest('y.json')
    for (let i = 0; i < 2; i++) {
      const r = await b.cloud.sync(false)
      expect(r.conflicts.map((c) => c.path).sort()).toEqual(['x.json', 'y.json'])
      expect(r.conflicts.find((c) => c.path === 'y.json')).toMatchObject({ local: null, remote: { url: 'a' } })
    }
    expect(await b.urls()).toEqual({ 'x.json': 'b' })
    await b.cloud.resolveConflict('x.json', 'local')
    await b.cloud.resolveConflict('y.json', 'remote')
    expect(await b.cloud.sync(false)).toEqual({ pulled: 0, pushed: 1, conflicts: [] })
    await a.cloud.sync(false)
    expect(await a.urls()).toEqual({ 'x.json': 'b', 'y.json': 'a' })
    expect(await b.urls()).toEqual(await a.urls())
  })
  test('karar verilirken değişen dosya ezilmez', async () => {
    const { a, b } = await pair()
    await a.save('X', 'a'); await a.cloud.sync(false)
    await b.save('X', 'b'); expect((await b.cloud.sync(false)).conflicts).toHaveLength(1)
    await b.save('X', 'b2', 'x.json')
    await expect(b.cloud.resolveConflict('x.json', 'remote')).rejects.toThrow('değişmiş')
    expect(await b.urls()).toEqual({ 'x.json': 'b2' })
  })
  test('ortamlar eşitlenir, gizli değer hiçbir yere sızmaz', async () => {
    const { a, b, email } = await pair()
    await a.storage.saveEnvs({ activeId: 'e', environments: [{ id: 'e', name: 'Dev', variables: [
      { id: 'v', key: 'token', value: 'cok-gizli', secret: true }, { id: 'u', key: 'base', value: 'http://x', secret: false }] }] })
    await a.cloud.sync(false); await b.cloud.sync(false)
    expect((await b.storage.loadEnvs()).environments[0].variables).toMatchObject([{ key: 'token', value: '', hasSecret: false }, { key: 'base', value: 'http://x' }])
    expect(JSON.stringify((await api.db.query('SELECT data FROM items')).rows)).not.toContain('cok-gizli')
    expect((await a.cloud.account()).user).toEqual({ email, name: 'Ali' })
    const stored = await fs.readFile(path.join(a.home, 'data/cloud.json'), 'utf8')
    expect(stored).not.toContain('uzun-parola-1')
  })
  test('kaybolan klasör, bozuk dosya ve toplu silme sunucuyu boşaltmaz', async () => {
    const { a, b } = await pair()
    for (const x of ['A', 'B', 'C', 'D']) await a.save(x, x)
    await a.cloud.sync(false)
    await fs.writeFile(path.join(a.root, 'a.json'), '{bozuk')
    expect(await a.cloud.sync(false)).toMatchObject({ pushed: 0, conflicts: [] })
    await fs.rename(a.root, a.root + '-x')
    await expect(a.cloud.sync(false)).rejects.toThrow('bulunamadı')
    await fs.mkdir(a.root)
    expect(await a.cloud.sync(false)).toMatchObject({ confirmDeletes: 4, pushed: 0 })
    expect(await b.cloud.sync(false)).toMatchObject({ pulled: 4 })
    expect(await a.cloud.sync(true)).toMatchObject({ pushed: 4 })
  })
  test('500 istek parçalar hâlinde gider', async () => {
    const { a, b } = await pair()
    await fs.mkdir(a.root, { recursive: true })
    await Promise.all(Array.from({ length: 500 }, (_, i) => fs.writeFile(path.join(a.root, `r${i}.json`), JSON.stringify({ ...emptyRequest(), name: `r${i}`, url: 'x' }))))
    expect(await a.cloud.sync(false)).toMatchObject({ pushed: 500 })
    expect(await b.cloud.sync(false)).toMatchObject({ pulled: 500 })
    expect(await a.cloud.sync(false)).toMatchObject({ pulled: 0, pushed: 0 })
  })
  test('oturum bitince ve başka hesapla girince eski bağ kullanılmaz', async () => {
    const { a } = await pair()
    await api.db.query('DELETE FROM sessions')
    await expect(a.cloud.sync(false)).rejects.toThrow('sona ermiş')
    expect((await a.cloud.account()).user).toBeNull()
    expect((await a.cloud.signIn(api.url, `z${++n}@example.com`, 'uzun-parola-1', 'Veli')).link).toBeNull()
    await expect(a.cloud.sync(false)).rejects.toThrow('bağlı değil')
    expect((await a.cloud.signOut()).user).toBeNull()
  })
  test('yanlış parola ve kapalı sunucu anlaşılır hata verir', async () => {
    const d = await device()
    await expect(d.cloud.signIn(api.url, 'yok@example.com', 'x', null)).rejects.toThrow('parola hatalı')
    await expect(d.cloud.signIn('http://127.0.0.1:1', 'a@b.co', 'x', null)).rejects.toThrow('ulaşılamadı')
  })
})
