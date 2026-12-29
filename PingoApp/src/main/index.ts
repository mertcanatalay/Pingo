import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron'
import { normalizeRequest, resolveVariables } from '../shared/core'
import type { PingoApi } from '../shared/types'
import { sendRequest } from './http'
import { Cloud } from './cloud'
import { installMenu } from './menu'
import { Realtime } from './realtime'
import { Storage, type Cipher } from './storage'

// Testlerin gerçek kullanıcı verisine dokunmaması için.
if (process.env.PINGO_USER_DATA) app.setPath('userData', process.env.PINGO_USER_DATA)

let win: BrowserWindow | null = null
const realtime = new Realtime((e) => { if (win && !win.isDestroyed()) win.webContents.send('realtime', e) })
const running = new Map<string, AbortController>()

function stopAll() {
  void realtime.disconnect()
  for (const c of running.values()) c.abort()
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 900, minHeight: 560, title: 'Pingo', backgroundColor: '#14161b',
    webPreferences: {
      preload: path.join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true
    }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  // Arayüz, kaydedilmemiş sekme varken kapanmayı durdurur; son kararı kullanıcı verir.
  win.webContents.on('will-prevent-unload', (e) => {
    const choice = dialog.showMessageBoxSync(win!, {
      type: 'warning', message: 'Kaydedilmemiş sekmeler var', detail: 'Devam edersen bu sekmelerdeki değişiklikler kaybolacak.',
      buttons: ['Vazgeç', 'Kaydetmeden devam et'], defaultId: 0, cancelId: 0
    })
    if (choice === 1) e.preventDefault()
  })
  win.on('closed', () => { win = null; stopAll() })
  // Sayfa yenilenirse arayüz bağlantıyı unutur; arkada açık kalmasın.
  win.webContents.on('did-start-loading', stopAll)
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(path.join(import.meta.dirname, '../renderer/index.html'))
}

function registerIpc(storage: Storage, cloud: Cloud) {
  const api: PingoApi = {
    loadWorkspace: () => storage.loadWorkspace(),
    async pickFile() {
      const r = await dialog.showOpenDialog(win!, { title: 'Yüklenecek dosyayı seç', properties: ['openFile'] })
      if (r.canceled) return null
      await storage.approveFile(r.filePaths[0])
      return r.filePaths[0]
    },
    async chooseWorkspace() {
      const r = await dialog.showOpenDialog(win!, {
        title: 'Koleksiyon klasörünü seç', properties: ['openDirectory', 'createDirectory']
      })
      if (r.canceled) return null
      await storage.setWorkspace(r.filePaths[0])
      return storage.loadWorkspace()
    },
    saveRequest: (p, folder, request) => storage.saveRequest(p, folder, request),
    deleteRequest: (p) => storage.deleteRequest(p),
    loadEnvs: () => storage.loadEnvs(),
    saveEnvs: (state) => storage.saveEnvs(state),
    async send(id, input) {
      const request = normalizeRequest(input)
      const controller = new AbortController()
      running.set(id, controller)
      try {
        const approved = new Set(await storage.approvedFiles())
        const result = await sendRequest(request, await storage.activeVariables(), controller.signal, undefined, (f) => approved.has(f),
          (m) => { if (win && !win.isDestroyed()) win.webContents.send('stream', { ...m, id }) })
        // Geçmişe değişkenler çözülmeden yazılır; token'lar düz metin olarak kaydedilmez.
        await storage.addHistory({
          id: randomUUID(), time: Date.now(), request, status: result.ok ? result.status : null, ms: result.ms
        }).catch((e) => console.error('Geçmiş yazılamadı', e))
        return result
      } finally { running.delete(id) }
    },
    introspect: async (input) => sendRequest(normalizeRequest(input), await storage.activeVariables(), new AbortController().signal),
    async cancel(id) { running.get(id)?.abort() },
    loadHistory: () => storage.loadHistory(),
    clearHistory: () => storage.clearHistory(),
    realtimeConnect: async (config) => realtime.connect(config, await storage.activeVariables()),
    realtimeSend: async (text, method, ack) => {
      const { value, missing } = resolveVariables(text, await storage.activeVariables())
      if (missing.length) throw new Error(`Tanımsız değişken: ${missing.join(', ')}`)
      return realtime.send(value, method, ack)
    },
    realtimeDisconnect: () => realtime.disconnect(),
    account: () => cloud.account(),
    signIn: (server, email, password, name) => cloud.signIn(server, email, password, name),
    signOut: () => cloud.signOut(),
    remoteWorkspaces: () => cloud.workspaces(),
    linkWorkspace: (id, name) => cloud.linkWorkspace(id, name),
    unlinkWorkspace: () => cloud.unlinkWorkspace(),
    sync: (confirmDeletes) => cloud.sync(confirmDeletes),
    resolveConflict: (file, keep) => cloud.resolveConflict(file, keep)
  }
  for (const [name, fn] of Object.entries(api)) {
    ipcMain.handle(name, (event, ...args) => {
      if (event.sender !== win?.webContents) throw new Error('Yetkisiz çağrı')
      return (fn as (...a: unknown[]) => unknown)(...args)
    })
  }
}

app.whenReady().then(() => {
  const requireEncryption = () => {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Bu sistemde şifreli saklama kullanılamıyor')
  }
  const cipher: Cipher = {
    encrypt: (s) => { requireEncryption(); return safeStorage.encryptString(s).toString('base64') },
    decrypt: (s) => { requireEncryption(); return safeStorage.decryptString(Buffer.from(s, 'base64')) }
  }
  const dataDir = app.getPath('userData')
  const storage = new Storage(dataDir, cipher, (file) => shell.trashItem(file))
  registerIpc(storage, new Cloud(dataDir, cipher, storage))
  installMenu((command) => win?.webContents.send('menu', command))
  createWindow()
  app.on('activate', () => { if (!win) createWindow() })
})
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
