// İki ayrı Pingo penceresini gerçek PingoApi üzerinden eşitler.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { _electron } from 'playwright-core'
import { startApi } from './api-server.mjs'

const api = await startApi()
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pingo-e2e-cloud-'))
const apps = [], problems = []
async function open(name) {
  const app = await _electron.launch({ ...(process.env.PINGO_APP ? { executablePath: process.env.PINGO_APP } : {}),
    args: [...(process.env.PINGO_APP ? [] : ['.']), '--use-mock-keychain'], env: { ...process.env, PINGO_USER_DATA: path.join(dir, name) }, timeout: 30_000 })
  apps.push(app)
  await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1 })
  const page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  page.on('pageerror', (e) => problems.push(e.message))
  const click = (n) => page.getByRole('button', { name: n, exact: true }).click()
  const url = page.getByLabel('URL', { exact: true })
  const sync = async (text) => { await click('Eşitle'); await page.getByRole('status').getByText(text).waitFor() }
  return { page, click, url, sync }
}
try {
  const a = await open('a'), b = await open('b')
  await a.url.fill('http://bir')
  await a.click('Kaydet')
  await a.page.getByLabel('Ad', { exact: true }).fill('Ortak istek')
  await a.page.getByRole('dialog').getByRole('button', { name: 'Kaydet' }).click()
  await a.page.locator('.item.active').waitFor()

  await a.click('Hesap')
  await a.click('Kayıt ol')
  await a.page.getByLabel('Sunucu').fill(api.url)
  await a.page.getByLabel('Adın').fill('Ali')
  await a.page.getByLabel('E-posta').fill('ali@example.com')
  await a.page.getByLabel(/^Parola/).fill('uzun-parola-1')
  await a.click('Hesap oluştur')
  await a.page.getByLabel('Koleksiyon adı').fill('Projem')
  await a.click('Bağla')
  if (process.env.SHOT) { await a.page.getByText('Henüz eşitlenmedi').waitFor(); await a.page.screenshot({ path: process.env.SHOT }) }
  await a.click('Şimdi eşitle')
  await a.page.getByText('0 alındı, 1 gönderildi').waitFor()

  await b.click('Hesap')
  await b.page.getByLabel('Sunucu').fill(api.url)
  await b.page.getByLabel('E-posta').fill('ali@example.com')
  await b.page.getByLabel(/^Parola/).fill('yanlis-parola')
  await b.click('Giriş yap')
  await b.page.getByRole('alert').getByText('parola hatalı').waitFor()
  await b.page.getByLabel(/^Parola/).fill('uzun-parola-1')
  await b.click('Giriş yap')
  await b.page.getByLabel('Koleksiyon', { exact: true }).selectOption({ label: 'Projem' })
  await b.click('Bağla')
  await b.click('Şimdi eşitle')
  await b.page.getByText('1 alındı, 0 gönderildi').waitFor()
  await b.page.locator('.item .open').click()
  assert.equal(await b.url.inputValue(), 'http://bir')

  // Açık ve temiz sekme, gelen sürümle yenilenir
  await a.url.fill('http://iki'); await a.click('Kaydet')
  await a.page.locator('.req-tab i').waitFor({ state: 'detached' })
  await a.sync('0 alındı, 1 gönderildi')
  await b.sync('1 alındı, 0 gönderildi')
  assert.equal(await b.url.inputValue(), 'http://iki')

  // Kaydedilmemiş düzenleme varken eşitleme durur
  await b.url.fill('http://b'); await b.click('Eşitle')
  await b.page.getByRole('alert').getByText('kaydet veya kapat').waitFor()
  await b.click('Kaydet'); await b.page.locator('.req-tab i').waitFor({ state: 'detached' })
  await a.url.fill('http://a'); await a.click('Kaydet'); await a.page.locator('.req-tab i').waitFor({ state: 'detached' })
  await a.sync('1 gönderildi')

  // Çakışma ekranı
  await b.click('Eşitle')
  await b.page.getByRole('dialog').getByText('http://a').waitFor()
  if (process.env.SHOT) await b.page.screenshot({ path: process.env.SHOT.replace('.png', '-conflict.png') })
  await b.click('Benimki kalsın')
  await b.page.getByText('0 alındı, 1 gönderildi').waitFor()
  await a.sync('1 alındı')
  assert.equal(await a.url.inputValue(), 'http://b')

  // Oturum uygulama yeniden açılınca sürer, çıkış yapınca biter
  await a.page.reload()
  await a.click('Ali')
  await a.click('Çıkış yap')
  await a.page.getByRole('button', { name: 'Giriş yap' }).waitFor()
  assert.deepEqual(problems, [])
  console.log('e2e-cloud tamam')
} finally {
  await Promise.all(apps.map((x) => x.close()))
  await api.stop()
  await fs.rm(dir, { recursive: true, force: true })
}
