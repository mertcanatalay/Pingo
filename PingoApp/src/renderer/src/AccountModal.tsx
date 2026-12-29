import { useEffect, useState, type FormEvent } from 'react'
import type { AccountState, RemoteWorkspace } from '../../shared/types'
import { Modal } from './Modal'

interface Props {
  account: AccountState
  folder: string
  message(e: unknown): string
  onChange(a: AccountState): void
  onSync(): void
  onClose(): void
}

export function AccountModal({ account, folder, message, onChange, onSync, onClose }: Props) {
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [form, setForm] = useState({ server: account.server, email: '', password: '', name: '' })
  const [remote, setRemote] = useState<RemoteWorkspace[] | null>(null)
  const [target, setTarget] = useState('')
  const [newName, setNewName] = useState(folder)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError('')
    try { await fn() } catch (e) {
      setError(message(e))
      onChange(await window.pingo.account())
    } finally { setBusy(false) }
  }
  const signedIn = !!account.user, linked = !!account.link
  useEffect(() => {
    if (signedIn && !linked) run(async () => setRemote(await window.pingo.remoteWorkspaces()))
  }, [signedIn, linked])

  const signIn = (e: FormEvent) => {
    e.preventDefault()
    run(async () => {
      onChange(await window.pingo.signIn(form.server, form.email, form.password, mode === 'register' ? form.name : null))
      setForm((f) => ({ ...f, password: '' }))
    })
  }
  const field = (key: keyof typeof form, label: string, type = 'text') => (
    <label>{label}<input required type={type} value={form[key]} aria-describedby={key === 'server' ? 'server-help' : undefined} minLength={key === 'password' && mode === 'register' ? 10 : undefined}
      onChange={(e) => setForm({ ...form, [key]: e.target.value })} /></label>
  )
  return (
    <Modal title="Hesap ve eşitleme" onClose={onClose}>
      {!account.user ? (
        <form onSubmit={signIn}>
          <div className="modes">
            <button type="button" className={mode === 'login' ? 'active' : 'ghost'} onClick={() => setMode('login')}>Giriş</button>
            <button type="button" className={mode === 'register' ? 'active' : 'ghost'} onClick={() => setMode('register')}>Kayıt ol</button>
          </div>
          {field('server', 'Sunucu')}
          <p className="hint field-help" id="server-help">Hesabının ve eşitlenen isteklerinin saklandığı PingoApi adresi. API bu bilgisayarda çalışıyorsa değiştirme. Test edeceğin API’nin adresi değildir.</p>
          {mode === 'register' && field('name', 'Adın')}
          {field('email', 'E-posta', 'email')}
          {field('password', mode === 'register' ? 'Parola (en az 10 karakter)' : 'Parola', 'password')}
          {error && <p className="error" role="alert">{error}</p>}
          <p className="hint">Hesap isteğe bağlıdır; Pingo hesapsız da çalışır.</p>
          <div className="actions"><button type="button" onClick={onClose}>Vazgeç</button>
            <button className="primary" disabled={busy}>{mode === 'login' ? 'Giriş yap' : 'Hesap oluştur'}</button></div>
        </form>
      ) : (
        <>
          <p><strong>{account.user.name}</strong> <span className="hint">{account.user.email} · {account.server}</span></p>
          {account.link ? (
            <p>“{folder}” klasörü <strong>{account.link.name}</strong> koleksiyonuna bağlı.<br />
              <span className="hint">{account.link.lastSync ? `Son eşitleme: ${new Date(account.link.lastSync).toLocaleString('tr')}` : 'Henüz eşitlenmedi.'}</span></p>
          ) : (
            <form onSubmit={(e) => { e.preventDefault(); run(async () => onChange(await window.pingo.linkWorkspace(target || null, target ? remote!.find((w) => w.id === target)!.name : newName))) }}>
              <label>“{folder}” klasörünü bağla<select aria-label="Koleksiyon" value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="">Yeni koleksiyon oluştur</option>
                {remote?.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select></label>
              {!target && <label>Koleksiyon adı<input required maxLength={100} value={newName} onChange={(e) => setNewName(e.target.value)} /></label>}
              <button className="primary" disabled={busy || !remote}>Bağla</button>
            </form>
          )}
          {error && <p className="error" role="alert">{error}</p>}
          <p className="hint">Gizli değişkenlerin değeri sunucuya gönderilmez; her bilgisayarda ayrıca girilir. Header, URL veya gövdeye doğrudan yazılan token’lar ise istekle birlikte gider.</p>
          <div className="actions">
            <button className="ghost danger" disabled={busy} onClick={() => run(async () => onChange(await window.pingo.signOut()))}>Çıkış yap</button>
            {account.link && <button disabled={busy} onClick={() => run(async () => onChange(await window.pingo.unlinkWorkspace()))}>Bağı kaldır</button>}
            <span className="spacer" />
            <button onClick={onClose}>Kapat</button>
            {account.link && <button className="primary" disabled={busy} onClick={onSync}>Şimdi eşitle</button>}
          </div>
        </>
      )}
    </Modal>
  )
}
