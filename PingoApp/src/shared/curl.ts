import { authHeader, emptyRequest, paramsFromUrl } from './core'
import { graphqlFromJson, graphqlPayload } from './graphql'
import { METHODS, type ApiRequest, type KeyValue, type Method } from './types'

/** POSIX kabuk kurallarına göre (tek/çift tırnak, $'…', satır sonu \) sözcüklere ayırır. */
export function shellSplit(input: string): string[] {
  const words: string[] = []
  let word: string | null = null
  const src = input.replace(/\r\n/g, '\n')
  const ansi: Record<string, string> = { n: '\n', r: '\r', t: '\t', '0': '\0' }
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (c === '\\') {
      const next = src[++i]
      if (next !== '\n' && next !== undefined) word = (word ?? '') + next
    } else if (c === "'") {
      const end = src.indexOf("'", i + 1)
      if (end < 0) throw new Error('cURL komutunda kapanmamış tırnak var')
      word = (word ?? '') + src.slice(i + 1, end)
      i = end
    } else if (c === '"' || (c === '$' && src[i + 1] === "'")) {
      const quote = c === '"' ? '"' : "'"
      if (c === '$') i++
      word ??= ''
      for (i++; src[i] !== quote; i++) {
        if (i >= src.length) throw new Error('cURL komutunda kapanmamış tırnak var')
        if (src[i] !== '\\') { word += src[i]; continue }
        const e = src[++i]
        if (quote === '"') word += e === '\n' ? '' : '"\\$`'.includes(e) ? e : '\\' + e
        else if (e === 'u') { word += String.fromCharCode(parseInt(src.slice(i + 1, i + 5), 16)); i += 4 }
        else word += ansi[e] ?? e
      }
    } else if (/\s/.test(c)) {
      if (word !== null) { words.push(word); word = null }
    } else if (word === null && (c === '|' || c === ';' || c === '&' || c === '>')) break
    else word = (word ?? '') + c
  }
  if (word !== null) words.push(word)
  return words
}

const SHORT_WITH_VALUE = 'XHdFuAebomxcwEKTrCDPQtUyYz'
const LONG_WITH_VALUE = new Set([
  'request', 'header', 'data', 'data-raw', 'data-binary', 'data-ascii', 'data-urlencode', 'json', 'form', 'form-string', 'user',
  'user-agent', 'referer', 'cookie', 'url', 'output', 'max-time', 'connect-timeout', 'proxy', 'cert', 'key', 'cacert', 'write-out',
  'cookie-jar', 'retry', 'config', 'resolve', 'max-redirs', 'upload-file', 'oauth2-bearer'
])
const ALIAS: Record<string, string> = {
  X: 'request', H: 'header', d: 'data', F: 'form', u: 'user', A: 'user-agent', e: 'referer', b: 'cookie',
  G: 'get', I: 'head', k: 'insecure', T: 'upload-file'
}
const IGNORED = new Set(['location', 'compressed', 'silent', 'show-error', 'include', 'verbose', 'fail', 'globoff', 'http1.1', 'http2',
  'L', 's', 'S', 'i', 'v', 'f', 'g', 'o', 'output', 'max-time', 'm', 'connect-timeout', 'w', 'write-out', 'retry'])

function parseForm(data: string): KeyValue[] | null {
  const parts = data.split('&')
  if (!parts.every((p) => /^[^=\s]+=/.test(p))) return null
  return [...new URLSearchParams(data)].map(([key, value]) => ({ key, value, enabled: true }))
}

function parsePart(input: string, literal: boolean, warnings: string[]): KeyValue {
  const i = input.indexOf('=')
  const key = i < 0 ? input : input.slice(0, i)
  let value = i < 0 ? '' : input.slice(i + 1)
  if (literal) return { key, value, enabled: true }
  const file = value.startsWith('@')
  if (file) value = value.slice(1)
  else if (value.startsWith('<')) warnings.push(`Dosyadan metin alanı desteklenmiyor: ${key}`)
  const quoted = /^"((?:\\.|[^"\\])*)"/.exec(value)
  // ;type= ve ;filename= ekleri atılır; tür dosya uzantısından belirlenir.
  value = quoted ? quoted[1].replace(/\\(["\\])/g, '$1') : value.replace(/;(type|filename|headers|encoder)=.*$/, '')
  if (file) warnings.push(`"${value.split(/[\\/]/).pop()}" dosyasını Body sekmesinden yeniden seç`)
  return { key, value, enabled: true, ...(file ? { file: true } : {}) }
}

export const isCurl = (s: string) => /^\s*curl(\.exe)?\s/i.test(s)

export function parseCurl(input: string): { request: ApiRequest; warnings: string[] } {
  if (!isCurl(input)) throw new Error('Komut "curl" ile başlamalı')
  const words = shellSplit(input).slice(1)
  const warnings: string[] = []
  const req = emptyRequest()
  const data: string[] = []
  const parts: KeyValue[] = []
  let method = '', get = false, head = false, json = false

  const apply = (name: string, value: string) => {
    if (name === 'request') method = value.toUpperCase()
    else if (name === 'url') req.url ||= value
    else if (name === 'header') {
      const i = value.indexOf(':')
      if (i > 0) req.headers.push({ key: value.slice(0, i).trim(), value: value.slice(i + 1).trim(), enabled: true })
    } else if (name === 'data-urlencode') {
      const i = value.indexOf('=')
      data.push(i < 0 ? encodeURIComponent(value) : (i ? value.slice(0, i + 1) : '') + encodeURIComponent(value.slice(i + 1)))
    } else if (name.startsWith('data') || name === 'json') {
      if (value.startsWith('@') && name !== 'data-raw') warnings.push(`Dosyadan gövde desteklenmiyor: ${value}`)
      else data.push(value)
      if (name === 'json') json = true
    } else if (name === 'user') {
      const i = value.indexOf(':')
      req.auth = { type: 'basic', token: '', username: i < 0 ? value : value.slice(0, i), password: i < 0 ? '' : value.slice(i + 1) }
    } else if (name === 'oauth2-bearer') req.auth = { type: 'bearer', token: value, username: '', password: '' }
    else if (name === 'user-agent') req.headers.push({ key: 'User-Agent', value, enabled: true })
    else if (name === 'referer') req.headers.push({ key: 'Referer', value, enabled: true })
    else if (name === 'cookie') {
      if (value.includes('=')) req.headers.push({ key: 'Cookie', value, enabled: true })
      else warnings.push('Cookie dosyası desteklenmiyor')
    } else if (name === 'get') get = true
    else if (name === 'head') head = true
    else if (name === 'insecure') warnings.push('-k yok sayıldı; kendinden imzalı sertifika yalnızca localhost için kabul edilir')
    else if (name === 'form' || name === 'form-string') parts.push(parsePart(value, name === 'form-string', warnings))
    else if (!IGNORED.has(name)) warnings.push(`Desteklenmeyen seçenek: ${name.length > 1 ? '--' : '-'}${name}`)
  }

  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    if (w.startsWith('--')) {
      const eq = w.indexOf('=')
      const name = eq < 0 ? w.slice(2) : w.slice(2, eq)
      apply(name, eq >= 0 ? w.slice(eq + 1) : LONG_WITH_VALUE.has(name) ? (words[++i] ?? '') : '')
    } else if (w.startsWith('-') && w.length > 1) {
      for (let j = 1; j < w.length; j++) {
        const name = ALIAS[w[j]] ?? w[j]
        if (SHORT_WITH_VALUE.includes(w[j])) { apply(name, w.slice(j + 1) || (words[++i] ?? '')); break }
        apply(name, '')
      }
    } else req.url ||= w
  }
  if (!req.url) throw new Error('cURL komutunda URL bulunamadı')

  const body = data.join(json ? '' : '&')
  if (data.length && get) req.url += (req.url.includes('?') ? '&' : '?') + body
  else if (data.length) {
    const at = req.headers.findIndex((h) => h.key.toLowerCase() === 'content-type')
    const type = at < 0 ? '' : req.headers[at].value.toLowerCase()
    const drop = (standard: string) => { if (type === standard) req.headers.splice(at, 1) }
    const form = !type || type.startsWith('application/x-www-form-urlencoded') ? parseForm(body) : null
    if (json || type.includes('json') || (!type && /^\s*[[{]/.test(body))) {
      req.body = graphqlFromJson(body) ?? { type: 'json', content: body, fields: [] }
      drop('application/json')
    } else if (form) {
      req.body = { type: 'form', content: '', fields: form }
      drop('application/x-www-form-urlencoded')
    } else {
      req.body = { type: 'text', content: body, fields: [] }
      if (!type) req.headers.push({ key: 'Content-Type', value: 'application/x-www-form-urlencoded', enabled: true })
    }
  }
  if (parts.length) {
    req.body = { type: 'multipart', content: '', fields: parts }
    // Sınır (boundary) değerini istek motoru üretir.
    req.headers = req.headers.filter((h) => h.key.toLowerCase() !== 'content-type')
  }
  const wanted = method || (head ? 'HEAD' : (data.length && !get) || parts.length ? 'POST' : 'GET')
  if (METHODS.includes(wanted as Method)) req.method = wanted as Method
  else warnings.push(`Desteklenmeyen metot: ${wanted}`)
  req.params = paramsFromUrl(req.url)
  return { request: req, warnings }
}

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/** `resolve`, bilinen değişkenleri yerine koyar; gizli olanlar {{ad}} olarak kalır. */
export function toCurl(req: ApiRequest, resolve: (s: string) => string = (s) => s): string {
  const parts = ['curl']
  const headers = req.headers.filter((h) => h.enabled && h.key.trim())
  const has = (name: string) => headers.some((h) => h.key.trim().toLowerCase() === name)
  if (req.method === 'HEAD') parts.push('--head')
  else if (req.method !== 'GET' || req.body.type !== 'none') parts.push(`-X ${req.method}`)
  parts.push(quote(resolve(req.url)))
  const multipart = req.body.type === 'multipart'
  for (const h of headers) if (!multipart || h.key.trim().toLowerCase() !== 'content-type') parts.push(`-H ${quote(`${resolve(h.key).trim()}: ${resolve(h.value)}`)}`)
  if (!has('authorization')) {
    if (req.auth.type === 'basic') parts.push(`-u ${quote(`${resolve(req.auth.username)}:${resolve(req.auth.password)}`)}`)
    else if (req.auth.type === 'bearer') parts.push(`-H ${quote(`Authorization: ${authHeader(req.auth, resolve)}`)}`)
  }
  if (req.body.type === 'form') {
    for (const f of req.body.fields.filter((x) => x.enabled && x.key && !x.file)) {
      parts.push(`--data-urlencode ${quote(`${encodeURIComponent(resolve(f.key))}=${resolve(f.value)}`)}`)
    }
  } else if (multipart) {
    for (const f of req.body.fields.filter((x) => x.enabled && x.key)) {
      parts.push(f.file ? `-F ${quote(`${resolve(f.key)}=@"${f.value.replace(/["\\]/g, '\\$&')}"`)}`
        : `--form-string ${quote(`${resolve(f.key)}=${resolve(f.value)}`)}`)
    }
  } else if (req.body.type !== 'none') {
    if (!has('content-type')) parts.push(`-H 'Content-Type: ${req.body.type === 'text' ? 'text/plain; charset=utf-8' : 'application/json'}'`)
    parts.push(`--data-raw ${quote(req.body.type === 'graphql' ? graphqlPayload(req.body, resolve) : resolve(req.body.content))}`)
  }
  return parts.join(' \\\n  ')
}
