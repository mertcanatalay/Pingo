import { expect, test } from 'vitest'
import { paramsFromUrl, prettyJson, resolveVariables, slugify, tokenizeJson, urlWithParams, withScheme } from '../src/shared/core'

test('değişkenler: iç içe, eksik ve döngüsel', () => {
  expect(resolveVariables('{{base}}/x', { base: 'http://{{ host }}', host: 'a.b' }).value).toBe('http://a.b/x')
  expect(resolveVariables('{{yok}}', {}).missing).toEqual(['yok'])
  expect(resolveVariables('{{a}}', { a: '{{b}}', b: '{{a}}' }).missing).toEqual(['a'])
  expect(resolveVariables('{{toString}}', {}).missing).toEqual(['toString'])
})
test('params ve URL birbirine çevrilir', () => {
  const params = [{ key: 'q', value: 'a&b=c+d 100%', enabled: true }, { key: 'x', value: '1', enabled: false }]
  const url = urlWithParams('{{base}}/s?eski=1#h', params)
  expect(url).toBe('{{base}}/s?q=a%26b=c%2Bd 100%25#h')
  expect(paramsFromUrl(url, params)).toEqual(params)
})
test('şema ve dosya adı', () => {
  expect(withScheme('localhost:3000')).toBe('http://localhost:3000')
  expect(withScheme('example.com')).toBe('https://example.com')
  expect(slugify('Kullanıcı Şifre Güncelle!')).toBe('kullanici-sifre-guncelle')
  expect(slugify('../../')).toBe('istek')
})
test('JSON biçimleme büyük sayıları ve metinleri bozmaz', () => {
  const src = '{"id":12345678901234567890,"s":"a, {b}: \\"c\\"","e":[],"o":{},"n":[1,{"x":null}]}'
  const out = prettyJson(src)
  expect(out).toContain('12345678901234567890')
  expect(out).toBe(JSON.stringify(JSON.parse(src), null, 2).replace('12345678901234567000', '12345678901234567890'))
  expect(tokenizeJson(out).map((t) => t.text).join('')).toBe(out)
})
