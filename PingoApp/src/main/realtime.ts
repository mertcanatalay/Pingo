import { HttpClient, HttpError, HttpResponse, HttpTransportType, HubConnectionBuilder, LogLevel, type HttpRequest, type HubConnection, type IHttpConnectionOptions } from '@microsoft/signalr'
import { io, type Socket } from 'socket.io-client'
import { request as undiciRequest } from 'undici'
import WebSocket, { type ClientOptions } from 'ws'
import { authHeader, resolveVariables, withScheme } from '../shared/core'
import type { RealtimeConfig, RealtimeEvent } from '../shared/types'
import { describeError } from './http'
import { dispatcher, isLoopback } from './net'

const HANDSHAKE_TIMEOUT = 15_000
const tls = (url: string): ClientOptions => ({
  rejectUnauthorized: !isLoopback(new URL(url).hostname), handshakeTimeout: HANDSHAKE_TIMEOUT
})

class HubSocket extends WebSocket {
  constructor(url: string, protocols?: string | string[], options?: ClientOptions) {
    super(url, protocols ?? [], { ...options, ...tls(url) })
  }
}

/** SignalR negotiate isteği, HTTP motoruyla aynı TLS kurallarını kullansın diye. */
class HubHttpClient extends HttpClient {
  async send(req: HttpRequest): Promise<HttpResponse> {
    const res = await undiciRequest(req.url!, {
      method: req.method as 'POST', headers: req.headers, body: req.content as string | undefined, dispatcher,
      signal: AbortSignal.timeout(HANDSHAKE_TIMEOUT)
    })
    const text = await res.body.text()
    if (res.statusCode < 200 || res.statusCode > 299) throw new HttpError(`Sunucu ${res.statusCode} döndürdü`, res.statusCode)
    return new HttpResponse(res.statusCode, '', text)
  }
}

const ACK_TIMEOUT = 10_000

function show(value: unknown): string {
  return JSON.stringify(value, function (this: any, key, v) {
    return Buffer.isBuffer(this[key]) ? `[ikili veri, ${this[key].length} bayt]` : v
  }) ?? 'null'
}
const unwrap = (args: unknown[]) => show(args.length === 1 ? args[0] : args)

/** JSON dizi birden çok argüman, diğer her değer tek argüman sayılır. */
function parseArgs(text: string): unknown[] {
  let args: unknown
  try { args = text.trim() ? JSON.parse(text) : [] } catch { throw new Error('Argümanlar geçerli JSON değil.') }
  return Array.isArray(args) ? args : [args]
}

export class Realtime {
  private ws: WebSocket | null = null
  private hub: HubConnection | null = null
  private socket: Socket | null = null
  /** Eski bağlantıdan geç gelen olayları ayıklar. */
  private session = 0

  constructor(private emit: (e: RealtimeEvent) => void) {}

  async connect(config: RealtimeConfig, vars: Record<string, string>) {
    await this.disconnect()
    const session = ++this.session
    const emit = (e: Omit<RealtimeEvent, 'time'>) => { if (session === this.session) this.emit({ ...e, time: Date.now() }) }
    const missing = new Set<string>()
    const resolve = (s: string) => {
      const r = resolveVariables(s, vars)
      r.missing.forEach((m) => missing.add(m))
      return r.value
    }
    const raw = resolve(config.url).trim()
    const headers: Record<string, string> = {}
    for (const h of config.headers) if (h.enabled && h.key.trim()) headers[resolve(h.key).trim()] = resolve(h.value)
    const auth = authHeader(config.auth, resolve)
    if (auth && !Object.keys(headers).some((k) => k.toLowerCase() === 'authorization')) headers.Authorization = auth
    const handshakeText = config.kind === 'socketio' ? resolve(config.handshake).trim() : ''
    const socketPath = config.kind === 'socketio' ? resolve(config.path).trim() : ''
    if (missing.size) throw new Error(`Tanımsız değişken: ${[...missing].join(', ')}. Ortam seçili mi?`)
    if (!raw) throw new Error('URL boş.')
    const full = withScheme(raw)
    const url = config.kind === 'websocket' ? full.replace(/^http/i, 'ws') : full.replace(/^ws/i, 'http')
    if (!URL.canParse(url) || !/^(wss?|https?):$/.test(new URL(url).protocol)) throw new Error('URL geçerli değil.')

    let handshake: Record<string, unknown> = {}
    if (handshakeText) {
      try { handshake = JSON.parse(handshakeText) } catch { throw new Error('El sıkışma verisi geçerli JSON değil.') }
      if (!handshake || typeof handshake !== 'object' || Array.isArray(handshake)) throw new Error('El sıkışma verisi bir JSON nesnesi olmalı.')
    }

    emit({ kind: 'status', status: 'connecting', text: `Bağlanılıyor: ${config.url}` })
    if (config.kind === 'websocket') {
      const ws = new WebSocket(url, { headers, ...tls(url) })
      this.ws = ws
      ws.on('open', () => emit({ kind: 'status', status: 'connected', text: 'Bağlandı' }))
      ws.on('message', (data, binary) => {
        const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as Buffer)
        emit({ kind: 'in', text: binary ? `[ikili veri, ${buf.length} bayt]` : buf.toString() })
      })
      ws.on('error', (e) => emit({ kind: 'error', text: describeError(e) }))
      ws.on('close', (code, reason) => emit({ kind: 'status', status: 'closed', text: `Bağlantı kapandı (${code}${reason.length ? `: ${reason}` : ''})` }))
      return
    }

    if (config.kind === 'socketio') {
      // URL'deki yol (ör. /admin) Socket.IO'da namespace anlamına gelir.
      const socket = io(url, {
        auth: handshake, extraHeaders: headers, forceNew: true, reconnection: false, timeout: HANDSHAKE_TIMEOUT,
        path: socketPath || '/socket.io', rejectUnauthorized: !isLoopback(new URL(url).hostname)
      })
      this.socket = socket
      socket.on('connect', () => emit({ kind: 'status', status: 'connected', text: `Bağlandı (${socket.id})` }))
      socket.onAny((name: string, ...args: unknown[]) => {
        // Sunucu onay beklediyse son argüman bir fonksiyondur.
        const wantsAck = typeof args.at(-1) === 'function'
        emit({ kind: 'in', label: wantsAck ? `${name} (onay bekliyor)` : name, text: unwrap(wantsAck ? args.slice(0, -1) : args) })
      })
      socket.on('connect_error', (e: any) => {
        // Polling katmanı asıl ağ hatasını statusText içinde, HTTP hatasını description içinde taşır.
        const network = e.context?.statusText
        const reason = network instanceof Error ? describeError(network)
          : typeof e.description === 'number' && e.description >= 400
            ? `Sunucu ${e.description} döndürdü. Adres ve sunucu yolu doğru mu?` : describeError(e)
        emit({ kind: 'error', text: reason + (e.data ? ` ${show(e.data)}` : '') })
        emit({ kind: 'status', status: 'closed', text: 'Bağlanılamadı' })
        socket.disconnect()
      })
      socket.on('disconnect', (reason) => emit({ kind: 'status', status: 'closed', text: `Bağlantı kapandı (${reason})` }))
      return
    }

    const hub = new HubConnectionBuilder()
      .withUrl(url, {
        headers, httpClient: new HubHttpClient(), transport: HttpTransportType.WebSockets,
        // Çalışma zamanında destekleniyor ama paketin genel tiplerinde yok.
        WebSocket: HubSocket
      } as IHttpConnectionOptions)
      .configureLogging({
        log(level, message) {
          const unknown = /No client method with the name '(.+?)' found/.exec(message)
          if (level === LogLevel.Warning && unknown) {
            emit({ kind: 'info', text: `Sunucu "${unknown[1]}" olayını gönderdi. İçeriği görmek için dinlenen olaylara ekle.` })
          }
        }
      })
      .build()
    this.hub = hub
    for (const name of new Set(config.events.split(',').map((s) => s.trim()).filter(Boolean))) {
      hub.on(name, (...args) => emit({ kind: 'in', label: name, text: JSON.stringify(args.length === 1 ? args[0] : args) ?? 'null' }))
    }
    hub.onclose((e) => emit({ kind: 'status', status: 'closed', text: e ? `Bağlantı koptu: ${e.message}` : 'Bağlantı kapandı' }))
    try {
      await hub.start()
      emit({ kind: 'status', status: 'connected', text: 'Bağlandı' })
    } catch (e) {
      emit({ kind: 'error', text: describeError(e) })
      emit({ kind: 'status', status: 'closed', text: 'Bağlanılamadı' })
    }
  }

  /** WebSocket: düz metin. SignalR: hub metodu, Socket.IO: olay adı + JSON argümanlar. */
  async send(text: string, method: string, ack = false) {
    const session = this.session
    const emit = (e: Omit<RealtimeEvent, 'time'>) => { if (session === this.session) this.emit({ ...e, time: Date.now() }) }
    if (this.socket) {
      const name = method.trim()
      if (!name) throw new Error('Olay adı boş.')
      if (!this.socket.connected) throw new Error('Bağlantı açık değil.')
      const args = parseArgs(text)
      emit({ kind: 'out', label: name, text: unwrap(args) })
      if (!ack) { this.socket.emit(name, ...args); return }
      this.socket.timeout(ACK_TIMEOUT).emit(name, ...args, (error: Error | null, ...reply: unknown[]) => {
        if (error) emit({ kind: 'error', label: name, text: `Sunucu ${ACK_TIMEOUT / 1000} saniyede onay göndermedi.` })
        else emit({ kind: 'in', label: `${name} onayı`, text: unwrap(reply) })
      })
      return
    }
    if (this.hub) {
      if (!method.trim()) throw new Error('Hub metodu boş.')
      const args = parseArgs(text)
      emit({ kind: 'out', label: method, text: JSON.stringify(args) })
      try {
        const result = await this.hub.invoke(method.trim(), ...args)
        emit({ kind: 'in', label: `${method} sonucu`, text: JSON.stringify(result) ?? 'null' })
      } catch (e) { emit({ kind: 'error', label: method, text: describeError(e) }) }
      return
    }
    if (this.ws?.readyState !== WebSocket.OPEN) throw new Error('Bağlantı açık değil.')
    this.ws.send(text)
    emit({ kind: 'out', text })
  }

  async disconnect() {
    const { ws, hub, socket } = this
    if (!ws && !hub && !socket) return
    this.ws = this.hub = this.socket = null
    this.session++
    this.emit({ kind: 'status', status: 'closed', text: 'Bağlantı kapatıldı', time: Date.now() })
    if (ws?.readyState === WebSocket.CONNECTING) ws.terminate()
    else ws?.close()
    socket?.disconnect()
    await hub?.stop().catch(() => {})
  }
}
