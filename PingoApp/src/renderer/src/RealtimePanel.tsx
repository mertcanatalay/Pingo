import { useEffect, useRef, useState } from 'react'
import { noAuth, prettyJson } from '../../shared/core'
import type { RealtimeConfig, RealtimeEvent } from '../../shared/types'
import { AuthEditor } from './AuthEditor'
import { CodeEditor } from './CodeEditor'
import { KeyValueTable } from './KeyValueTable'

const STORE = 'pingo.realtime'
const LIMIT = 500
const ICON = { in: '↓', out: '↑', status: '•', info: 'i', error: '!' }

function initial(): RealtimeConfig {
  const base: RealtimeConfig = { kind: 'websocket', url: '', headers: [], auth: noAuth(), events: '', handshake: '', path: '' }
  try { return { ...base, ...JSON.parse(localStorage.getItem(STORE) ?? '{}') } } catch { return base }
}
const pretty = (s: string) => {
  if (s.length > 100_000) return s.slice(0, 100_000) + '…'
  try { JSON.parse(s); return prettyJson(s) } catch { return s }
}

export function RealtimePanel({ hidden, message }: { hidden: boolean; message(e: unknown): string }) {
  const [config, setConfig] = useState(initial)
  const [status, setStatus] = useState<NonNullable<RealtimeEvent['status']>>('closed')
  const [events, setEvents] = useState<(RealtimeEvent & { id: number })[]>([])
  const [tab, setTab] = useState<'message' | 'headers' | 'auth' | 'socketio'>('message')
  const [text, setText] = useState('')
  const [method, setMethod] = useState('')
  const [ack, setAck] = useState(false)
  const [error, setError] = useState('')
  const log = useRef<HTMLDivElement>(null)
  const nextId = useRef(0)

  useEffect(() => window.pingo.onRealtime((e) => {
    if (e.status) setStatus(e.status)
    const id = nextId.current++
    setEvents((list) => [...list, { ...e, id }].slice(-LIMIT))
  }), [])
  useEffect(() => { log.current?.scrollTo(0, log.current.scrollHeight) }, [events])

  const change = (p: Partial<RealtimeConfig>) => {
    const next = { ...config, ...p }
    setConfig(next)
    // Doğrudan yazılmış token/şifre diske kaydedilmez, yalnızca {{değişken}} başvuruları kalır.
    const keep = (s: string) => (s.includes('{{') ? s : '')
    localStorage.setItem(STORE, JSON.stringify({
      ...next, handshake: keep(next.handshake), auth: { ...next.auth, token: keep(next.auth.token), password: keep(next.auth.password) }
    }))
  }
  const run = async (fn: () => Promise<void>) => {
    setError('')
    try { await fn() } catch (e) { setError(message(e)) }
  }
  const hub = config.kind === 'signalr'
  const socketio = config.kind === 'socketio'
  const idle = status === 'closed'
  const send = () => run(() => window.pingo.realtimeSend(text, method, ack))

  return (
    <div className="realtime" hidden={hidden}>
      <div className="urlbar">
        <select aria-label="Bağlantı türü" disabled={!idle} value={config.kind} onChange={(e) => { change({ kind: e.target.value as RealtimeConfig['kind'] }); setTab('message') }}>
          <option value="websocket">WebSocket</option><option value="signalr">SignalR</option><option value="socketio">Socket.IO</option>
        </select>
        <input aria-label="Bağlantı URL" disabled={!idle} spellCheck={false} value={config.url} onChange={(e) => change({ url: e.target.value })}
          placeholder={hub ? '{{baseUrl}}/chatHub' : socketio ? 'localhost:3000 (namespace için /admin ekle)' : 'wss://… veya localhost:5000/ws'} />
        {idle ? <button className="primary" onClick={() => run(() => window.pingo.realtimeConnect(config))}>Bağlan</button>
          : <button className="danger" onClick={() => run(() => window.pingo.realtimeDisconnect())}>{status === 'connecting' ? 'İptal' : 'Bağlantıyı kes'}</button>}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <section className="editor">
        <div className="bar">
          <button className={tab === 'message' ? 'tab active' : 'tab'} onClick={() => setTab('message')}>Mesaj</button>
          <button className={tab === 'headers' ? 'tab active' : 'tab'} onClick={() => setTab('headers')}>Headers</button>
          {socketio && <button className={tab === 'socketio' ? 'tab active' : 'tab'} onClick={() => setTab('socketio')}>El sıkışma</button>}
          <button className={tab === 'auth' ? 'tab active' : 'tab'} onClick={() => setTab('auth')}>Auth</button>
        </div>
        <div className="scroll">
          {tab === 'message' && (
            <div className="body">
              {hub && (
                <div className="row fields">
                  <label>Dinlenen olaylar (bağlanmadan önce)<input disabled={!idle} placeholder="ReceiveMessage, UserJoined" value={config.events} onChange={(e) => change({ events: e.target.value })} /></label>
                  <label>Hub metodu<input placeholder="SendMessage" value={method} onChange={(e) => setMethod(e.target.value)} /></label>
                </div>
              )}
              {socketio && (
                <div className="row fields">
                  <label>Olay adı<input placeholder="mesaj" value={method} onChange={(e) => setMethod(e.target.value)} /></label>
                  <label className="check"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> Onay (ack) bekle</label>
                </div>
              )}
              <CodeEditor label="Mesaj" language={hub || socketio ? 'json' : 'text'} value={text} onChange={setText} />
              <div className="row">
                <button className="primary" disabled={status !== 'connected'} onClick={send}>{hub ? 'Metodu çağır' : socketio ? 'Olay gönder' : 'Mesaj gönder'}</button>
                {(hub || socketio) && <span className="hint">Argümanlar JSON dizisi: ["Ali", "Merhaba"]</span>}
              </div>
            </div>
          )}
          {tab === 'headers' && <KeyValueTable label="Header" rows={config.headers} onChange={(headers) => change({ headers })} />}
          {tab === 'socketio' && (
            <div className="body">
              <div className="row fields"><label>Sunucu yolu<input disabled={!idle} placeholder="/socket.io" value={config.path} onChange={(e) => change({ path: e.target.value })} /></label></div>
              <span className="hint">auth verisi (sunucuda socket.handshake.auth). Bağlanmadan önce doldur: {'{ "token": "{{token}}" }'}</span>
              <CodeEditor label="El sıkışma verisi" language="json" value={config.handshake} onChange={(handshake) => { if (handshake !== config.handshake) change({ handshake }) }} />
            </div>
          )}
          {tab === 'auth' && <AuthEditor auth={config.auth} onChange={(auth) => change({ auth })} />}
        </div>
      </section>
      <section className="response">
        <div className="bar"><span data-testid="rt-status" className={`rt-${status}`}>{{ closed: 'Bağlı değil', connecting: 'Bağlanıyor…', connected: 'Bağlı' }[status]}</span>
          <span className="spacer" /><button className="ghost" onClick={() => setEvents([])}>Temizle</button></div>
        <div className="scroll" ref={log} data-testid="rt-log">
          {events.length === 0 && <p className="hint">Mesajlar burada görünecek.</p>}
          {events.map((e) => (
            <div className={`event e-${e.kind}`} key={e.id}>
              <time>{new Date(e.time).toLocaleTimeString('tr')}</time><b>{ICON[e.kind]}</b>
              <pre>{e.label && <strong>{e.label} </strong>}{e.kind === 'in' || e.kind === 'out' ? pretty(e.text) : e.text}</pre>
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}
