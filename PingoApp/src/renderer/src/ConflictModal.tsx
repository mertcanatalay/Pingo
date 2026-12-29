import { useState } from 'react'
import type { SyncConflict } from '../../shared/types'
import { Modal } from './Modal'

const lines = (data: unknown) => (data === null ? ['Silinmiş'] : JSON.stringify(data, null, 2).split('\n'))
const bare = (line: string) => line.replace(/,$/, '')

/** Karşı tarafta bulunmayan satırları vurgular. */
function Side({ data, other }: { data: unknown; other: unknown }) {
  const known = new Set(lines(other).map(bare))
  return <pre>{lines(data).map((l, i) => <div key={i} className={known.has(bare(l)) ? '' : 'diff'}>{l}</div>)}</pre>
}

interface Props { conflicts: SyncConflict[]; onResolve(keep: ('local' | 'remote')[]): void; onClose(): void }

export function ConflictModal({ conflicts, onResolve, onClose }: Props) {
  const [picks, setPicks] = useState<('local' | 'remote')[]>([])
  const c = conflicts[picks.length]
  const pick = (keep: 'local' | 'remote') => {
    const next = [...picks, keep]
    if (next.length === conflicts.length) onResolve(next)
    else setPicks(next)
  }
  return (
    <Modal title={`Çakışma (${picks.length + 1}/${conflicts.length})`} onClose={onClose}>
      <p><strong>{c.path}</strong> hem burada hem başka bir cihazda değişmiş. Hangisi kalsın?</p>
      <div className="conflict">
        <div><small>Bu bilgisayar</small><Side data={c.local} other={c.remote} /><button onClick={() => pick('local')}>Benimki kalsın</button></div>
        <div><small>Sunucu</small><Side data={c.remote} other={c.local} /><button onClick={() => pick('remote')}>Sunucudakini al</button></div>
      </div>
      <div className="actions"><button className="ghost" onClick={onClose}>Sonra karar ver</button></div>
    </Modal>
  )
}
