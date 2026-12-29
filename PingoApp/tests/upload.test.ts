import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { sendRequest } from '../src/main/http'
import { emptyRequest } from '../src/shared/core'
import { parseCurl, toCurl } from '../src/shared/curl'
import type { ApiRequest, KeyValue } from '../src/shared/types'

let dir = '', file = '', url = ''
const bytes = Buffer.from(Array.from({ length: 300_000 }, (_, i) => i % 256))
const seen: { type?: string; fields: [string, unknown][] }[] = []
const server = http.createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', (c) => chunks.push(c)).on('end', async () => {
    const form = await new Response(Buffer.concat(chunks), { headers: { 'content-type': req.headers['content-type']! } }).formData()
    const fields: [string, unknown][] = []
    for (const [k, v] of form) fields.push([k, typeof v === 'string' ? v : { name: v.name, type: v.type, same: Buffer.from(await v.arrayBuffer()).equals(bytes) }])
    seen.push({ fields })
    res.end('ok')
  })
})
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pingo-up-'))
  file = path.join(dir, 'görsel "1".png')
  await fs.writeFile(file, bytes)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
})
afterAll(async () => { server.closeAllConnections(); server.close(); await fs.rm(dir, { recursive: true }) })

const make = (fields: KeyValue[]): ApiRequest => ({
  ...emptyRequest(), method: 'POST', url, body: { type: 'multipart', content: '', fields },
  headers: [{ key: 'Content-Type', value: 'multipart/form-data', enabled: true }]
})
const send = (r: ApiRequest, ok = true) => sendRequest(r, { ad: 'Ali' }, new AbortController().signal, undefined, () => ok)
const fileRow = (value: string): KeyValue => ({ key: 'dosya', value, enabled: true, file: true })

test('metin ve dosya sunucuya bozulmadan ulaşır; gerçek curl ile aynı', async () => {
  const req = make([{ key: 'not', value: '@{{ad}};type=x', enabled: true }, fileRow(file), { key: 'kapali', value: '1', enabled: false }])
  expect(await send(req)).toMatchObject({ ok: true, body: 'ok' })
  const command = toCurl(req, (s) => s.replace('{{ad}}', 'Ali'))
  await promisify(execFile)('sh', ['-c', command.replace(/^curl/, 'curl -s')])
  const [ours, theirs] = seen.splice(0)
  expect(ours.fields).toEqual([['not', '@Ali;type=x'], ['dosya', { name: 'görsel "1".png', type: 'image/png', same: true }]])
  // Tür tahmini curl'e ait olabilir; ad ve içerik aynı olmalı.
  expect(theirs.fields).toMatchObject([['not', '@Ali;type=x'], ['dosya', { name: 'görsel "1".png', same: true }]])
  expect(parseCurl(command).request.body.fields).toEqual([{ key: 'not', value: '@Ali;type=x', enabled: true }, fileRow(file)])
})
test('onaylanmamış, seçilmemiş ve silinmiş dosya gönderilmez', async () => {
  expect(await send(make([fileRow(file)]), false)).toMatchObject({ ok: false, error: expect.stringContaining('onaylanmadı') })
  expect(await send(make([fileRow('')]))).toMatchObject({ ok: false, error: expect.stringContaining('seçilmedi') })
  expect(await send(make([fileRow(path.join(dir, 'yok.png'))]))).toMatchObject({ ok: false, error: 'Dosya okunamadı: yok.png' })
  expect(seen).toEqual([])
})
test('curl -F', () => {
  const { request, warnings } = parseCurl(`curl a.com -H 'Content-Type: multipart/form-data' -F ad=Ali -F 'resim=@/x/a b.png;type=image/png'`)
  expect(request).toMatchObject({ method: 'POST', headers: [], body: { type: 'multipart', fields: [{ key: 'ad', value: 'Ali' }, { key: 'resim', value: '/x/a b.png', file: true }] } })
  expect(warnings).toHaveLength(1)
})
