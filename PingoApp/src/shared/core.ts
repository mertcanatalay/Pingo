import { METHODS, type ApiRequest, type Auth, type KeyValue, type Method } from './types'

export const noAuth = (): Auth => ({ type: 'none', token: '', username: '', password: '' })

export const emptyRequest = (): ApiRequest => ({
  name: '', method: 'GET', url: '', params: [], headers: [], auth: noAuth(), body: { type: 'none', content: '', fields: [] }
})

const text = (v: unknown) => (typeof v === 'string' ? v : '')
const rows = (v: unknown): KeyValue[] =>
  Array.isArray(v)
    ? v.filter((r) => r && typeof r === 'object')
        .map((r) => ({ key: text(r.key), value: text(r.value), enabled: r.enabled !== false, ...(r.file === true ? { file: true } : {}) }))
    : []

/** Diskten gelen (elle düzenlenmiş olabilecek) veriyi güvenli biçime getirir. */
export function normalizeRequest(input: unknown): ApiRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('İstek bir JSON nesnesi olmalı')
  const r = input as Record<string, any>
  const type = r.body?.type
  const auth = r.auth?.type
  return {
    name: text(r.name),
    method: METHODS.includes(r.method) ? (r.method as Method) : 'GET',
    url: text(r.url),
    params: rows(r.params),
    headers: rows(r.headers),
    auth: {
      type: auth === 'bearer' || auth === 'basic' ? auth : 'none',
      token: text(r.auth?.token), username: text(r.auth?.username), password: text(r.auth?.password)
    },
    body: { type: ['json', 'text', 'form', 'multipart', 'graphql'].includes(type) ? type : 'none', content: text(r.body?.content), fields: rows(r.body?.fields),
      ...(text(r.body?.variables) ? { variables: r.body.variables } : {}),
      ...(text(r.body?.operationName) ? { operationName: r.body.operationName } : {}) }
  }
}

/** {{ad}} ifadelerini çözer; değişkenler birbirine başvurabilir. */
export function resolveVariables(input: string, vars: Record<string, string>) {
  const missing = new Set<string>()
  const walk = (s: string, seen: string[]): string =>
    s.replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (whole, name: string) => {
      if (!Object.hasOwn(vars, name) || seen.includes(name)) {
        missing.add(name)
        return whole
      }
      return walk(vars[name], [...seen, name])
    })
  return { value: walk(input, []), missing: [...missing] }
}

export function authHeader(auth: Auth, resolve: (s: string) => string): string | null {
  if (auth.type === 'bearer') return `Bearer ${resolve(auth.token).trim()}`
  if (auth.type === 'basic') {
    const bytes = new TextEncoder().encode(`${resolve(auth.username)}:${resolve(auth.password)}`)
    return `Basic ${btoa(String.fromCharCode(...bytes))}`
  }
  return null
}

const decode = (s: string) => {
  try { return decodeURIComponent(s) } catch { return s }
}
const encodeValue = (s: string) => s.replace(/[%&#+]/g, encodeURIComponent)
const encodeKey = (s: string) => encodeValue(s).replace(/=/g, '%3D')

function splitUrl(url: string) {
  const h = url.indexOf('#')
  const hash = h < 0 ? '' : url.slice(h)
  const rest = h < 0 ? url : url.slice(0, h)
  const q = rest.indexOf('?')
  return { base: q < 0 ? rest : rest.slice(0, q), query: q < 0 ? '' : rest.slice(q + 1), hash }
}

export function paramsFromUrl(url: string, previous: KeyValue[] = []): KeyValue[] {
  const active = splitUrl(url).query.split('&').filter(Boolean).map((part) => {
    const i = part.indexOf('=')
    return { key: decode(i < 0 ? part : part.slice(0, i)), value: i < 0 ? '' : decode(part.slice(i + 1)), enabled: true }
  })
  return [...active, ...previous.filter((p) => !p.enabled)]
}

export function urlWithParams(url: string, params: KeyValue[]): string {
  const { base, hash } = splitUrl(url)
  const query = params.filter((p) => p.enabled && p.key)
    .map((p) => `${encodeKey(p.key)}=${encodeValue(p.value)}`).join('&')
  return base + (query ? `?${query}` : '') + hash
}

export function withScheme(url: string): string {
  const u = url.trim()
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(u)) return u
  return (/^(localhost|127\.|\[::1\])/i.test(u) ? 'http://' : 'https://') + u
}

export function slugify(name: string): string {
  return name.replace(/ı/g, 'i').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'istek'
}

export type TokenKind = 'key' | 'string' | 'number' | 'literal' | 'plain'
export function tokenizeJson(json: string): { kind: TokenKind; text: string }[] {
  const out: { kind: TokenKind; text: string }[] = []
  const re = /("(?:\\.|[^"\\])*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b/g
  let last = 0
  for (const m of json.matchAll(re)) {
    if (m.index > last) out.push({ kind: 'plain', text: json.slice(last, m.index) })
    if (m[1]) {
      out.push({ kind: m[2] ? 'key' : 'string', text: m[1] })
      if (m[2]) out.push({ kind: 'plain', text: m[2] })
    } else out.push({ kind: m[3] ? 'number' : 'literal', text: m[0] })
    last = m.index + m[0].length
  }
  if (last < json.length) out.push({ kind: 'plain', text: json.slice(last) })
  return out
}

/** JSON.stringify büyük sayıları yuvarladığı için yalnızca boşlukları düzenler. */
export function prettyJson(src: string): string {
  let out = '', depth = 0
  const nl = () => '\n' + '  '.repeat(depth)
  for (const m of src.matchAll(/"(?:\\.|[^"\\])*"|[{}[\],:]|[^\s{}[\],:"]+/g)) {
    const t = m[0]
    if (t === '{' || t === '[') { depth++; out += t + nl() }
    else if (t === '}' || t === ']') {
      depth--
      out = /[{[]\s*$/.test(out.slice(-2 * depth - 6)) ? out.trimEnd() + t : out + nl() + t
    } else if (t === ',') out += t + nl()
    else out += t === ':' ? ': ' : t
  }
  return out
}
