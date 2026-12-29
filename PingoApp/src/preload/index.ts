import { contextBridge, ipcRenderer } from 'electron'
import type { PingoApi, PingoBridge } from '../shared/types'

const call = (name: keyof PingoApi) => (...args: unknown[]): Promise<any> => ipcRenderer.invoke(name, ...args)

const subscribe = <T>(channel: string) => (listener: (value: T) => void) => {
  const handler = (_: unknown, value: T) => listener(value)
  ipcRenderer.on(channel, handler)
  return () => { ipcRenderer.off(channel, handler) }
}

const api: PingoBridge = {
  loadWorkspace: call('loadWorkspace'),
  pickFile: call('pickFile'),
  chooseWorkspace: call('chooseWorkspace'),
  saveRequest: call('saveRequest'),
  deleteRequest: call('deleteRequest'),
  loadEnvs: call('loadEnvs'),
  saveEnvs: call('saveEnvs'),
  send: call('send'),
  introspect: call('introspect'),
  cancel: call('cancel'),
  loadHistory: call('loadHistory'),
  clearHistory: call('clearHistory'),
  realtimeConnect: call('realtimeConnect'),
  realtimeSend: call('realtimeSend'),
  realtimeDisconnect: call('realtimeDisconnect'),
  account: call('account'),
  signIn: call('signIn'),
  signOut: call('signOut'),
  remoteWorkspaces: call('remoteWorkspaces'),
  linkWorkspace: call('linkWorkspace'),
  unlinkWorkspace: call('unlinkWorkspace'),
  sync: call('sync'),
  resolveConflict: call('resolveConflict'),
  onRealtime: subscribe('realtime'),
  onStream: subscribe('stream'),
  onMenu: subscribe('menu')
}

contextBridge.exposeInMainWorld('pingo', api)
