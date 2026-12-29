import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { Server } from 'socket.io'
import { WebSocketServer } from 'ws'
import { sendRequest } from '../src/main/http'
import { isLoopback } from '../src/main/net'
import { Realtime } from '../src/main/realtime'
import { emptyRequest, noAuth } from '../src/shared/core'
import type { RealtimeConfig, RealtimeEvent } from '../src/shared/types'

const RS = '\x1e'
let port = 0, server: https.Server
beforeAll(async () => {
  // Kendinden imzalı sertifika: localhost istisnası da böylece sınanır.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pingo-tls-'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=baska', '-keyout', `${dir}/k`, '-out', `${dir}/c`], { stdio: 'ignore' })
  server = https.createServer({ key: fs.readFileSync(`${dir}/k`), cert: fs.readFileSync(`${dir}/c`) }, (req, res) => {
    if (req.url?.startsWith('/hub/negotiate')) {
      return void res.end(JSON.stringify({ negotiateVersion: 1, connectionId: 'a', connectionToken: 'b', availableTransports: [{ transport: 'WebSockets', transferFormats: ['Text'] }] }))
    }
    res.end('tls')
  })
  fs.rmSync(dir, { recursive: true })
  const io = new Server(server, { path: '/ozel', destroyUpgrade: false })
  io.of('/admin').use((s, next) => next(s.handshake.auth.token === 'abc' ? undefined : Object.assign(new Error('yetkisiz'), { data: { kod: 401 } })))
    .on('connection', (s) => {
      s.emit('hosgeldin', { baslik: s.handshake.headers['x-ad'] }, Buffer.from('abc'))
      s.on('topla', (a, b, cb) => cb(a + b))
      s.on('liste', (...args) => s.emit('geri', args.length))
      s.on('at', () => s.disconnect())
    })
  const plain = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req, socket, head) => { if (!req.url!.startsWith('/ozel')) plain.handleUpgrade(req, socket, head, (ws) => plain.emit('connection', ws, req)) })
  plain.on('connection', (ws, req) => {
    const hub = req.url!.startsWith('/hub')
    if (!hub) ws.send(`auth:${req.headers.authorization}`)
    ws.on('message', (m) => {
      if (!hub) return ws.send(`echo:${m}`)
      for (const part of m.toString().split(RS).filter(Boolean)) {
        const msg = JSON.parse(part)
        const reply = (o: object) => ws.send(JSON.stringify(o) + RS)
        if (msg.protocol) reply({})
        if (msg.type === 1) {
          reply({ type: 1, target: 'ReceiveMessage', arguments: msg.arguments })
          reply({ type: 1, target: 'Gizemli', arguments: [] })
          reply({ type: 3, invocationId: msg.invocationId, result: 7 })
        }
      }
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  port = (server.address() as AddressInfo).port
})
afterAll(() => { server.closeAllConnections(); server.close() })

function client() {
  const events: RealtimeEvent[] = []
  const rt = new Realtime((e) => events.push(e))
  const wait = (p: Partial<RealtimeEvent>) => vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining(p)), 5000)
  return { rt, events, wait }
}
const config = (p: Partial<RealtimeConfig>): RealtimeConfig => ({ kind: 'websocket', url: '', headers: [], auth: noAuth(), events: '', handshake: '', path: '', ...p })

test('loopback denetimi', () => {
  expect(['localhost', '127.0.0.1', '[::1]'].map(isLoopback)).toEqual([true, true, true])
  expect(['localhost.evil.com', '127.0.0.1.nip.io', '10.0.0.1'].map(isLoopback)).toEqual([false, false, false])
})
test('kendinden imzalı sertifika localhost için HTTP isteğinde kabul edilir', async () => {
  expect(await sendRequest({ ...emptyRequest(), url: `https://localhost:${port}` }, {}, new AbortController().signal)).toMatchObject({ ok: true, body: 'tls' })
})
test('WebSocket: bağlan, auth, gönder, kapat', async () => {
  const { rt, events, wait } = client()
  await rt.connect(config({ url: '{{host}}/ws', auth: { ...noAuth(), type: 'bearer', token: '{{t}}' } }), { host: `wss://localhost:${port}`, t: 'abc' })
  await wait({ kind: 'in', text: 'auth:Bearer abc' })
  await rt.send('selam', '')
  await wait({ kind: 'in', text: 'echo:selam' })
  await rt.disconnect()
  expect(events.at(-1)).toMatchObject({ status: 'closed' })
  await expect(rt.send('x', '')).rejects.toThrow('açık değil')
})
// Kütüphane, dinlenmeyen olay adını küçük harfle bildirir; eşleşme zaten harfe duyarsız.
test('SignalR: olay, dönüş değeri, dinlenmeyen olay uyarısı', async () => {
  const { rt, wait } = client()
  await rt.connect(config({ kind: 'signalr', url: `https://localhost:${port}/hub`, events: 'ReceiveMessage' }), {})
  await wait({ status: 'connected' })
  await rt.send('["Ali","Selam"]', 'SendMessage')
  await wait({ kind: 'in', label: 'ReceiveMessage', text: '["Ali","Selam"]' })
  await wait({ kind: 'in', label: 'SendMessage sonucu', text: '7' })
  await wait({ kind: 'info', text: expect.stringContaining('gizemli') as never })
  await rt.disconnect()
})
test('bağlantı hatası ve eksik değişken', async () => {
  const { rt, wait } = client()
  await rt.connect(config({ url: 'ws://127.0.0.1:1' }), {})
  await wait({ kind: 'error' })
  await wait({ status: 'closed' })
  await expect(rt.connect(config({ url: '{{yok}}' }), {})).rejects.toThrow('yok')
})
test('Socket.IO: namespace, auth, header, olay, ack, sunucunun kapatması', async () => {
  const { rt, wait } = client()
  const c = config({
    kind: 'socketio', url: `https://localhost:${port}/admin`, path: '/ozel', handshake: '{"token":"{{t}}"}',
    headers: [{ key: 'X-Ad', value: 'Ali', enabled: true }]
  })
  await rt.connect(c, { t: 'abc' })
  await wait({ status: 'connected' })
  await wait({ kind: 'in', label: 'hosgeldin', text: '[{"baslik":"Ali"},"[ikili veri, 3 bayt]"]' })
  await rt.send('[2,3]', 'topla', true)
  await wait({ kind: 'in', label: 'topla onayı', text: '5' })
  await rt.send('{"tek":1}', 'liste')
  await wait({ kind: 'in', label: 'geri', text: '1' })
  await expect(rt.send('{', 'x')).rejects.toThrow('JSON')
  await rt.send('', 'at')
  await wait({ status: 'closed', text: expect.stringContaining('io server disconnect') as never })
  await expect(rt.send('', 'x')).rejects.toThrow('açık değil')
})
test('Socket.IO: reddedilen auth ve ulaşılamayan sunucu', async () => {
  const a = client()
  await a.rt.connect(config({ kind: 'socketio', url: `https://localhost:${port}/admin`, path: '/ozel' }), {})
  await a.wait({ kind: 'error', text: 'yetkisiz {"kod":401}' })
  await a.wait({ status: 'closed' })
  const b = client()
  await b.rt.connect(config({ kind: 'socketio', url: 'http://127.0.0.1:1' }), {})
  await b.wait({ kind: 'error', text: expect.stringContaining('reddedildi') as never })
  const c = client()
  await c.rt.connect(config({ kind: 'socketio', url: `https://localhost:${port}`, path: '/yanlis' }), {})
  await c.wait({ kind: 'error' })
  await c.wait({ status: 'closed' })
  await expect(b.rt.connect(config({ kind: 'socketio', url: 'localhost', handshake: '[]' }), {})).rejects.toThrow('nesnesi')
})
// Gerçek bir ASP.NET Core hub'ına karşı: HUB_URL=http://localhost:5000/chat npm test
test.skipIf(!process.env.HUB_URL)('gerçek SignalR hub', async () => {
  const { rt, wait } = client()
  await rt.connect(config({ kind: 'signalr', url: process.env.HUB_URL!, events: 'ReceiveMessage' }), {})
  await wait({ status: 'connected' })
  await rt.send('["Ali","Selam"]', 'SendMessage')
  await wait({ kind: 'in', label: 'ReceiveMessage', text: '["Ali","Selam"]' })
  await wait({ kind: 'in', label: 'SendMessage sonucu', text: '5' })
  await rt.disconnect()
})
