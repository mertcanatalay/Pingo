import type { ApiRequest } from '../../shared/types'

interface Item { id: string; req: ApiRequest; dirty: boolean; busy: string | null }
interface Props { tabs: Item[]; activeId: string; onSelect(id: string): void; onClose(id: string): void; onNew(): void }

export const tabTitle = (t: Item) => t.req.name || t.req.url || 'Yeni istek'

export function TabStrip({ tabs, activeId, onSelect, onClose, onNew }: Props) {
  return (
    <nav className="tabs" aria-label="İstek sekmeleri">
      {tabs.map((t) => (
        <div key={t.id} className={`req-tab ${t.id === activeId ? 'active' : ''}`}
          ref={(el) => { if (el && t.id === activeId) el.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }}
          onAuxClick={(e) => { if (e.button === 1) onClose(t.id) }}>
          <button className="open" aria-current={t.id === activeId} title={tabTitle(t)} onClick={() => onSelect(t.id)}>
            <b className={`m-${t.req.method}`}>{t.req.method}</b><span>{tabTitle(t)}</span>{t.busy ? <i>…</i> : t.dirty && <i title="Kaydedilmedi">•</i>}
          </button>
          <button className="ghost" aria-label={`${tabTitle(t)} sekmesini kapat`} onClick={() => onClose(t.id)}>×</button>
        </div>
      ))}
      <button className="ghost" aria-label="Yeni sekme" onClick={onNew}>+</button>
    </nav>
  )
}
