import { useMemo, useState } from 'react'
import { prettyJson, tokenizeJson } from '../../shared/core'
import type { SendResult } from '../../shared/types'
import { StreamPanel, type StreamState } from './StreamPanel'

const HIGHLIGHT_LIMIT = 300_000
const DISPLAY_LIMIT = 2_000_000
const formatSize = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`)

function Body({ body }: { body: string }) {
  const { content, json } = useMemo(() => {
    try {
      JSON.parse(body)
      return { content: prettyJson(body), json: true }
    } catch { return { content: body, json: false } }
  }, [body])
  const visible = content.slice(0, DISPLAY_LIMIT)
  return (
    <>
      {content.length > DISPLAY_LIMIT && <p className="warn">Yanıt büyük olduğu için ilk 2 MB gösteriliyor.</p>}
      <pre data-testid="response-body">
        {json && visible.length < HIGHLIGHT_LIMIT
          ? tokenizeJson(visible).map((t, i) => (t.kind === 'plain' ? t.text : <span key={i} className={`t-${t.kind}`}>{t.text}</span>))
          : visible}
      </pre>
    </>
  )
}

export function ResponsePanel({ result, busy, stream }: { result: SendResult | null; busy: boolean; stream: StreamState | null }) {
  const [tab, setTab] = useState<'body' | 'headers'>('body')
  if (stream) return <StreamPanel stream={stream} result={result} live={busy} />
  if (busy) return <section className="response empty">Yanıt bekleniyor…</section>
  if (!result) return <section className="response empty">Yanıt burada görünecek. Göndermek için ⌘/Ctrl + Enter</section>
  if (!result.ok) return <section className="response"><p className="error" role="alert">{result.error}</p></section>
  return (
    <section className="response">
      <div className="bar">
        <button className={tab === 'body' ? 'tab active' : 'tab'} onClick={() => setTab('body')}>Yanıt</button>
        <button className={tab === 'headers' ? 'tab active' : 'tab'} onClick={() => setTab('headers')}>Header ({result.headers.length})</button>
        <span className="spacer" />
        <span data-testid="status" className={`status s${Math.floor(result.status / 100)}`}>{result.status} {result.statusText}</span>
        <span>{result.ms} ms</span><span>{formatSize(result.size)}</span>
        {tab === 'body' && !!result.body && <button className="ghost" onClick={() => navigator.clipboard.writeText(result.body)}>Kopyala</button>}
      </div>
      {result.warnings.map((w) => <p className="warn" key={w}>{w}</p>)}
      <div className="scroll">
        {tab === 'headers'
          ? <table><tbody>{result.headers.map(([k, v], i) => <tr key={i}><th>{k}</th><td>{v}</td></tr>)}</tbody></table>
          : result.binary ? <p className="hint">İkili veri, metin olarak gösterilemiyor.</p>
          : result.body ? <Body body={result.body} /> : <p className="hint">Yanıt gövdesi boş.</p>}
      </div>
    </section>
  )
}
