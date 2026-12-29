import { app, Menu, type MenuItemConstructorOptions } from 'electron'
import type { MenuCommand } from '../shared/types'

/** Varsayılan menüde ⌘W pencereyi kapatır, ⌘R sayfayı yeniler; ikisi de açık sekmeleri kaybettirirdi. */
export function installMenu(send: (command: MenuCommand) => void) {
  const zoom: MenuItemConstructorOptions[] = [
    { role: 'resetZoom', label: 'Gerçek Boyut' }, { role: 'zoomIn', label: 'Yakınlaştır' }, { role: 'zoomOut', label: 'Uzaklaştır' },
    { type: 'separator' }, { role: 'togglefullscreen', label: 'Tam Ekran' }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' } as MenuItemConstructorOptions] : []),
    {
      label: 'Dosya',
      submenu: [
        { id: 'new-tab', label: 'Yeni Sekme', accelerator: 'CmdOrCtrl+T', click: () => send('new-tab') },
        { id: 'close-tab', label: 'Sekmeyi Kapat', accelerator: 'CmdOrCtrl+W', click: () => send('close-tab') },
        ...(process.platform === 'darwin' ? [] : [{ type: 'separator' }, { role: 'quit', label: 'Çıkış' }] as MenuItemConstructorOptions[])
      ]
    },
    { role: 'editMenu', label: 'Düzen' },
    { label: 'Görünüm', submenu: app.isPackaged ? zoom : [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, ...zoom] },
    { label: 'Pencere', submenu: [
      { id: 'next-tab', label: 'Sonraki Sekme', accelerator: 'Ctrl+Tab', click: () => send('next-tab') },
      { id: 'previous-tab', label: 'Önceki Sekme', accelerator: 'Ctrl+Shift+Tab', click: () => send('previous-tab') },
      { type: 'separator' }, { role: 'minimize', label: 'Küçült' }
    ] }
  ]))
}
