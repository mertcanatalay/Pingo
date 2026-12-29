import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { normalizeRequest, slugify } from '../shared/core'
import { ENV_PATH, normalizeSynced } from '../shared/sync'
import type { ApiRequest, Environment, EnvState, HistoryEntry, SavedRequest, Workspace } from '../shared/types'

export interface Cipher { encrypt(s: string): string; decrypt(s: string): string }

const HISTORY_LIMIT = 500
const ENV_FILE = path.join('.pingo', 'environments.json')

export async function readJson<T>(file: string, fallback: T): Promise<T> {
  let raw: string
  try { raw = await fs.readFile(file, 'utf8') } catch (e: any) {
    if (e.code === 'ENOENT') return fallback
    throw e
  }
  try { return JSON.parse(raw) } catch { throw new Error(`${path.basename(file)} geçerli bir JSON değil`) }
}

/** Yarım yazılmış dosya kalmasın diye önce geçici dosyaya yazar. */
export async function writeJson(file: string, data: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${randomUUID()}.tmp`
  await fs.writeFile(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
  await fs.rename(tmp, file)
}

export const contentHash = (file: string, data: unknown) =>
  createHash('sha256').update(JSON.stringify(normalizeSynced(file, data))).digest('base64')

export interface SyncFile { data: unknown; hash: string }

export class Storage {
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private dataDir: string, private cipher: Cipher, private trash: (file: string) => Promise<void>) {}

  /** Aynı dosyaya eşzamanlı yazmaları sıraya koyar. */
  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn)
    this.queue = next.catch(() => {})
    return next
  }
  private data(name: string) { return path.join(this.dataDir, name) }
  private settings() {
    return readJson<{ workspace?: string; activeEnv?: Record<string, string | null> }>(this.data('settings.json'), {})
  }
  async root() { return (await this.settings()).workspace ?? this.data('koleksiyonlar') }

  private async resolve(relative: string, base?: string) {
    const root = base ?? await this.root()
    const full = path.resolve(root, relative)
    const rel = path.relative(root, full)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.startsWith('.') || !full.endsWith('.json')) {
      throw new Error('Geçersiz dosya yolu')
    }
    return full
  }

  setWorkspace(dir: string) {
    return this.locked(async () => writeJson(this.data('settings.json'), { ...(await this.settings()), workspace: dir }))
  }

  async loadWorkspace(base?: string): Promise<Workspace> {
    const root = base ?? await this.root()
    const requests: SavedRequest[] = []
    const errors: string[] = []
    const scan = async (folder: string) => {
      let entries
      try { entries = await fs.readdir(path.join(root, folder), { withFileTypes: true }) } catch (e: any) {
        if (e.code !== 'ENOENT') errors.push(`${folder || root}: okunamadı`)
        return
      }
      for (const e of entries.sort((a, b) => a.name.localeCompare(b.name, 'tr'))) {
        if (e.name.startsWith('.') || e.name === 'node_modules') continue
        const rel = path.join(folder, e.name)
        if (e.isDirectory() && !folder) await scan(rel)
        else if (e.isFile() && e.name.endsWith('.json')) {
          try {
            const raw = await readJson<any>(path.join(root, rel), null)
            // Klasördeki package.json gibi ilgisiz dosyaları atla.
            if (typeof raw?.url !== 'string' || typeof raw?.method !== 'string') continue
            requests.push({ path: rel, folder, request: normalizeRequest(raw) })
          } catch (err: any) { errors.push(`${rel}: ${err.message}`) }
        }
      }
    }
    await scan('')
    return { root, requests, errors }
  }

  saveRequest(oldPath: string | null, folder: string, input: ApiRequest): Promise<SavedRequest> {
    return this.locked(async () => {
      const request = normalizeRequest(input)
      if (!request.name.trim()) throw new Error('İstek adı boş olamaz')
      const root = await this.root()
      // Var olan klasör adı aynen korunur; yenisi dosya sistemine uygun hale getirilir.
      const trimmed = folder.trim()
      const exists = trimmed && !/[\\/]/.test(trimmed) && !trimmed.startsWith('.') &&
        (await fs.stat(path.join(root, trimmed)).then((s) => s.isDirectory(), () => false))
      const dir = !trimmed ? '' : exists ? trimmed : slugify(trimmed)
      const old = oldPath ? await this.resolve(oldPath) : null
      const slug = slugify(request.name)

      let rel = oldPath ?? ''
      const previous = old ? await readJson<any>(old, null).catch(() => null) : null
      if (!old || path.dirname(oldPath!) !== (dir || '.') || previous?.name !== request.name) {
        for (let i = 1; ; i++) {
          rel = path.join(dir, `${slug}${i > 1 ? `-${i}` : ''}.json`)
          const full = await this.resolve(rel)
          if (full === old || !(await fs.stat(full).then(() => true, () => false))) break
        }
      }
      const full = await this.resolve(rel)
      await writeJson(full, request)
      if (old && old !== full) await fs.rm(old, { force: true })
      return { path: rel, folder: dir, request }
    })
  }

  async deleteRequest(rel: string) { await this.trash(await this.resolve(rel)) }

  private secretKey(root: string, env: string, variable: string) { return `${root}|${env}|${variable}` }

  async loadEnvs(): Promise<EnvState> {
    const root = await this.root()
    const file = await readJson<{ environments?: Environment[] }>(path.join(root, ENV_FILE), {})
    const secrets = await readJson<Record<string, string>>(this.data('secrets.json'), {})
    const environments = (file.environments ?? []).map((e) => ({
      ...e,
      variables: (e.variables ?? []).map((v) => v.secret
        ? { ...v, value: '', hasSecret: Object.hasOwn(secrets, this.secretKey(root, e.id, v.id)) } : v)
    }))
    const active = (await this.settings()).activeEnv?.[root] ?? null
    return { environments, activeId: environments.some((e) => e.id === active) ? active : null }
  }

  async saveEnvs(state: EnvState): Promise<EnvState> {
    await this.locked(async () => {
      const root = await this.root()
      const secrets = await readJson<Record<string, string>>(this.data('secrets.json'), {})
      const kept: Record<string, string> = {}
      for (const [k, v] of Object.entries(secrets)) if (!k.startsWith(`${root}|`)) kept[k] = v
      const environments = state.environments.map((e) => ({
        id: e.id, name: e.name,
        variables: e.variables.filter((v) => v.key.trim()).map((v) => {
          const key = v.key.trim()
          if (!v.secret) return { id: v.id, key, value: v.value, secret: false }
          const k = this.secretKey(root, e.id, v.id)
          if (v.value) kept[k] = this.cipher.encrypt(v.value)
          else if (v.hasSecret && Object.hasOwn(secrets, k)) kept[k] = secrets[k]
          // Gizli değer koleksiyon klasörüne asla yazılmaz.
          return { id: v.id, key, value: '', secret: true }
        })
      }))
      await writeJson(this.data('secrets.json'), kept)
      const envFile = path.join(root, ENV_FILE)
      const current = await readJson<{ environments?: unknown }>(envFile, {})
      if (JSON.stringify(current.environments ?? []) !== JSON.stringify(environments)) await writeJson(envFile, { environments })
      const settings = await this.settings()
      await writeJson(this.data('settings.json'), { ...settings, activeEnv: { ...settings.activeEnv, [root]: state.activeId } })
    })
    return this.loadEnvs()
  }

  async activeVariables(): Promise<Record<string, string>> {
    const root = await this.root()
    const { environments, activeId } = await this.loadEnvs()
    const env = environments.find((e) => e.id === activeId)
    const secrets = await readJson<Record<string, string>>(this.data('secrets.json'), {})
    const vars: Record<string, string> = {}
    for (const v of env?.variables ?? []) {
      if (!v.secret) vars[v.key] = v.value
      else if (v.hasSecret) vars[v.key] = this.cipher.decrypt(secrets[this.secretKey(root, env!.id, v.id)])
    }
    return vars
  }

  async ensureRoot(root: string) { await fs.mkdir(root, { recursive: true }) }

  /** Eşitlenecek dosyalar; yollar her sistemde / ile yazılır. */
  async syncFiles(root: string): Promise<Map<string, SyncFile>> {
    // Klasör yoksa (çıkarılmış disk gibi) her şey silinmiş sanılmasın.
    if (!(await fs.stat(root).then((s) => s.isDirectory(), () => false))) throw new Error('Koleksiyon klasörü bulunamadı.')
    const files = new Map<string, SyncFile>()
    const add = (file: string, raw: unknown) => files.set(file, { data: normalizeSynced(file, raw), hash: contentHash(file, raw) })
    for (const r of (await this.loadWorkspace(root)).requests) add(r.path.split(path.sep).join('/'), r.request)
    const env = await readJson<unknown>(path.join(root, ENV_FILE), null)
    if (env) add(ENV_PATH, env)
    return files
  }

  /** Diskte gerçekten olmayanlar; bozuk ama duran dosya silinmiş sayılmaz. */
  async missing(root: string, files: string[]): Promise<string[]> {
    const gone = await Promise.all(files.map((f) => fs.stat(path.join(root, f)).then(() => false, (e) => e.code === 'ENOENT')))
    return files.filter((_, i) => gone[i])
  }

  /** Dosya hâlâ beklenen hâldeyse sunucudakiyle değiştirir; bu sırada düzenlenmişse dokunmaz. */
  applyRemote(root: string, file: string, data: unknown, expected: string | null): Promise<boolean> {
    return this.locked(async () => {
      const full = file === ENV_PATH ? path.join(root, ENV_FILE) : await this.resolve(file, root)
      const exists = await fs.stat(full).then(() => true, () => false)
      const current = exists ? await readJson<unknown>(full, null).then((raw) => contentHash(file, raw), () => 'okunamadı') : null
      if (current !== expected) return false
      if (data !== null) await writeJson(full, normalizeSynced(file, data))
      else if (exists) await this.trash(full)
      return true
    })
  }

  /** Kullanıcının dosya penceresinden seçtiği yollar. */
  approvedFiles() { return readJson<string[]>(this.data('approved-files.json'), []) }
  approveFile(file: string) {
    return this.locked(async () =>
      writeJson(this.data('approved-files.json'), [file, ...(await this.approvedFiles()).filter((f) => f !== file)].slice(0, 1000)))
  }

  loadHistory() { return readJson<HistoryEntry[]>(this.data('history.json'), []) }
  addHistory(entry: HistoryEntry) {
    return this.locked(async () =>
      writeJson(this.data('history.json'), [entry, ...(await this.loadHistory())].slice(0, HISTORY_LIMIT)))
  }
  clearHistory() { return this.locked(() => writeJson(this.data('history.json'), [])) }
}
