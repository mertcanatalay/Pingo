import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Storage } from '../src/main/storage'
import { emptyRequest } from '../src/shared/core'

let dir: string, ws: string, s: Storage
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pingo-'))
  ws = path.join(dir, 'ws')
  s = new Storage(path.join(dir, 'data'), {
    encrypt: (x) => Buffer.from(x).toString('base64'), decrypt: (x) => Buffer.from(x, 'base64').toString()
  }, (f) => fs.rm(f))
  await s.setWorkspace(ws)
})
afterEach(() => fs.rm(dir, { recursive: true }))
const req = (name: string) => ({ ...emptyRequest(), name, url: 'http://x' })

test('kaydet, çakışan ad, yeniden adlandır, sil', async () => {
  const a = await s.saveRequest(null, 'Kullanıcılar', req('Giriş Yap'))
  expect(a.path).toBe(path.join('kullanicilar', 'giris-yap.json'))
  expect((await s.saveRequest(null, 'kullanicilar', req('Giriş Yap'))).path).toContain('giris-yap-2.json')
  const again = await s.saveRequest(a.path, a.folder, { ...a.request, url: 'http://y' })
  expect(again.path).toBe(a.path)
  const moved = await s.saveRequest(a.path, '', req('Oturum'))
  expect(moved.path).toBe('oturum.json')
  expect((await s.loadWorkspace()).requests.map((r) => r.path).sort()).toEqual([path.join('kullanicilar', 'giris-yap-2.json'), 'oturum.json'])
  await s.deleteRequest('oturum.json')
  expect((await s.loadWorkspace()).requests).toHaveLength(1)
})
test('klasör dışına çıkılamaz', async () => {
  await expect(s.deleteRequest('../data/settings.json')).rejects.toThrow('Geçersiz')
  await expect(s.saveRequest('../x.json', '', req('a'))).rejects.toThrow('Geçersiz')
  expect((await s.saveRequest(null, '../..', req('a'))).path).toBe(path.join('istek', 'a.json'))
})
test('bozuk ve ilgisiz dosyalar uygulamayı bozmaz', async () => {
  await fs.mkdir(ws, { recursive: true })
  await fs.writeFile(path.join(ws, 'bozuk.json'), '{')
  await fs.writeFile(path.join(ws, 'package.json'), '{"name":"x"}')
  const w = await s.loadWorkspace()
  expect(w.requests).toEqual([])
  expect(w.errors).toHaveLength(1)
})
test('gizli değer koleksiyona ve arayüze sızmaz, korunur', async () => {
  const v = { id: 'v', key: 'token', value: 'cok-gizli', secret: true }
  const state = await s.saveEnvs({ activeId: 'e', environments: [{ id: 'e', name: 'Dev', variables: [v, { id: 'b', key: 'base', value: 'http://x', secret: false }] }] })
  expect(JSON.stringify(state)).not.toContain('cok-gizli')
  expect(await fs.readFile(path.join(ws, '.pingo/environments.json'), 'utf8')).not.toContain('cok-gizli')
  await s.saveEnvs(state)
  expect(await s.activeVariables()).toEqual({ token: 'cok-gizli', base: 'http://x' })
})
test('eşzamanlı geçmiş kayıtları kaybolmaz', async () => {
  await Promise.all(Array.from({ length: 20 }, (_, i) => s.addHistory({ id: `${i}`, time: i, request: req('a'), status: 200, ms: 1 })))
  expect(await s.loadHistory()).toHaveLength(20)
})
