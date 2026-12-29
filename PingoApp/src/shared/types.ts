export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const
export type Method = (typeof METHODS)[number]
export type BodyType = 'none' | 'json' | 'text' | 'form' | 'multipart' | 'graphql'
export interface Auth { type: 'none' | 'bearer' | 'basic'; token: string; username: string; password: string }

export interface KeyValue {
  key: string
  value: string
  enabled: boolean
  /** Yalnızca multipart: `value` bir dosya yoludur. */
  file?: boolean
}
export type MenuCommand = 'new-tab' | 'close-tab' | 'next-tab' | 'previous-tab'

export interface ApiRequest {
  name: string
  method: Method
  /** Etkin query parametrelerini de içerir. */
  url: string
  /** Tablo görünümü; kapalı parametreler yalnızca burada durur. */
  params: KeyValue[]
  headers: KeyValue[]
  auth: Auth
  /** `fields` form ve multipart gövdesinde kullanılır. */
  body: {
    type: BodyType
    /** GraphQL'de sorgu metni. */
    content: string
    fields: KeyValue[]
    /** Yalnızca GraphQL: JSON metni. */
    variables?: string
    operationName?: string
  }
}

export interface SavedRequest { path: string; folder: string; request: ApiRequest }
export interface Workspace { root: string; requests: SavedRequest[]; errors: string[] }

export interface Variable {
  id: string
  key: string
  /** Gizli değişkenlerde arayüze her zaman boş gelir. */
  value: string
  secret: boolean
  hasSecret?: boolean
}
export interface Environment { id: string; name: string; variables: Variable[] }
export interface EnvState { environments: Environment[]; activeId: string | null }

export interface ApiResponse {
  ok: true
  status: number
  statusText: string
  headers: [string, string][]
  body: string
  binary: boolean
  /** Ağdan gelen gövde boyutu (sıkıştırılmış olabilir). */
  size: number
  ms: number
  warnings: string[]
}
export interface ApiFailure { ok: false; error: string; ms: number }
export type SendResult = ApiResponse | ApiFailure

export interface SseEvent { event: string; data: string; id?: string; time: number }
/** Yanıt text/event-stream ise, istek bitmeden arayüze gönderilir. */
export type StreamMessage =
  | { type: 'open'; status: number; statusText: string; headers: [string, string][] }
  | { type: 'events'; events: SseEvent[] }

export interface HistoryEntry { id: string; time: number; request: ApiRequest; status: number | null; ms: number }

export interface RealtimeConfig {
  kind: 'websocket' | 'signalr' | 'socketio'
  url: string
  headers: KeyValue[]
  auth: Auth
  /** SignalR: virgülle ayrılmış, dinlenecek olay adları. */
  events: string
  /** Socket.IO: el sıkışmada gönderilen `auth` nesnesi (JSON metni). */
  handshake: string
  /** Socket.IO: sunucu yolu; boşsa /socket.io. */
  path: string
}
export interface RealtimeEvent {
  kind: 'status' | 'in' | 'out' | 'info' | 'error'
  status?: 'connecting' | 'connected' | 'closed'
  label?: string
  text: string
  time: number
}

export interface AccountState {
  server: string
  user: { email: string; name: string } | null
  /** Açık klasörün bağlı olduğu koleksiyon. */
  link: { name: string; lastSync: number | null } | null
}
export interface RemoteWorkspace { id: string; name: string }
/** null: o tarafta silinmiş. */
export interface SyncConflict { path: string; local: unknown; remote: unknown }
export interface SyncResult {
  pulled: number
  pushed: number
  conflicts: SyncConflict[]
  /** Doluysa hiçbir şey yapılmadı: bu kadar dosyanın sunucudan silinmesi onay bekliyor. */
  confirmDeletes?: number
}

export interface PingoApi {
  loadWorkspace(): Promise<Workspace>
  /** Kullanıcının seçtiği dosyanın yolu; yalnızca böyle seçilen dosyalar gönderilebilir. */
  pickFile(): Promise<string | null>
  chooseWorkspace(): Promise<Workspace | null>
  saveRequest(path: string | null, folder: string, request: ApiRequest): Promise<SavedRequest>
  deleteRequest(path: string): Promise<void>
  loadEnvs(): Promise<EnvState>
  saveEnvs(state: EnvState): Promise<EnvState>
  send(id: string, request: ApiRequest): Promise<SendResult>
  /** Geçmişe yazmadan gönderir (GraphQL şeması için). */
  introspect(request: ApiRequest): Promise<SendResult>
  cancel(id: string): Promise<void>
  loadHistory(): Promise<HistoryEntry[]>
  clearHistory(): Promise<void>
  realtimeConnect(config: RealtimeConfig): Promise<void>
  realtimeSend(text: string, method: string, ack: boolean): Promise<void>
  realtimeDisconnect(): Promise<void>
  account(): Promise<AccountState>
  /** name null ise giriş, değilse kayıt. */
  signIn(server: string, email: string, password: string, name: string | null): Promise<AccountState>
  signOut(): Promise<AccountState>
  remoteWorkspaces(): Promise<RemoteWorkspace[]>
  linkWorkspace(id: string | null, name: string): Promise<AccountState>
  unlinkWorkspace(): Promise<AccountState>
  sync(confirmDeletes: boolean): Promise<SyncResult>
  resolveConflict(path: string, keep: 'local' | 'remote'): Promise<void>
}

/** Arayüzün gördüğü köprü: çağrılar + olay aboneliği. */
export interface PingoBridge extends PingoApi {
  onRealtime(listener: (e: RealtimeEvent) => void): () => void
  onStream(listener: (m: StreamMessage & { id: string }) => void): () => void
  onMenu(listener: (command: MenuCommand) => void): () => void
}
