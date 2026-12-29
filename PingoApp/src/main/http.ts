import { promisify } from 'node:util'
import { pipeline, type Readable } from 'node:stream'
import zlib from 'node:zlib'
import { request as undiciRequest, type FormData } from 'undici'
import { authHeader, resolveVariables, withScheme } from '../shared/core'
import { graphqlErrors, graphqlPayload } from '../shared/graphql'
import { SseParser } from '../shared/sse'
import type { ApiRequest, SendResult, SseEvent, StreamMessage } from '../shared/types'
import { dispatcher } from './net'
import { buildFormData } from './upload'

const MAX_BODY = 50 * 1024 * 1024

const decoders: Record<string, (b: Buffer) => Promise<Buffer>> = {
  gzip: (b) => promisify(zlib.gunzip)(b, { maxOutputLength: MAX_BODY }),
  'x-gzip': (b) => promisify(zlib.gunzip)(b, { maxOutputLength: MAX_BODY }),
  deflate: (b) => promisify(zlib.inflate)(b, { maxOutputLength: MAX_BODY }),
  br: (b) => promisify(zlib.brotliDecompress)(b, { maxOutputLength: MAX_BODY })
}

const streamDecoders: Record<string, () => zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress> = {
  gzip: () => zlib.createGunzip({ finishFlush: zlib.constants.Z_SYNC_FLUSH }),
  'x-gzip': () => zlib.createGunzip({ finishFlush: zlib.constants.Z_SYNC_FLUSH }),
  deflate: () => zlib.createInflate({ finishFlush: zlib.constants.Z_SYNC_FLUSH }),
  br: () => zlib.createBrotliDecompress()
}

/** Olayları toplu iletir; hızlı akışlar arayüzü boğmasın. */
async function readEvents(source: Readable, encodings: string[], emit: (events: SseEvent[]) => void): Promise<void> {
  let stream: Readable = source
  for (const enc of encodings) {
    if (enc === 'identity') continue
    if (!streamDecoders[enc]) throw new Error(`Desteklenmeyen sıkıştırma: ${enc}`)
    stream = pipeline(stream, streamDecoders[enc](), () => {})
  }
  const parser = new SseParser()
  const decoder = new TextDecoder()
  let waiting: SseEvent[] = []
  const flush = () => {
    if (waiting.length) emit(waiting)
    waiting = []
  }
  const timer = setInterval(flush, 50)
  try {
    for await (const chunk of stream) {
      const time = Date.now()
      for (const e of parser.push(decoder.decode(chunk, { stream: true }))) waiting.push({ ...e, time })
      if (parser.pending > MAX_BODY) throw new Error('Tek bir olay 50 MB sınırını aştı.')
    }
  } finally {
    clearInterval(timer)
    flush()
  }
}

export function describeError(e: any): string {
  const code: string = e?.code ?? e?.cause?.code ?? e?.errors?.[0]?.code ?? ''
  if (code === 'ECONNREFUSED') return 'Bağlantı reddedildi. Sunucu çalışıyor mu, port doğru mu?'
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'Sunucu adresi bulunamadı. URL\'yi ve internet bağlantını kontrol et.'
  if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET') return 'Sunucu bağlantıyı kapattı.'
  if (code.includes('CERT') || code.includes('SIGNATURE')) return `TLS sertifikası doğrulanamadı (${code}).`
  if (code === 'ERR_BUFFER_TOO_LARGE') return 'Yanıt çok büyük (sınır 50 MB).'
  return e?.message || code || 'Bilinmeyen hata'
}

export async function sendRequest(
  req: ApiRequest, vars: Record<string, string>, signal: AbortSignal,
  // Dosya yüklemek uzun sürebilir.
  timeoutMs = req.body.type === 'multipart' ? 600_000 : 30_000,
  mayUpload: (file: string) => boolean = () => false,
  onStream: (m: StreamMessage) => void = () => {}
): Promise<SendResult> {
  const started = performance.now()
  const elapsed = () => Math.round(performance.now() - started)
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), timeoutMs)
  try {
    const missing = new Set<string>()
    const resolve = (s: string) => {
      const r = resolveVariables(s, vars)
      r.missing.forEach((m) => missing.add(m))
      return r.value
    }
    const rawUrl = resolve(req.url)
    const headers = req.headers.filter((h) => h.enabled && h.key.trim())
      .map((h) => [resolve(h.key).trim(), resolve(h.value)] as const)
    const auth = authHeader(req.auth, resolve)
    if (auth && !headers.some(([k]) => k.toLowerCase() === 'authorization')) headers.push(['Authorization', auth])
    const form = req.body.type !== 'form' ? null
      : req.body.fields.filter((f) => f.enabled && f.key && !f.file).map((f) => [resolve(f.key), resolve(f.value)])
    const parts = req.body.type !== 'multipart' ? null
      : req.body.fields.filter((f) => f.enabled && f.key)
        .map((f) => ({ key: resolve(f.key), value: f.file ? f.value : resolve(f.value), file: !!f.file }))
    if (missing.size) {
      return { ok: false, ms: 0, error: `Tanımsız değişken: ${[...missing].join(', ')}. Ortam seçili mi?` }
    }
    if (!rawUrl.trim()) return { ok: false, ms: 0, error: 'URL boş.' }
    const target = withScheme(rawUrl)
    if (!URL.canParse(target)) return { ok: false, ms: 0, error: 'URL geçerli değil.' }
    const url = new URL(target)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { ok: false, ms: 0, error: 'Yalnızca http ve https destekleniyor.' }
    }

    for (const p of parts ?? []) {
      if (!p.file) continue
      if (!p.value) return { ok: false, ms: 0, error: `"${p.key}" alanı için dosya seçilmedi.` }
      // Başkasından gelen bir koleksiyon, bilgisayardaki bir dosyayı habersizce gönderemesin.
      if (!mayUpload(p.value)) {
        return { ok: false, ms: 0, error: `"${p.value.split(/[\\/]/).pop()}" bu bilgisayarda onaylanmadı. Body sekmesinden dosyayı yeniden seç.` }
      }
    }

    const warnings: string[] = []
    let body: string | FormData | undefined
    if (parts) body = await buildFormData(parts)
    else if (form) body = new URLSearchParams(form).toString()
    else if (req.body.type !== 'none') {
      const r = resolveVariables(req.body.content + (req.body.type === 'graphql' ? `\n${req.body.variables ?? ''}` : ''), vars)
      body = r.value
      if (req.body.type === 'graphql') body = graphqlPayload(req.body, (t) => resolveVariables(t, vars).value)
      if (r.missing.length) warnings.push(`Gövdede çözülmeyen değişken: ${r.missing.join(', ')}`)
    }
    const defaults: [string, string][] = [['User-Agent', 'Pingo'], ['Accept', '*/*'], ['Accept-Encoding', 'gzip, deflate, br']]
    // multipart başlığını sınır değeriyle birlikte undici ekler.
    if (body !== undefined && !parts) {
      defaults.push(['Content-Type', form ? 'application/x-www-form-urlencoded'
        : req.body.type === 'text' ? 'text/plain; charset=utf-8' : 'application/json'])
    }
    const sent = parts ? headers.filter(([k]) => k.toLowerCase() !== 'content-type') : headers
    const names = new Set(sent.map(([k]) => k.toLowerCase()))
    const all = [...defaults.filter(([k]) => !names.has(k.toLowerCase())), ...sent]

    const res = await undiciRequest(url, {
      method: req.method, headers: all.flat(), body, dispatcher, signal: AbortSignal.any([signal, timeout.signal]),
      // Süreyi yukarıdaki zamanlayıcı yönetir; sessiz kalan akışlar kesilmesin.
      headersTimeout: 0, bodyTimeout: 0
    })
    const responseHeaders = Object.entries(res.headers).flatMap(([k, v]) =>
      (Array.isArray(v) ? v : [v ?? '']).map((x): [string, string] => [k, x]))
    const encodings = String(res.headers['content-encoding'] ?? '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean).reverse()
    if (/^text\/event-stream\b/i.test(String(res.headers['content-type'] ?? ''))) {
      // Akış açıldı: artık yalnızca kullanıcı veya sunucu bitirir.
      clearTimeout(timer)
      onStream({ type: 'open', status: res.statusCode, statusText: res.statusText ?? '', headers: responseHeaders })
      try { await readEvents(res.body, encodings, (events) => onStream({ type: 'events', events })) } catch (e) {
        warnings.push(signal.aborted ? 'Akış durduruldu.' : `Akış koptu: ${describeError(e)}`)
      }
      return {
        ok: true, status: res.statusCode, statusText: res.statusText ?? '', headers: responseHeaders,
        body: '', binary: false, size: 0, ms: elapsed(), warnings
      }
    }
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of res.body) {
      size += chunk.length
      if (size > MAX_BODY) return { ok: false, ms: elapsed(), error: 'Yanıt çok büyük (sınır 50 MB).' }
      chunks.push(chunk)
    }
    const ms = elapsed()
    let data: Buffer = Buffer.concat(chunks)
    if (data.length) {
      for (const enc of encodings) {
        if (enc === 'identity') continue
        if (!decoders[enc]) { warnings.push(`Desteklenmeyen sıkıştırma: ${enc}`); break }
        data = await decoders[enc](data)
      }
    }
    const binary = data.subarray(0, 8000).includes(0)
    const charset = /charset="?([^;"\s]+)/i.exec(String(res.headers['content-type'] ?? ''))?.[1] ?? 'utf-8'
    let decoder: TextDecoder
    try { decoder = new TextDecoder(charset) } catch { decoder = new TextDecoder() }
    const text = binary ? '' : decoder.decode(data)
    if (req.body.type === 'graphql') warnings.push(...new Set(graphqlErrors(text).map((m) => `GraphQL hatası: ${m}`)))
    return {
      ok: true, status: res.statusCode, statusText: res.statusText ?? '', ms, size, binary, warnings, body: text,
      headers: responseHeaders
    }
  } catch (e) {
    const error = signal.aborted ? 'İstek iptal edildi.'
      : timeout.signal.aborted ? `Zaman aşımı: ${timeoutMs / 1000} saniyede yanıt gelmedi.`
      : describeError(e)
    return { ok: false, ms: elapsed(), error }
  } finally { clearTimeout(timer) }
}
