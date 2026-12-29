import type { GraphQLSchema } from 'graphql'
import { useEffect, useRef, useState } from 'react'
import { isCurl, parseCurl, toCurl } from '../../shared/curl'
import { emptyRequest, paramsFromUrl, prettyJson, resolveVariables, urlWithParams } from '../../shared/core'
import {
  METHODS, type AccountState, type ApiRequest, type BodyType, type EnvState, type HistoryEntry, type MenuCommand, type Method,
  type SavedRequest, type SendResult, type SyncConflict, type Workspace
} from '../../shared/types'
import { AccountModal } from './AccountModal'
import { AuthEditor } from './AuthEditor'
import { CodeEditor } from './CodeEditor'
import { ConflictModal } from './ConflictModal'
import { EnvModal } from './EnvModal'
import { GraphqlEditor } from './GraphqlEditor'
import { KeyValueTable } from './KeyValueTable'
import { Modal } from './Modal'
import { RealtimePanel } from './RealtimePanel'
import { ResponsePanel } from './ResponsePanel'
import { STREAM_LIMIT, type StreamState } from './StreamPanel'
import { TabStrip, tabTitle } from './TabStrip'

type Dialog = { type: 'save' } | { type: 'env' } | { type: 'curl' } | { type: 'account' } | { type: 'conflicts'; items: SyncConflict[] } | { type: 'sync-deletes'; count: number } | { type: 'delete'; item: SavedRequest } | { type: 'close'; tab: Tab } | null

type Section = 'params' | 'auth' | 'headers' | 'body'
interface Tab {
  id: string
  req: ApiRequest
  saved: SavedRequest | null
  dirty: boolean
  section: Section
  result: SendResult | null
  stream: StreamState | null
  schema: GraphQLSchema | null
  /** Süren isteğin kimliği. */
  busy: string | null
}
const newTab = (p: Partial<Tab> = {}): Tab => ({
  id: crypto.randomUUID(), req: emptyRequest(), saved: null, dirty: false, section: 'params', result: null, stream: null, schema: null, busy: null, ...p
})
const isBlank = (t: Tab) => !t.dirty && !t.saved && !t.req.url && !t.busy

const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

function jsonError(s: string): string | null {
  if (!s.trim()) return null
  // Tırnaksız {{değişken}} geçerli bir kullanım; denetlerken yer tutucu koy.
  try { JSON.parse(s.replace(/\{\{[^{}]+\}\}/g, '0')); return null } catch { return 'JSON geçerli görünmüyor (yine de gönderilebilir).' }
}

export function App() {
  const [workspace, setWorkspace] = useState<Workspace | null>(null)
  const [envs, setEnvs] = useState<EnvState>({ environments: [], activeId: null })
  const [history, setHistory] = useState<HistoryEntry[]>([])
  const [side, setSide] = useState<'collections' | 'history'>('collections')
  const [tabs, setTabs] = useState<Tab[]>(() => [newTab()])
  const [activeId, setActiveId] = useState(tabs[0].id)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [mode, setMode] = useState<'http' | 'realtime'>('http')
  const [curl, setCurl] = useState('')
  const [copied, setCopied] = useState(false)
  const [draft, setDraft] = useState({ name: '', folder: '' })
  const [account, setAccount] = useState<AccountState | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [info, setInfo] = useState('')
  const [notice, setNotice] = useState('')
  const current = tabs.find((t) => t.id === activeId) ?? tabs[0]
  const { req, saved, section, result, stream, busy } = current

  const guard = async (fn: () => Promise<void>) => {
    setNotice(''); setInfo('')
    try { await fn() } catch (e) { setNotice(message(e)) }
  }
  const reload = async () => {
    setWorkspace(await window.pingo.loadWorkspace())
    setEnvs(await window.pingo.loadEnvs())
    setAccount(await window.pingo.account())
  }
  useEffect(() => {
    guard(reload)
    guard(async () => setHistory(await window.pingo.loadHistory()))
  }, [])

  const patch = (id: string, fn: (t: Tab) => Partial<Tab>) =>
    setTabs((list) => list.map((t) => (t.id === id ? { ...t, ...fn(t) } : t)))
  useEffect(() => window.pingo.onStream((m) => setTabs((list) => list.map((t) => {
    if (m.type === 'open') return t.busy === m.id ? { ...t, stream: { ...m, events: [], total: 0 } } : t
    if (t.stream?.id !== m.id) return t
    const { stream } = t
    const added = m.events.map((e, i) => ({ ...e, key: stream.total + i }))
    return { ...t, stream: { ...stream, total: stream.total + added.length, events: [...stream.events, ...added].slice(-STREAM_LIMIT) } }
  }))), [])
  const change = (p: Partial<ApiRequest>) => patch(current.id, (t) => ({ req: { ...t.req, ...p }, dirty: true }))
  const setSection = (s: Section) => patch(current.id, () => ({ section: s }))
  const select = (id: string) => { setActiveId(id); setNotice(''); setMode('http') }
  const cancel = () => { if (busy) window.pingo.cancel(busy) }

  /** Kayıtlı istek zaten açıksa o sekmeye geçer; boş sekme varsa onu kullanır. */
  const open = (request: ApiRequest, item: SavedRequest | null, extra: Partial<Tab> = {}) => {
    const existing = item && tabs.find((t) => t.saved?.path === item.path)
    if (existing) return select(existing.id)
    const tab = newTab({ req: request, saved: item, ...extra })
    setTabs((list) => (isBlank(current) ? list.map((t) => (t.id === current.id ? tab : t)) : [...list, tab]))
    select(tab.id)
  }
  const addTab = () => {
    const tab = newTab()
    setTabs((list) => [...list, tab])
    select(tab.id)
  }
  const close = (tab: Tab) => {
    if (tab.busy) window.pingo.cancel(tab.busy)
    const i = tabs.findIndex((t) => t.id === tab.id)
    const rest = tabs.filter((t) => t.id !== tab.id)
    if (!rest.length) rest.push(newTab())
    setTabs(rest)
    if (tab.id === current.id) setActiveId(rest[Math.min(i, rest.length - 1)].id)
    setDialog(null); setNotice('')
  }
  const askClose = (id: string) => {
    const tab = tabs.find((t) => t.id === id)
    if (!tab) return
    if (tab.dirty) setDialog({ type: 'close', tab })
    else close(tab)
  }

  const send = () => guard(async () => {
    if (busy) return
    const tabId = current.id
    const id = crypto.randomUUID()
    patch(tabId, () => ({ busy: id, stream: null, result: null }))
    try {
      const r = await window.pingo.send(id, req)
      patch(tabId, () => ({ result: r }))
      setHistory(await window.pingo.loadHistory())
    } finally { patch(tabId, () => ({ busy: null })) }
  })
  const store = (path: string | null, folder: string, request: ApiRequest) => guard(async () => {
    const tabId = current.id
    const s = await window.pingo.saveRequest(path, folder, request)
    patch(tabId, () => ({ saved: s, req: s.request, dirty: false }))
    setDialog(null)
    setWorkspace(await window.pingo.loadWorkspace())
  })
  const sync = (confirmDeletes = false) => guard(async () => {
    setDialog(null)
    // Kaydedilmemiş düzenleme, gelen sürümün üstüne habersizce yazılmasın.
    if (tabs.some((t) => t.saved && t.dirty)) throw new Error('Eşitlemeden önce değiştirdiğin kayıtlı sekmeleri kaydet veya kapat.')
    setSyncing(true)
    try {
      const r = await window.pingo.sync(confirmDeletes)
      if (r.confirmDeletes) return setDialog({ type: 'sync-deletes', count: r.confirmDeletes })
      await reload()
      const fresh = await window.pingo.loadWorkspace()
      setTabs((list) => list.map((t) => {
        if (!t.saved || t.dirty) return t
        const now = fresh.requests.find((x) => x.path === t.saved!.path)
        // Başka cihazda silinen istek, açık sekmede kaydedilmemiş olarak kalır.
        return now ? { ...t, saved: now, req: now.request } : { ...t, saved: null, dirty: true }
      }))
      if (r.conflicts.length) setDialog({ type: 'conflicts', items: r.conflicts })
      else setInfo(r.pulled || r.pushed ? `Eşitlendi: ${r.pulled} alındı, ${r.pushed} gönderildi.` : 'Her şey güncel.')
    } finally {
      setSyncing(false)
      setAccount(await window.pingo.account())
    }
  })
  const resolveConflicts = (items: SyncConflict[], keep: ('local' | 'remote')[]) => guard(async () => {
    setDialog(null)
    for (const [i, c] of items.entries()) await window.pingo.resolveConflict(c.path, keep[i])
    await sync()
  })
  const importCurl = (command: string) => guard(async () => {
    const { request, warnings } = parseCurl(command)
    setCurl('')
    setDialog(null)
    open(request, null, { dirty: true, section: request.body.type !== 'none' ? 'body' : request.headers.length ? 'headers' : 'params' })
    setNotice(warnings.join(' · '))
  })
  const copyCurl = () => guard(async () => {
    const active = envs.environments.find((e) => e.id === envs.activeId)
    const vars = Object.fromEntries((active?.variables ?? []).filter((v) => !v.secret).map((v) => [v.key, v.value]))
    await navigator.clipboard.writeText(toCurl(req, (s) => resolveVariables(s, vars).value))
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  })
  const format = () => {
    try { JSON.parse(req.body.content); change({ body: { ...req.body, content: prettyJson(req.body.content) } }) }
    catch { setNotice('Biçimlendirmek için gövde geçerli JSON olmalı.') }
  }
  const askSave = () => { setDraft({ name: req.name, folder: saved?.folder ?? '' }); setDialog({ type: 'save' }) }
  const save = () => (saved ? store(saved.path, saved.folder, req) : askSave())

  const onMenu = (command: MenuCommand) => {
    if (dialog) return
    if (command === 'new-tab') return addTab()
    if (mode !== 'http') return
    if (command === 'close-tab') {
      // Son boş sekmede ⌘W pencereyi kapatır.
      if (tabs.length === 1 && isBlank(current)) window.close()
      else askClose(current.id)
      return
    }
    const step = command === 'next-tab' ? 1 : -1
    select(tabs[(tabs.indexOf(current) + step + tabs.length) % tabs.length].id)
  }

  const keys = useRef({ send, save, dialog, mode, onMenu, dirty: false })
  keys.current = { send, save, dialog, mode, onMenu, dirty: tabs.some((t) => t.dirty) }
  useEffect(() => window.pingo.onMenu((c) => keys.current.onMenu(c)), [])
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => { if (keys.current.dirty) e.preventDefault() }
    window.addEventListener('beforeunload', onUnload)
    return () => window.removeEventListener('beforeunload', onUnload)
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || keys.current.dialog || keys.current.mode !== 'http') return
      // Editör de Ctrl+Enter'ı kullandığı için olay ona ulaşmadan yakalanır.
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); keys.current.send() }
      if (e.key === 's') { e.preventDefault(); keys.current.save() }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const folders = [...new Set(workspace?.requests.map((r) => r.folder) ?? [])].sort((a, b) => a.localeCompare(b, 'tr'))
  const warning = req.body.type === 'json' ? jsonError(req.body.content) : null

  return (
    <div className="app">
      <aside>
        <div className="brand"><strong>Pingo</strong><span className="spacer" />
          <button onClick={() => setDialog({ type: 'curl' })}>cURL</button>
          <button className="primary" onClick={addTab}>+ Yeni</button></div>
        <div className="bar">
          <button className={side === 'collections' ? 'tab active' : 'tab'} onClick={() => setSide('collections')}>Koleksiyon</button>
          <button className={side === 'history' ? 'tab active' : 'tab'} onClick={() => setSide('history')}>Geçmiş</button>
        </div>
        <div className="scroll">
          {side === 'collections' ? (
            <>
              {workspace?.requests.length === 0 && <p className="hint">Henüz kayıtlı istek yok.</p>}
              {folders.map((f) => (
                <details open key={f}>
                  <summary>{f || 'Klasörsüz'}</summary>
                  {workspace!.requests.filter((r) => r.folder === f).map((r) => (
                    <div className={`item ${saved?.path === r.path ? 'active' : ''}`} key={r.path}>
                      <button className="open" onClick={() => open(r.request, r)}>
                        <b className={`m-${r.request.method}`}>{r.request.method}</b><span>{r.request.name || r.path}</span>
                      </button>
                      <button className="ghost" aria-label={`${r.request.name} sil`} onClick={() => setDialog({ type: 'delete', item: r })}>×</button>
                    </div>
                  ))}
                </details>
              ))}
              {workspace?.errors.map((e) => <p className="warn" key={e}>{e}</p>)}
            </>
          ) : (
            <>
              {history.length === 0 && <p className="hint">Geçmiş boş.</p>}
              {history.map((h) => (
                <div className="item" key={h.id}>
                  <button className="open" title={new Date(h.time).toLocaleString('tr')} onClick={() => open(h.request, null)}>
                    <b className={`m-${h.request.method}`}>{h.request.method}</b><span>{h.request.url}</span><small>{h.status ?? 'hata'}</small>
                  </button>
                </div>
              ))}
              {history.length > 0 && <button className="ghost" onClick={() => guard(async () => { await window.pingo.clearHistory(); setHistory([]) })}>Geçmişi temizle</button>}
            </>
          )}
        </div>
        <div className="folder">
          <span title={workspace?.root}>{workspace?.root.split(/[\\/]/).pop()}</span>
          <button className="ghost" onClick={() => guard(reload)}>Yenile</button>
          <button onClick={() => guard(async () => {
            const w = await window.pingo.chooseWorkspace()
            if (!w) return
            // Açık sekmeler eski klasöre aitti; yeni klasöre yeniden kaydedilmeleri gerekir.
            setTabs((list) => list.map((t) => ({ ...t, saved: null, dirty: t.dirty || !!t.saved })))
            await reload()
          })}>Klasör seç</button>
        </div>
      </aside>

      <main>
        <header>
          <div className="modes">
            <button className={mode === 'http' ? 'active' : 'ghost'} onClick={() => setMode('http')}>HTTP / HTTPS</button>
            <button className={mode === 'realtime' ? 'active' : 'ghost'} onClick={() => setMode('realtime')}>Gerçek zamanlı</button>
          </div>
          <span className="spacer" />
          <select aria-label="Aktif ortam" value={envs.activeId ?? ''} onChange={(e) => guard(async () =>
            setEnvs(await window.pingo.saveEnvs({ ...envs, activeId: e.target.value || null })))}>
            <option value="">Ortam yok</option>
            {envs.environments.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
          <button onClick={() => setDialog({ type: 'env' })}>Ortamlar</button>
          {account?.link && <button disabled={syncing} onClick={() => sync()}>{syncing ? 'Eşitleniyor…' : 'Eşitle'}</button>}
          <button disabled={!account} onClick={() => setDialog({ type: 'account' })}>{account?.user ? account.user.name : 'Hesap'}</button>
        </header>
        {notice && <p className="error" role="alert">{notice}</p>}
        {info && <p className="info" role="status">{info}</p>}
        <RealtimePanel hidden={mode !== 'realtime'} message={message} />
        <div className="http" hidden={mode !== 'http'}>
        <TabStrip tabs={tabs} activeId={current.id} onSelect={select} onClose={askClose} onNew={addTab} />
        <div className="urlbar">
          <select aria-label="HTTP metodu" className={`m-${req.method}`} value={req.method} onChange={(e) => change({ method: e.target.value as Method })}>
            {METHODS.map((m) => <option key={m}>{m}</option>)}
          </select>
          <input aria-label="URL" placeholder="{{baseUrl}}/users veya https://…" spellCheck={false} value={req.url}
            onPaste={(e) => {
              const pasted = e.clipboardData.getData('text')
              if (isCurl(pasted)) { e.preventDefault(); importCurl(pasted) }
            }}
            onChange={(e) => change({ url: e.target.value, params: paramsFromUrl(e.target.value, req.params) })} />
          {busy ? <button className="danger" onClick={cancel}>{stream ? 'Durdur' : 'İptal'}</button> : <button className="primary" onClick={send}>Gönder</button>}
          <button onClick={save}>Kaydet</button>
          <button className="ghost" disabled={!req.url} onClick={copyCurl}>{copied ? 'Kopyalandı' : 'cURL kopyala'}</button>
          {saved && <button className="ghost" onClick={askSave}>Adlandır / taşı</button>}
        </div>
        <section className="editor">
          <div className="bar">
            <button className={section === 'params' ? 'tab active' : 'tab'} onClick={() => setSection('params')}>Params</button>
            <button className={section === 'auth' ? 'tab active' : 'tab'} onClick={() => setSection('auth')}>Auth</button>
            <button className={section === 'headers' ? 'tab active' : 'tab'} onClick={() => setSection('headers')}>Headers</button>
            <button className={section === 'body' ? 'tab active' : 'tab'} onClick={() => setSection('body')}>Body</button>
          </div>
          <div className="scroll">
            {section === 'params' && <KeyValueTable label="Param" rows={req.params} onChange={(params) => change({ params, url: urlWithParams(req.url, params) })} />}
            {section === 'auth' && <AuthEditor auth={req.auth} onChange={(auth) => change({ auth })} />}
            {section === 'headers' && <KeyValueTable label="Header" rows={req.headers} onChange={(headers) => change({ headers })} />}
            {section === 'body' && (
              <div className="body">
                <div className="row">
                  <select aria-label="Gövde türü" value={req.body.type} onChange={(e) => {
                    const type = e.target.value as BodyType
                    // Dosya satırlarının urlencoded formda karşılığı yok.
                    const fields = type === 'form' ? req.body.fields.filter((f) => !f.file) : req.body.fields
                    change({ body: { ...req.body, type, fields }, ...(type === 'graphql' && req.method === 'GET' ? { method: 'POST' as const } : {}) })
                  }}>
                    <option value="none">Gövde yok</option><option value="json">JSON</option><option value="form">Form (urlencoded)</option><option value="multipart">Form + dosya (multipart)</option><option value="graphql">GraphQL</option><option value="text">Metin</option>
                  </select>
                  {req.body.type === 'json' && <button className="ghost" onClick={format}>Biçimlendir</button>}
                  {warning && <span className="warn">{warning}</span>}
                </div>
                {req.body.type === 'form' && <KeyValueTable label="Alan" rows={req.body.fields} onChange={(fields) => change({ body: { ...req.body, fields } })} />}
                {req.body.type === 'multipart' && <KeyValueTable label="Alan" rows={req.body.fields} pickFile={() => window.pingo.pickFile()}
                  onChange={(fields) => change({ body: { ...req.body, fields } })} />}
                {req.body.type === 'graphql' && <GraphqlEditor key={current.id} req={req} schema={current.schema}
                  onSchema={(schema) => patch(current.id, () => ({ schema }))} onChange={(body) => change({ body })} />}
                {(req.body.type === 'json' || req.body.type === 'text') && <CodeEditor key={current.id} label="Gövde" language={req.body.type} value={req.body.content}
                  onChange={(content) => { if (content !== req.body.content) change({ body: { ...req.body, content } }) }} />}
              </div>
            )}
          </div>
        </section>
        <ResponsePanel key={current.id} result={result} busy={!!busy} stream={stream} />
        </div>
      </main>

      {dialog?.type === 'env' && <EnvModal state={envs} onClose={() => setDialog(null)}
        onSave={(s) => guard(async () => { setDialog(null); setEnvs(await window.pingo.saveEnvs(s)) })} />}
      {dialog?.type === 'account' && account && <AccountModal account={account} folder={workspace?.root.split(/[\\/]/).pop() ?? ''}
        message={message} onChange={setAccount} onSync={() => sync()} onClose={() => setDialog(null)} />}
      {dialog?.type === 'conflicts' && <ConflictModal conflicts={dialog.items} onResolve={(keep) => resolveConflicts(dialog.items, keep)}
        onClose={() => setDialog(null)} />}
      {dialog?.type === 'sync-deletes' && (
        <Modal title="Dosyalar sunucudan da silinsin mi?" onClose={() => setDialog(null)}>
          <p>Bu klasörde {dialog.count} dosya artık yok. Devam edersen sunucudan ve diğer cihazlarından da silinecek. Git dalı değiştirdiysen vazgeç.</p>
          <div className="actions"><button onClick={() => setDialog(null)}>Vazgeç</button><button className="danger" onClick={() => sync(true)}>Sil ve eşitle</button></div>
        </Modal>
      )}
      {dialog?.type === 'curl' && (
        <Modal title="cURL içe aktar" onClose={() => setDialog(null)}>
          <textarea autoFocus className="curl" aria-label="cURL komutu" spellCheck={false} value={curl}
            placeholder="curl https://api.example.com/users -H 'Accept: application/json'" onChange={(e) => setCurl(e.target.value)} />
          {notice && <p className="error">{notice}</p>}
          <p className="hint">Komutu doğrudan URL alanına da yapıştırabilirsin.</p>
          <div className="actions"><button onClick={() => setDialog(null)}>Vazgeç</button><button className="primary" onClick={() => importCurl(curl)}>İçe aktar</button></div>
        </Modal>
      )}
      {dialog?.type === 'save' && (
        <Modal title="İsteği kaydet" onClose={() => setDialog(null)}>
          <form onSubmit={(e) => { e.preventDefault(); store(saved?.path ?? null, draft.folder, { ...req, name: draft.name.trim() }) }}>
            <label>Ad<input autoFocus required value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
            <label>Klasör (isteğe bağlı)<input list="folders" value={draft.folder} onChange={(e) => setDraft({ ...draft, folder: e.target.value })} /></label>
            <datalist id="folders">{folders.filter(Boolean).map((f) => <option key={f} value={f} />)}</datalist>
            <div className="actions"><button type="button" onClick={() => setDialog(null)}>Vazgeç</button><button className="primary">Kaydet</button></div>
          </form>
        </Modal>
      )}
      {dialog?.type === 'delete' && (
        <Modal title="İstek silinsin mi?" onClose={() => setDialog(null)}>
          <p>“{dialog.item.request.name}” çöp kutusuna taşınacak.</p>
          <div className="actions"><button onClick={() => setDialog(null)}>Vazgeç</button>
            <button className="danger" onClick={() => guard(async () => {
              const { item } = dialog
              setDialog(null)
              await window.pingo.deleteRequest(item.path)
              setTabs((list) => list.map((t) => (t.saved?.path === item.path ? { ...t, saved: null, dirty: true } : t)))
              setWorkspace(await window.pingo.loadWorkspace())
            })}>Sil</button></div>
        </Modal>
      )}
      {dialog?.type === 'close' && (
        <Modal title="Sekme kapatılsın mı?" onClose={() => setDialog(null)}>
          <p>“{tabTitle(dialog.tab)}” sekmesindeki kaydedilmemiş değişiklikler kaybolacak.</p>
          <div className="actions"><button onClick={() => setDialog(null)}>Geri dön</button><button className="danger" onClick={() => close(dialog.tab)}>Kaydetmeden kapat</button></div>
        </Modal>
      )}
    </div>
  )
}
