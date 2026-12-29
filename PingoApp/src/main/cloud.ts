import { fetch } from 'undici'
import path from 'node:path'
import type { AccountState, RemoteWorkspace, SyncConflict, SyncResult } from '../shared/types'
import { withScheme } from '../shared/core'
import { normalizeSynced } from '../shared/sync'
import { describeError } from './http'
import { agent, isLoopback } from './net'
import { contentHash, readJson, writeJson, type Cipher, type Storage } from './storage'

/** Son eşitlemede sunucuyla aynı olduğu bilinen hâl. hash null: iki tarafta da yok. */
interface Base { version: number; hash: string | null }
interface Link { server: string; userId: string; workspaceId: string; name: string; revision: number; files: Record<string, Base>; lastSync?: number }
interface State { server?: string; user?: { id: string; email: string; name: string }; token?: string; links?: Record<string, Link> }
interface RemoteItem { path: string; version: number; data: unknown }

const BATCH_ITEMS = 200
const BATCH_BYTES = 4 * 1024 * 1024

export function serverUrl(input: string): string {
  const raw = withScheme(input).replace(/\/+$/, '')
  if (!URL.canParse(raw)) throw new Error('Sunucu adresi geçerli değil.')
  const url = new URL(raw)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(url.hostname))) {
    throw new Error('Parolan açık gitmesin diye sunucu adresi https:// olmalı (localhost hariç).')
  }
  return raw
}

export class Cloud {
  private busy = false
  /** Kullanıcının kararını bekleyenler; uygulama kapanırsa sonraki eşitlemede yeniden bulunur. */
  private conflicts = new Map<string, SyncConflict & { root: string; version: number; localHash: string | null }>()

  constructor(private dataDir: string, private cipher: Cipher, private storage: Storage) {}

  private file() { return path.join(this.dataDir, 'cloud.json') }
  private load() { return readJson<State>(this.file(), {}) }
  private save(s: State) { return writeJson(this.file(), s) }

  private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (this.busy) throw new Error('Başka bir hesap işlemi sürüyor.')
    this.busy = true
    try { return await fn() } finally { this.busy = false }
  }

  private async call(state: State, method: string, route: string, body?: unknown): Promise<any> {
    let res, content
    try {
      res = await fetch(state.server + route, {
        method, dispatcher: agent, signal: AbortSignal.timeout(30_000),
        // Token veya parola başka bir adrese yönlendirilmesin.
        redirect: 'error',
        headers: {
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(state.token ? { authorization: `Bearer ${this.cipher.decrypt(state.token)}` } : {})
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      })
      content = await res.text()
    } catch (e: any) { throw new Error(`Pingo sunucusuna ulaşılamadı: ${describeError(e?.cause ?? e)}`) }
    let json: any = null
    try { json = content ? JSON.parse(content) : null } catch { /* aşağıda ele alınır */ }
    if (res.ok && (json || !content)) return json
    if (res.status === 401 && state.token) {
      delete state.token
      delete state.user
      await this.save(state)
      throw new Error('Oturumun sona ermiş, yeniden giriş yap.')
    }
    throw new Error(json?.error?.message ?? `Bu adres bir Pingo sunucusu gibi yanıt vermedi (${res.status}).`)
  }

  private link(state: State, root: string): Link | null {
    const link = state.links?.[root]
    return link && link.server === state.server && link.userId === state.user?.id ? link : null
  }

  async account(): Promise<AccountState> {
    const state = await this.load()
    const link = state.token ? this.link(state, await this.storage.root()) : null
    return {
      server: state.server ?? 'http://127.0.0.1:4000',
      user: state.token && state.user ? { email: state.user.email, name: state.user.name } : null,
      link: link ? { name: link.name, lastSync: link.lastSync ?? null } : null
    }
  }

  signIn(server: string, email: string, password: string, name: string | null) {
    return this.exclusive(async () => {
      const state = await this.load()
      const next: State = { server: serverUrl(server), links: state.links }
      const r = name === null
        ? await this.call(next, 'POST', '/auth/login', { email, password })
        : await this.call(next, 'POST', '/auth/register', { email, password, name })
      if (typeof r?.token !== 'string' || typeof r?.user?.id !== 'string') throw new Error('Bu adres bir Pingo sunucusu gibi yanıt vermedi.')
      await this.save({ ...next, user: r.user, token: this.cipher.encrypt(r.token) })
      return this.account()
    })
  }

  signOut() {
    return this.exclusive(async () => {
      const state = await this.load()
      // Sunucuya ulaşılamasa da bu bilgisayardaki oturum kapanır.
      if (state.token) await this.call(state, 'POST', '/auth/logout').catch(() => {})
      delete state.token
      delete state.user
      this.conflicts.clear()
      await this.save(state)
      return this.account()
    })
  }

  private async signedIn() {
    const state = await this.load()
    if (!state.token || !state.user) throw new Error('Önce giriş yap.')
    return state as State & { user: NonNullable<State['user']> }
  }

  async workspaces(): Promise<RemoteWorkspace[]> {
    return (await this.call(await this.signedIn(), 'GET', '/workspaces')).workspaces
  }

  /** id null ise sunucuda yeni bir koleksiyon açar. */
  linkWorkspace(id: string | null, name: string) {
    return this.exclusive(async () => {
      const state = await this.signedIn()
      const workspace = id ? { id, name } : (await this.call(state, 'POST', '/workspaces', { name })).workspace
      const root = await this.storage.root()
      await this.storage.ensureRoot(root)
      state.links = {
        ...state.links,
        [root]: { server: state.server!, userId: state.user.id, workspaceId: workspace.id, name: workspace.name, revision: 0, files: {} }
      }
      this.conflicts.clear()
      await this.save(state)
      return this.account()
    })
  }

  /** Yalnızca bağı kaldırır; iki taraftaki dosyalar da kalır. */
  unlinkWorkspace() {
    return this.exclusive(async () => {
      const state = await this.load()
      delete state.links?.[await this.storage.root()]
      this.conflicts.clear()
      await this.save(state)
      return this.account()
    })
  }

  sync(confirmDeletes: boolean): Promise<SyncResult> {
    return this.exclusive(async () => {
      const state = await this.signedIn()
      const root = await this.storage.root()
      const link = this.link(state, root)
      if (!link) throw new Error('Bu klasör bir koleksiyona bağlı değil.')
      const route = `/workspaces/${link.workspaceId}/changes`
      this.conflicts.clear()

      const before = await this.storage.syncFiles(root)
      const deleted = await this.storage.missing(root, Object.keys(link.files).filter((p) => link.files[p].hash && !before.has(p)))
      const known = Object.values(link.files).filter((f) => f.hash).length
      // Git dalı değiştirmek gibi bir işlem, sunucudaki koleksiyonu sessizce boşaltmasın.
      if (!confirmDeletes && deleted.length >= 3 && deleted.length > known / 2) {
        return { pulled: 0, pushed: 0, conflicts: [], confirmDeletes: deleted.length }
      }

      // 1) Sunucudaki değişiklikleri, burada dokunulmamış dosyalara uygula.
      const remote: { revision: number; items: RemoteItem[] } = await this.call(state, 'GET', `${route}?since=${link.revision}`)
      let pulled = 0, complete = true
      for (const item of remote.items) {
        const hash = item.data === null ? null : contentHash(item.path, item.data)
        const local = before.get(item.path)?.hash ?? null
        const base = link.files[item.path]?.hash ?? null
        // İki tarafta da değişmişse gönderim adımında çakışma olarak döner.
        if (local !== hash && local !== base) continue
        if (local !== hash) {
          if (!(await this.storage.applyRemote(root, item.path, item.data, local))) { complete = false; continue }
          pulled++
        }
        link.files[item.path] = { version: item.version, hash }
      }
      if (complete) link.revision = remote.revision
      await this.save(state)

      // 2) Buradaki değişiklikleri gönder.
      const now = await this.storage.syncFiles(root)
      const changes: { path: string; baseVersion: number; data: unknown }[] = []
      for (const [p, f] of now) {
        if (f.hash !== (link.files[p]?.hash ?? null)) changes.push({ path: p, baseVersion: link.files[p]?.version ?? 0, data: f.data })
      }
      for (const p of deleted) if (!now.has(p) && link.files[p].hash) changes.push({ path: p, baseVersion: link.files[p].version, data: null })

      let pushed = 0
      while (changes.length) {
        const batch = [changes.shift()!]
        let bytes = JSON.stringify(batch[0]).length
        while (changes.length && batch.length < BATCH_ITEMS && (bytes += JSON.stringify(changes[0]).length) < BATCH_BYTES) batch.push(changes.shift()!)
        const r: { revision: number; applied: { path: string; version: number }[]; conflicts: RemoteItem[] } =
          await this.call(state, 'POST', route, { changes: batch })
        const sent = new Map(batch.map((c) => [c.path, c.data === null ? null : now.get(c.path)!.hash]))
        for (const a of r.applied) link.files[a.path] = { version: a.version, hash: sent.get(a.path)! }
        // Arada başka bir cihaz yazdıysa revizyonu ilerletme; onun değişikliği sonraki çekmede gelsin.
        if (complete && r.revision === link.revision + 1) link.revision = r.revision
        for (const c of r.conflicts) {
          this.conflicts.set(c.path, {
            root, path: c.path, version: c.version, localHash: sent.get(c.path)!, local: now.get(c.path)?.data ?? null,
            // PostgreSQL alan sırasını korumaz; iki taraf yan yana karşılaştırılabilsin.
            remote: c.data === null ? null : normalizeSynced(c.path, c.data)
          })
        }
        pushed += r.applied.length
        await this.save(state)
      }
      link.lastSync = Date.now()
      await this.save(state)
      return { pulled, pushed, conflicts: [...this.conflicts.values()].map(({ path, local, remote }) => ({ path, local, remote })) }
    })
  }

  /** Karar yalnızca bu bilgisayarda uygulanır; ardından yeniden eşitlemek gerekir. */
  resolveConflict(file: string, keep: 'local' | 'remote') {
    return this.exclusive(async () => {
      const c = this.conflicts.get(file)
      const state = await this.signedIn()
      const link = c && this.link(state, c.root)
      if (!c || !link) throw new Error('Bu çakışma artık geçerli değil, yeniden eşitle.')
      if (keep === 'remote' && !(await this.storage.applyRemote(c.root, c.path, c.remote, c.localHash))) {
        throw new Error('Dosya bu sırada değişmiş, yeniden eşitle.')
      }
      link.files[c.path] = { version: c.version, hash: c.remote === null ? null : contentHash(c.path, c.remote) }
      this.conflicts.delete(file)
      await this.save(state)
    })
  }
}
