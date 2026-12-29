import http from 'node:http'
import type { AddressInfo } from 'node:net'
import zlib from 'node:zlib'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { sendRequest } from '../src/main/http'
import { emptyRequest } from '../src/shared/core'
import type { ApiRequest } from '../src/shared/types'

let base = ''
const server = http.createServer((req, res) => {
  if (req.url === '/slow') return
  if (req.url === '/redirect') return void res.writeHead(302, { location: '/gzip' }).end()
  if (req.url === '/gzip') return void res.writeHead(200, { 'content-encoding': 'gzip' }).end(zlib.gzipSync('{"zip":true}'))
  let body = ''
  req.on('data', (c) => (body += c)).on('end', () => {
    res.writeHead(req.url === '/404' ? 404 : 200, { 'set-cookie': ['a=1', 'b=2'] })
    res.end(JSON.stringify({ method: req.method, url: req.url, headers: req.headers, body }))
  })
})
beforeAll(() => new Promise<void>((r) => server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; r() })))
afterAll(() => { server.closeAllConnections(); server.close() })

const run = (p: Partial<ApiRequest>, signal = new AbortController().signal, timeout?: number) =>
  sendRequest({ ...emptyRequest(), ...p }, { base, token: 'gizli' }, signal, timeout)

test('POST: değişken, header ve gövde sunucuya ulaşır', async () => {
  const r = await run({
    method: 'POST', url: '{{base}}/a?q=ş b', body: { type: 'json', content: '{"t":"{{token}}"}', fields: [] },
    headers: [{ key: 'Authorization', value: 'Bearer {{token}}', enabled: true }, { key: 'X-Off', value: '1', enabled: false },
      { key: 'user-agent', value: 'Ozel', enabled: true }, { key: 'Cookie', value: 'k=v', enabled: true }]
  })
  if (!r.ok) throw new Error(r.error)
  const echo = JSON.parse(r.body)
  expect(echo).toMatchObject({ method: 'POST', url: '/a?q=%C5%9F%20b', body: '{"t":"gizli"}' })
  expect(echo.headers).toMatchObject({ authorization: 'Bearer gizli', 'user-agent': 'Ozel', cookie: 'k=v', 'content-type': 'application/json' })
  expect(echo.headers['x-off']).toBeUndefined()
  expect(r.headers.filter(([k]) => k === 'set-cookie')).toHaveLength(2)
  expect(r.size).toBe(Buffer.byteLength(r.body))
})
test('404 hata değil yanıttır', async () => expect(await run({ url: '{{base}}/404' })).toMatchObject({ ok: true, status: 404 }))
test('yönlendirme ve gzip', async () => expect(await run({ url: '{{base}}/redirect' })).toMatchObject({ ok: true, status: 200, body: '{"zip":true}' }))
test('HEAD', async () => expect(await run({ method: 'HEAD', url: '{{base}}/gzip' })).toMatchObject({ ok: true, body: '' }))
test('tanımsız değişken gönderilmez', async () => expect(await run({ url: '{{yok}}/a' })).toMatchObject({ ok: false, error: expect.stringContaining('yok') }))
test('zaman aşımı', async () => expect(await run({ url: '{{base}}/slow' }, undefined, 100)).toMatchObject({ ok: false, error: expect.stringContaining('Zaman aşımı') }))
test('iptal', async () => {
  const c = new AbortController()
  setTimeout(() => c.abort(), 50)
  expect(await run({ url: '{{base}}/slow' }, c.signal)).toMatchObject({ ok: false, error: 'İstek iptal edildi.' })
})
test('bağlantı reddi ve http dışı şema', async () => {
  expect(await run({ url: 'http://127.0.0.1:1' })).toMatchObject({ ok: false, error: expect.stringContaining('reddedildi') })
  expect(await run({ url: 'file:///etc/passwd' })).toMatchObject({ ok: false })
})
