// Derlenmiş uygulamayı geçici veri klasörüyle açar ve ana akışı dener. Önce: npm run build
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { _electron } from 'playwright-core'
import { buildSchema, graphqlSync } from 'graphql'
import { Server } from 'socket.io'
import { WebSocketServer } from 'ws'

const data = await fs.mkdtemp(path.join(os.tmpdir(), 'pingo-e2e-'))
const schema = buildSchema('type User { id: ID name: String } type Query { user(id: ID): User }')
const server = http.createServer((req, res) => {
  let body = ''
  if (req.url === '/sse') {
    let n = 0
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const timer = setInterval(() => res.write(`event: sayac\ndata: {"n":${++n}}\n\n`), 100)
    return void res.on('close', () => clearInterval(timer))
  }
  if (req.url === '/graphql') {
    return void req.on('data', (c) => (body += c)).on('end', () => {
      const { query, variables } = JSON.parse(body)
      res.end(JSON.stringify(graphqlSync({ schema, source: query, variableValues: variables, rootValue: { user: ({ id }) => ({ id, name: 'Ali' }) } })))
    })
  }
  req.on('data', (c) => (body += c)).on('end', () => res.writeHead(201, { 'content-type': 'application/json' })
    .end(JSON.stringify({ url: req.url, auth: req.headers.authorization, body: body.startsWith('{') ? JSON.parse(body) : body, aktif: true, adet: 42 })))
})
new Server(server, { destroyUpgrade: false, pingInterval: 300, pingTimeout: 300 }).on('connection', (s) => s.on('mesaj', (m, cb) => cb({ alindi: m, token: s.handshake.auth.token })))
const plain = new WebSocketServer({ noServer: true })
server.on('upgrade', (req, socket, head) => { if (!req.url.startsWith('/socket.io')) plain.handleUpgrade(req, socket, head, (ws) => plain.emit('connection', ws)) })
plain.on('connection', (ws) => ws.on('message', (m) => ws.send(`yanit:${m}`)))
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const app = await _electron.launch({ ...(process.env.PINGO_APP ? { executablePath: process.env.PINGO_APP } : {}),
  args: [...(process.env.PINGO_APP ? [] : ['.']), '--use-mock-keychain'], env: { ...process.env, PINGO_USER_DATA: data }, timeout: 30_000 })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  const problems = []
  page.on('pageerror', (e) => problems.push(e.message))
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()))
  const click = (name) => page.getByRole('button', { name, exact: true }).click()

  await click('Ortamlar')
  await page.getByLabel('Ortam adı').fill('Yerel')
  await page.getByLabel('Değişken adı').fill('baseUrl')
  await page.getByLabel('Değişken değeri').fill(`http://127.0.0.1:${server.address().port}`)
  await click('+ Değişken')
  await page.getByLabel('Değişken adı').nth(1).fill('token')
  await page.getByLabel('Değişken değeri').nth(1).fill('cok-gizli')
  await page.getByLabel('Gizli').nth(1).check()
  await page.getByRole('dialog').getByRole('button', { name: 'Kaydet' }).click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })

  await page.getByLabel('HTTP metodu').selectOption('POST')
  await page.getByLabel('URL', { exact: true }).fill('{{baseUrl}}/users?page=1')
  await page.getByLabel('Param 2 ad').fill('q')
  await page.getByLabel('Param 2 değer').fill('ali')
  assert.equal(await page.getByLabel('URL', { exact: true }).inputValue(), '{{baseUrl}}/users?page=1&q=ali')
  await click('Headers')
  await page.getByLabel('Header 1 ad').fill('Authorization')
  await page.getByLabel('Header 1 değer').fill('Bearer {{token}}')
  await click('Body')
  await page.getByLabel('Gövde türü').selectOption('json')
  await page.getByLabel('Gövde', { exact: true }).fill('{"ad":"Ali"}')
  await click('Gönder')
  assert.match(await page.getByTestId('status').innerText(), /^201/)
  const echo = JSON.parse(await page.getByTestId('response-body').innerText())
  assert.deepEqual([echo.url, echo.auth, echo.body], ['/users?page=1&q=ali', 'Bearer cok-gizli', { ad: 'Ali' }])

  await click('Kaydet')
  await page.getByLabel('Ad', { exact: true }).fill('Kullanıcı Oluştur')
  await page.getByLabel('Klasör (isteğe bağlı)').fill('kullanicilar')
  await page.getByRole('dialog').getByRole('button', { name: 'Kaydet' }).click()
  await page.locator('.item.active').waitFor()
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })
  const file = await fs.readFile(path.join(data, 'koleksiyonlar/kullanicilar/kullanici-olustur.json'), 'utf8')
  assert.equal(JSON.parse(file).url, '{{baseUrl}}/users?page=1&q=ali')

  await page.reload()
  await page.locator('.item .open').click()
  assert.equal(await page.getByLabel('HTTP metodu').inputValue(), 'POST')
  assert.equal(await page.getByLabel('URL', { exact: true }).inputValue(), '{{baseUrl}}/users?page=1&q=ali')
  await click('Geçmiş')
  assert.equal(await page.locator('.item').count(), 1)

  // cURL içe aktar, ⌘/Ctrl+Enter ile editörün içinden gönder
  await click('cURL')
  await page.getByLabel('cURL komutu').fill(`curl {{baseUrl}}/curl -u ali:sifre -d '{"n":12345678901234567890}'`)
  await click('İçe aktar')
  await click('Biçimlendir')
  const editor = page.locator('.http').getByLabel('Gövde', { exact: true })
  assert.match(await editor.innerText(), /"n": 12345678901234567890/)
  const before = await editor.innerText()
  await editor.press('ControlOrMeta+Enter')
  await page.getByTestId('status').waitFor()
  assert.equal(await editor.innerText(), before)
  assert.equal(JSON.parse(await page.getByTestId('response-body').innerText()).auth, 'Basic ' + btoa('ali:sifre'))
  await click('cURL kopyala')
  await page.getByText('Kopyalandı').waitFor()

  await page.getByLabel('Gövde türü').selectOption('form')
  await page.getByLabel('Alan 1 ad').fill('a')

  // WebSocket
  await click('Gerçek zamanlı')
  await page.getByLabel('Bağlantı URL').fill('{{baseUrl}}/ws')
  await click('Bağlan')
  await page.getByTestId('rt-status').getByText('Bağlı', { exact: true }).waitFor()
  await page.getByLabel('Mesaj', { exact: true }).fill('merhaba')
  await click('Mesaj gönder')
  await page.getByTestId('rt-log').getByText('yanit:merhaba').waitFor()
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace('.png', '-ws.png') })
  await click('Bağlantıyı kes')
  await page.getByTestId('rt-status').getByText('Bağlı değil').waitFor()

  // Socket.IO: gizli değişkenle el sıkışma, ack, ping/pong ile açık kalma
  await page.getByLabel('Bağlantı türü').selectOption('socketio')
  await page.getByLabel('Bağlantı URL').fill('{{baseUrl}}')
  await click('El sıkışma')
  await page.getByLabel('El sıkışma verisi').fill('{"token":"{{token}}"}')
  await click('Bağlan')
  await page.getByTestId('rt-status').getByText('Bağlı', { exact: true }).waitFor()
  await page.waitForTimeout(1200)
  await click('Mesaj')
  await page.getByLabel('Olay adı').fill('mesaj')
  await page.getByLabel('Onay (ack) bekle').check()
  await page.getByLabel('Mesaj', { exact: true }).fill('["selam"]')
  await click('Olay gönder')
  await page.getByTestId('rt-log').getByText('"token": "cok-gizli"').waitFor()
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace('.png', '-sio.png') })
  await click('Bağlantıyı kes')
  await page.getByTestId('rt-status').getByText('Bağlı değil').waitFor()

  for (const f of await fs.readdir(data, { recursive: true })) {
    if (f.endsWith('.json')) assert.ok(!(await fs.readFile(path.join(data, f), 'utf8')).includes('cok-gizli'), `${f} token içeriyor`)
  }

  // Dosya yükleme: işletim sistemi pencereleri sahte, geri kalanı gerçek
  const upload = path.join(data, 'yukle.txt'), other = path.join(data, 'baska')
  await fs.writeFile(upload, 'dosya-icerigi')
  await fs.mkdir(other)
  const answer = (file) => app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] })
    dialog.showMessageBoxSync = () => 1
  }, file)
  const menu = (id) => app.evaluate(({ Menu }, i) => Menu.getApplicationMenu().getMenuItemById(i).click(), id)
  // Menü komutu arayüze ayrı bir mesajla gider; etkin sekme değişene kadar bekle.
  const activeIndex = () => page.evaluate(() => [...document.querySelectorAll('.req-tab')].findIndex((t) => t.matches('.active')))
  const go = async (id) => {
    const from = await activeIndex()
    await menu(id)
    await page.waitForFunction((n) => [...document.querySelectorAll('.req-tab')].findIndex((t) => t.matches('.active')) !== n, from)
  }
  const url = page.getByLabel('URL', { exact: true })
  const tabs = page.locator('.req-tab')
  const count = await tabs.count()
  await go('new-tab')
  await url.fill('{{baseUrl}}/yukle')
  assert.equal(await tabs.count(), count + 1)
  await page.getByLabel('HTTP metodu').selectOption('POST')
  await click('Body')
  await page.getByLabel('Gövde türü').selectOption('multipart')
  await page.getByLabel('Alan 1 ad').fill('belge')
  await page.getByLabel('Alan 1 tür').selectOption('file')
  await answer(upload)
  await click('Alan 1 dosya seç')
  await page.getByText('yukle.txt').waitFor()
  await click('Gönder')
  await page.getByTestId('status').waitFor()
  assert.match(await page.getByTestId('response-body').innerText(), /belge.*yukle\.txt[^]*dosya-icerigi/)
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })

  // Sekmeler durumlarını korur, kayıtlı istek ikinci kez açılmaz
  await go('previous-tab')
  assert.equal(await url.inputValue(), '{{baseUrl}}/curl')
  await go('next-tab')
  assert.equal(await url.inputValue(), '{{baseUrl}}/yukle')
  assert.ok(await page.getByTestId('status').isVisible())
  await click('Koleksiyon')
  const total = await tabs.count()
  await page.locator('.item .open').click()
  await page.locator('.item .open').click()
  assert.equal(await tabs.count(), total)
  assert.equal(await url.inputValue(), '{{baseUrl}}/users?page=1&q=ali')

  // Kaydedilmemiş sekme sorar, kaydedilmiş sekme sormadan kapanır
  await menu('close-tab')
  await page.waitForFunction((n) => document.querySelectorAll('.req-tab').length === n, total - 1)
  await tabs.last().locator('.open').click()
  await menu('close-tab')
  await click('Geri dön')
  assert.equal(await tabs.count(), total - 1)
  await menu('close-tab')
  await click('Kaydetmeden kapat')
  assert.equal(await tabs.count(), total - 2)

  // İki sekmede eşzamanlı istek: yanıtlar karışmaz
  await go('new-tab'); await url.fill('{{baseUrl}}/bir'); await click('Gönder')
  await go('new-tab'); await url.fill('{{baseUrl}}/iki'); await click('Gönder')
  await page.getByTestId('response-body').getByText('/iki').waitFor()
  await go('previous-tab')
  await page.getByTestId('response-body').getByText('/bir').waitFor()

  // GraphQL: şema, otomatik tamamlama, değişkenlerle sorgu
  await go('new-tab')
  await url.fill('{{baseUrl}}/graphql')
  await click('Body')
  await page.getByLabel('Gövde türü').selectOption('graphql')
  assert.equal(await page.getByLabel('HTTP metodu').inputValue(), 'POST')
  await click('Şemayı al')
  await page.getByText('Otomatik tamamlama açık').waitFor()
  const query = page.getByLabel('Sorgu')
  await query.click()
  await page.keyboard.type('{ us')
  await page.locator('.cm-tooltip-autocomplete').getByText('user').first().waitFor()
  await page.keyboard.press('Escape')
  await query.fill('query Q($id: ID) {\n  user(id: $id) { id name }\n}')
  await page.getByLabel('GraphQL değişkenleri').fill('{ "id": "7" }')
  await query.press('ControlOrMeta+Enter')
  await page.getByTestId('response-body').getByText('"Ali"').waitFor()
  assert.deepEqual(JSON.parse(await page.getByTestId('response-body').innerText()), { data: { user: { id: '7', name: 'Ali' } } })
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace('.png', '-gql.png') })

  // SSE: canlı akış, başka sekmedeyken sürer, durdurulur
  await go('new-tab')
  await url.fill('{{baseUrl}}/sse')
  await click('Gönder')
  await page.getByTestId('stream-status').getByText('Canlı').waitFor()
  await page.getByTestId('stream-log').getByText('"n": 2').waitFor()
  await go('previous-tab')
  await page.waitForTimeout(400)
  await go('next-tab')
  await page.getByTestId('stream-log').getByText('"n": 5').waitFor()
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })
  await click('Durdur')
  await page.getByText('Akış durduruldu.').waitFor()
  await page.getByTestId('stream-status').getByText('Akış bitti').waitFor()

  // Klasör değiştirme
  await answer(other)
  await click('Klasör seç')
  await page.getByText('Henüz kayıtlı istek yok.').waitFor()
  assert.deepEqual(problems, [])
  console.log('e2e tamam')
} finally {
  await app.close()
  server.closeAllConnections(); server.close()
  await fs.rm(data, { recursive: true, force: true })
}
