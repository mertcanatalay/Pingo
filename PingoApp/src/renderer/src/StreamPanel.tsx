import { memo, useEffect, useRef, useState } from 'react'
import { prettyJson } from '../../shared/core'
import type { SendResult, SseEvent } from '../../shared/types'

export const STREAM_LIMIT = 1000
export interface StreamState {
  id: string
  status: number
  statusText: string
  headers: [string, string][]
  events: (SseEvent & { key: number })[]
  total: number
}

const pretty = (s: string) => {
  if (s.length > 100_000) return s.slice(0, 100_000) + '…'
  // Yalnızca nesne ve dizileri aç; sayı ve metin parçaları olduğu gibi kalsın.
  if (!/^\s*[[{]/.test(s)) return s
  try { JSON.parse(s); return prettyJson(s) } catch { return s }
}

const Row = memo(({ e }: { e: SseEvent }) => (
  <div className="event e-in">
    <time>{new Date(e.time).toLocaleTimeString('tr')}</time>
    <pre>{(e.event !== 'message' || e.id) && <strong>{e.event}{e.id ? ` #${e.id}` : ''} </strong>}{pretty(e.data)}</pre>
  </div>
))

export function StreamPanel({ stream, result, live }: { stream: StreamState; result: SendResult | null; live: boolean }) {
  const [tab, setTab] = useState<'events' | 'headers'>('events')
  const log = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  // Kullanıcı yukarı kaydırdıysa yeni olaylar görünümü aşağı çekmesin.
  useEffect(() => { if (follow.current && tab === 'events') log.current?.scrollTo(0, log.current.scrollHeight) }, [stream.total, tab])
  return (
    <section className="response">
      <div className="bar">
        <button className={tab === 'events' ? 'tab active' : 'tab'} onClick={() => setTab('events')}>Olaylar ({stream.total})</button>
        <button className={tab === 'headers' ? 'tab active' : 'tab'} onClick={() => setTab('headers')}>Header ({stream.headers.length})</button>
        <span className="spacer" />
        <span data-testid="stream-status" className={live ? 'rt-connected' : 'hint'}>{live ? '● Canlı' : 'Akış bitti'}</span>
        <span data-testid="status" className={`status s${Math.floor(stream.status / 100)}`}>{stream.status} {stream.statusText}</span>
        {result && <span>{result.ms} ms</span>}
        <button className="ghost" onClick={() => navigator.clipboard.writeText(stream.events.map((e) => e.data).join('\n'))}>Kopyala</button>
      </div>
      {!live && result && !result.ok && <p className="error" role="alert">{result.error}</p>}
      {!live && result?.ok && result.warnings.map((w) => <p className="warn" key={w}>{w}</p>)}
      {stream.total > STREAM_LIMIT && <p className="warn">Son {STREAM_LIMIT} olay gösteriliyor.</p>}
      <div className="scroll" ref={log} data-testid="stream-log"
        onScroll={(e) => { const el = e.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40 }}>
        {tab === 'headers'
          ? <table><tbody>{stream.headers.map(([k, v], i) => <tr key={i}><th>{k}</th><td>{v}</td></tr>)}</tbody></table>
          : stream.events.length ? stream.events.map((e) => <Row key={e.key} e={e} />) : <p className="hint">Olay bekleniyor…</p>}
      </div>
    </section>
  )
}
