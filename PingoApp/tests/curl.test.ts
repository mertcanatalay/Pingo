import { execFileSync } from 'node:child_process'
import { execFile } from 'node:child_process'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { promisify } from 'node:util'
import { expect, test } from 'vitest'
import { sendRequest } from '../src/main/http'
import { emptyRequest } from '../src/shared/core'
import { parseCurl, shellSplit, toCurl } from '../src/shared/curl'
import type { ApiRequest } from '../src/shared/types'

test('kabuk sözcükleri gerçek sh ile aynı ayrılır', () => {
  const line = `curl 'a b' "c \\"d\\" \\x" e\\ f 'it'\\''s' \\\n  -H "x: y" ''`
  const real = execFileSync('sh', ['-c', `set -- ${line}; for a in "$@"; do printf '%s\\001' "$a"; done`]).toString().split('\x01').slice(0, -1)
  expect(shellSplit(line)).toEqual(real)
  expect(shellSplit(`curl $'a\\n\\u00e7\\''`)).toEqual(['curl', "a\nç'"])
  expect(() => shellSplit(`curl 'x`)).toThrow('tırnak')
})
test('tarayıcıdan kopyalanan komut', () => {
  const { request, warnings } = parseCurl(`curl 'https://a.com/x?p=1' \\
  -H 'content-type: application/json' -H 'x-a: b:c' -b 'k=v' --data-raw '{"a":"it'\\''s"}' --compressed -sSL`)
  expect(request).toMatchObject({
    method: 'POST', url: 'https://a.com/x?p=1', params: [{ key: 'p', value: '1' }], body: { type: 'json', content: `{"a":"it's"}` },
    headers: [{ key: 'x-a', value: 'b:c' }, { key: 'Cookie', value: 'k=v' }]
  })
  expect(warnings).toEqual([])
})
test('form, -G, -u, birleşik bayraklar, desteklenmeyenler', () => {
  expect(parseCurl(`curl a.com -d a=1 -d 'b=x%20y'`).request).toMatchObject({ method: 'POST', body: { type: 'form', fields: [{ key: 'a', value: '1' }, { key: 'b', value: 'x y' }] } })
  expect(parseCurl(`curl -G a.com --data-urlencode 'q=a b'`).request).toMatchObject({ method: 'GET', url: 'a.com?q=a%20b' })
  expect(parseCurl(`curl -XDELETE -uali:p:w a.com`).request).toMatchObject({ method: 'DELETE', auth: { type: 'basic', username: 'ali', password: 'p:w' } })
  expect(parseCurl(`curl -k -F f=@x a.com`).warnings).toHaveLength(2)
  expect(() => parseCurl('curl -s')).toThrow('URL')
})
test('dışa aktarılan komut, gerçek curl ile aynı isteği gönderir', async () => {
  const seen: unknown[] = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c)).on('end', () => {
      const h = req.headers
      seen.push({ m: req.method, u: req.url, a: h.authorization, t: h['content-type'], x: h['x-ad'], body })
      res.end()
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/p?a=1`
  const row = (key: string, value: string) => ({ key, value, enabled: true })
  const cases: Partial<ApiRequest>[] = [
    { method: 'POST', headers: [row('X-Ad', "it's $HOME `x`")], body: { type: 'json', content: '{"a":"it\'s\\n"}', fields: [] } },
    { method: 'PUT', auth: { type: 'basic', token: '', username: 'şu', password: 'p"w' }, body: { type: 'form', content: '', fields: [row('a b', 'c&d=ç'), row('e', '')] } },
    { auth: { type: 'bearer', token: 't', username: '', password: '' } },
    { method: 'DELETE', body: { type: 'text', content: '@dosya', fields: [] } }
  ]
  for (const c of cases) {
    const req = { ...emptyRequest(), url, ...c }
    expect((await sendRequest(req, {}, new AbortController().signal)).ok).toBe(true)
    await promisify(execFile)('sh', ['-c', toCurl(req).replace(/^curl/, 'curl -s')])
    const [ours, theirs] = seen.splice(0) as { body: string }[]
    // Boşluk + ya da %20 olabilir; ikisi de form için geçerli.
    const plain = (x: { body: string }) => ({ ...x, body: x.body.replace(/\+/g, '%20') })
    expect(plain(theirs)).toEqual(plain(ours))
  }
  server.closeAllConnections(); server.close()
})
