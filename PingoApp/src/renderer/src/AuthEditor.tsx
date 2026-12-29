import type { Auth } from '../../shared/types'

export function AuthEditor({ auth, onChange }: { auth: Auth; onChange(a: Auth): void }) {
  const field = (key: 'token' | 'username' | 'password', label: string, placeholder: string) => (
    <label>{label}<input value={auth[key]} placeholder={placeholder} spellCheck={false}
      type={key !== 'username' && !/^(\{\{.*)?$/.test(auth[key]) ? 'password' : 'text'}
      onChange={(e) => onChange({ ...auth, [key]: e.target.value })} /></label>
  )
  const literal = [auth.token, auth.password].some((v) => v && !v.includes('{{'))
  return (
    <div className="auth">
      <select aria-label="Kimlik doğrulama türü" value={auth.type} onChange={(e) => onChange({ ...auth, type: e.target.value as Auth['type'] })}>
        <option value="none">Kimlik doğrulama yok</option><option value="bearer">Bearer Token</option><option value="basic">Basic Auth</option>
      </select>
      {auth.type === 'bearer' && field('token', 'Token', '{{token}}')}
      {auth.type === 'basic' && <>{field('username', 'Kullanıcı adı', 'admin')}{field('password', 'Şifre', '{{sifre}}')}</>}
      {auth.type !== 'none' && literal && <p className="warn">Bu değer dosyaya düz metin kaydedilir. Ortamlar’da gizli değişken tanımlayıp {'{{ad}}'} olarak kullan.</p>}
    </div>
  )
}
