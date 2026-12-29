import http from 'node:http'
import type { AddressInfo } from 'node:net'
import zlib from 'node:zlib'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { sendRequest } from '../src/main/http'
import { emptyRequest, normalizeRequest } from '../src/shared/core'
import { parseCurl, toCurl } from '../src/shared/curl'
import { SseParser } from '../src/shared/sse'
import type { ApiRequest, StreamMessage } from '../src/shared/types'

let base = '', closed = 0
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const server = http.createServer(async (req, res) => {
  if (req.url === '/graphql') {
    let body = ''
    for await (const c of req) body += c
    return void res.end(JSON.stringify({ data: null, errors: [{ message: 'alan yok' }], echo: JSON.parse(body), type: req.headers['content-type'] }))
  }
  res.on('close', () => closed++)
  if (req.url === '/gzip') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'content-encoding': 'gzip' })
    const gz = zlib.createGzip()
    gz.pipe(res)
    gz.write('data: bir\n\n'); gz.flush()
    await wait(200)
    return void gz.end('data: iki\n\n')
  }
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
  res.write('data: 0\n\n')
  if (req.url === '/drop') { await wait(50); return void res.destroy() }
  for (let i = 1; i < 4; i++) { await wait(80); res.write(`data: ${i}\n\n`) }
  if (req.url === '/sse') res.end()
})
beforeAll(() => new Promise<void>((r) => server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; r() })))
afterAll(() => { server.closeAllConnections(); server.close() })

const gql = (p: Partial<ApiRequest['body']>): ApiRequest => ({
  ...emptyRequest(), method: 'POST', url: `${base}/graphql`, body: { type: 'graphql', content: 'query A { a }', fields: [], ...p }
})
const run = async (path: string, controller = new AbortController(), timeout = 150) => {
  const messages: StreamMessage[] = [], times: number[] = []
  const result = await sendRequest({ ...emptyRequest(), url: base + path }, {}, controller.signal, timeout, undefined, (m) => { messages.push(m); times.push(Date.now()) })
  return { result, messages, times, data: messages.flatMap((m) => (m.type === 'events' ? m.events.map((e) => e.data) : [])) }
}

test('SSE ayrıştırıcı: her bölünme noktasında aynı sonuç', () => {
  const src = '\uFEFF: yorum\r\nevent: ekle\r\ndata: a\r\ndata:  b\r\nid: 7\r\n\r\ndata\n\nevent: bos\n\ndata: ç\rdata: d\r\rretry: 5\n\ndata: yarım'
  const expected = [{ event: 'ekle', data: 'a\n b', id: '7' }, { event: 'message', data: '', id: '7' }, { event: 'message', data: 'ç\nd', id: '7' }]
  for (let i = 0; i <= src.length; i++) {
    const p = new SseParser()
    expect([...p.push(src.slice(0, i)), ...p.push(src.slice(i))]).toEqual(expected)
  }
  const p = new SseParser()
  expect([...src].flatMap((c) => p.push(c))).toEqual(expected)
})
test('olaylar bitmeden gelir, akış istek zaman aşımına takılmaz', async () => {
  const { result, messages, times, data } = await run('/sse')
  expect(messages[0]).toMatchObject({ type: 'open', status: 200 })
  expect(data).toEqual(['0', '1', '2', '3'])
  expect(times.at(-1)! - times[1]).toBeGreaterThan(100)
  expect(result).toMatchObject({ ok: true, warnings: [] })
})
test('sıkıştırılmış akış da canlı okunur', async () => {
  const { data, times } = await run('/gzip')
  expect(data).toEqual(['bir', 'iki'])
  expect(times[2] - times[1]).toBeGreaterThan(100)
})
test('durdurma ve kopma', async () => {
  const c = new AbortController()
  setTimeout(() => c.abort(), 120)
  const before = closed
  const stopped = await run('/sonsuz', c)
  expect(stopped.data).toContain('0')
  expect(stopped.result).toMatchObject({ ok: true, warnings: ['Akış durduruldu.'] })
  await wait(50)
  expect(closed).toBeGreaterThan(before)
  const dropped = await run('/drop')
  expect(dropped.data).toEqual(['0'])
  expect(dropped.result).toMatchObject({ warnings: [expect.stringContaining('Akış koptu')] })
})
test('GraphQL: değişkenler, operasyon adı ve 200 içindeki hata', async () => {
  const r = await sendRequest(gql({ content: 'query A($id: ID) { a(id: $id) { b }}', variables: '{"id":{{id}}}', operationName: 'A' }), { id: '5' }, new AbortController().signal)
  if (!r.ok) throw new Error(r.error)
  expect(JSON.parse(r.body)).toMatchObject({ type: 'application/json', echo: { query: 'query A($id: ID) { a(id: $id) { b }}', variables: { id: 5 }, operationName: 'A' } })
  expect(r.warnings).toEqual(['GraphQL hatası: alan yok'])
  expect(await sendRequest(gql({ variables: '{' }), {}, new AbortController().signal)).toMatchObject({ ok: false, error: expect.stringContaining('geçerli JSON') })
  expect(await sendRequest(gql({ variables: '[1]' }), {}, new AbortController().signal)).toMatchObject({ ok: false, error: expect.stringContaining('nesnesi') })
})
test('GraphQL: kaydetme ve cURL gidiş dönüşü', () => {
  const req = gql({ content: `{ a(x: "it's") { b } }`, variables: '{\n  "k": 1\n}', operationName: 'A' })
  expect(normalizeRequest(JSON.parse(JSON.stringify(req)))).toEqual(req)
  expect(parseCurl(toCurl(req)).request.body).toEqual(req.body)
  expect(parseCurl(`curl a.com -d '{"query":"ayakkabı"}'`).request.body.type).toBe('json')
  expect(parseCurl(`curl a.com -d '{"query":"{a}","size":1}'`).request.body.type).toBe('json')
})
