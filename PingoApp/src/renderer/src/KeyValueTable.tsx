import type { KeyValue } from '../../shared/types'

interface Props {
  label: string
  rows: KeyValue[]
  onChange(rows: KeyValue[]): void
  /** Verilirse satırlar dosya da olabilir (multipart). */
  pickFile?(): Promise<string | null>
}

/** Sondaki boş satıra yazınca yeni satır eklenir. */
export function KeyValueTable({ label, rows, onChange, pickFile }: Props) {
  const shown: KeyValue[] = [...rows, { key: '', value: '', enabled: true }]
  const update = (i: number, patch: Partial<KeyValue>) =>
    onChange(i === rows.length ? [...rows, { ...shown[i], ...patch }] : rows.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const choose = async (i: number) => {
    const file = await pickFile!()
    if (file) update(i, { value: file })
  }
  return (
    <div className={`kv ${pickFile ? 'files' : ''}`}>
      {shown.map((r, i) => (
        <div className={`kv-row ${r.enabled ? '' : 'off'}`} key={i}>
          <input type="checkbox" aria-label={`${label} ${i + 1} etkin`} checked={r.enabled} disabled={i === rows.length}
            onChange={(e) => update(i, { enabled: e.target.checked })} />
          <input aria-label={`${label} ${i + 1} ad`} placeholder="Ad" value={r.key} onChange={(e) => update(i, { key: e.target.value })} />
          {pickFile && (
            <select aria-label={`${label} ${i + 1} tür`} value={r.file ? 'file' : 'text'}
              onChange={(e) => update(i, { file: e.target.value === 'file' || undefined, value: '' })}>
              <option value="text">Metin</option><option value="file">Dosya</option>
            </select>
          )}
          {r.file && pickFile
            ? <button className="file" aria-label={`${label} ${i + 1} dosya seç`} title={r.value} onClick={() => choose(i)}>{r.value.split(/[\\/]/).pop() || 'Dosya seç…'}</button>
            : <input aria-label={`${label} ${i + 1} değer`} placeholder="Değer" value={r.value} onChange={(e) => update(i, { value: e.target.value })} />}
          <button className="ghost" aria-label={`${label} ${i + 1} sil`} disabled={i === rows.length}
            onClick={() => onChange(rows.filter((_, j) => j !== i))}>×</button>
        </div>
      ))}
    </div>
  )
}
