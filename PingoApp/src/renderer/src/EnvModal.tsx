import { useState } from 'react'
import type { Environment, EnvState, Variable } from '../../shared/types'
import { Modal } from './Modal'

const newVar = (): Variable => ({ id: crypto.randomUUID(), key: '', value: '', secret: false })
const newEnv = (): Environment => ({ id: crypto.randomUUID(), name: 'Yeni ortam', variables: [newVar()] })

interface Props { state: EnvState; onSave(s: EnvState): Promise<void>; onClose(): void }

export function EnvModal({ state, onSave, onClose }: Props) {
  const [envs, setEnvs] = useState(() => (state.environments.length ? state.environments : [newEnv()]))
  const [selected, setSelected] = useState(state.activeId ?? envs[0].id)
  const env = envs.find((e) => e.id === selected)
  const patch = (p: Partial<Environment>) => setEnvs(envs.map((e) => (e.id === selected ? { ...e, ...p } : e)))
  const patchVar = (id: string, p: Partial<Variable>) =>
    patch({ variables: env!.variables.map((v) => (v.id === id ? { ...v, ...p } : v)) })
  const save = () => onSave({
    environments: envs,
    activeId: envs.some((e) => e.id === state.activeId) ? state.activeId : (env?.id ?? null)
  })
  return (
    <Modal title="Ortamlar" onClose={onClose}>
      <div className="env">
        <div className="env-list">
          {envs.map((e) => (
            <button key={e.id} className={e.id === selected ? 'active' : 'ghost'} onClick={() => setSelected(e.id)}>{e.name || '(adsız)'}</button>
          ))}
          <button className="ghost" onClick={() => { const e = newEnv(); setEnvs([...envs, e]); setSelected(e.id) }}>+ Ortam</button>
        </div>
        {env ? (
          <div className="env-body">
            <div className="row">
              <input aria-label="Ortam adı" value={env.name} onChange={(e) => patch({ name: e.target.value })} />
              <button className="ghost danger" onClick={() => {
                const rest = envs.filter((e) => e.id !== env.id)
                setEnvs(rest); setSelected(rest[0]?.id ?? '')
              }}>Ortamı sil</button>
            </div>
            {env.variables.map((v) => (
              <div className="row" key={v.id}>
                <input aria-label="Değişken adı" placeholder="baseUrl" value={v.key} onChange={(e) => patchVar(v.id, { key: e.target.value })} />
                <input aria-label="Değişken değeri" type={v.secret ? 'password' : 'text'} value={v.value}
                  placeholder={v.secret && v.hasSecret ? '•••••• (kayıtlı)' : 'Değer'}
                  onChange={(e) => patchVar(v.id, { value: e.target.value })} />
                <label><input type="checkbox" checked={v.secret}
                  onChange={(e) => patchVar(v.id, { secret: e.target.checked, hasSecret: false })} /> Gizli</label>
                <button className="ghost" aria-label="Değişkeni sil"
                  onClick={() => patch({ variables: env.variables.filter((x) => x.id !== v.id) })}>×</button>
              </div>
            ))}
            <button className="ghost" onClick={() => patch({ variables: [...env.variables, newVar()] })}>+ Değişken</button>
            <p className="hint">Kullanım: {'{{baseUrl}}'}. Gizli değerler bu bilgisayarda şifreli saklanır, koleksiyon klasörüne yazılmaz.</p>
          </div>
        ) : <p className="hint">Ortam yok.</p>}
      </div>
      <div className="actions"><button onClick={onClose}>Vazgeç</button><button className="primary" onClick={save}>Kaydet</button></div>
    </Modal>
  )
}
