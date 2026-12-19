import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { createLocalDesktopTransport, getAccountDesktopTransport, entryKind, useDesktopAccount, clearToken, hasTokenPair, onTokenCleared, onTokenSessionChanged } from '@/features/desktop/entry'
import type { DesktopTransport } from '@/features/desktop/transport/types'
import { LocalDirectDesktopTransport } from '@/features/desktop/transport/localDirect'
import { parseLocalDirectAddress, type LocalDirectSummary } from '@/api/localDirect'
import type { BrowserDownloadState, LocalBridgeHello } from '@/api/desktopBridge'
import {
  DesktopClientError,
  createDesktopInstance,
  createIdempotencyKey,
  captureDesktopRequestContext,
  isDesktopRequestContextCurrent,
  createGuestSession,
  readStoredGuestToken,
  storeGuestToken,
  registerGuestSessionUnloadRevoke,
  revokeGuestSession,
  setDesktopIdentity,
  setDesktopRequestContext,
  clearDesktopIdentity,
  deleteDesktopInstance,
  listProfiles,
  createProfile,
  updateProfile,
  deleteProfile,
  listHostKeys,
  deleteHostKey,
  startConnectionAttempt,
  confirmAttemptHostKey,
  authenticateConnectionAttempt,
  cancelConnectionAttempt,
  closeActiveConnection,
  closeTerminalSession,
  listOperations,
  cancelOperation,
  respondOperationChallenge,
  confirmNetworkCheckpoint,
  rollbackNetworkCheckpoint,
  reconcileSystemOperation,
  resolveNetworkOperation,
  createRemoteEntry,
  deleteRemoteEntry,
  transferRemoteEntry,
  type HostKeyRecord,
  type ConnectionAttemptDto,
  type ActiveConnectionDto,
  type CapabilityDescriptor,
  type CapabilityId,
  type TerminalDto,
  type OperationDto,
  type DesktopRequestContext,
  type FileEntryDto
} from '@/api/desktop'
import { useDesktopUploadsStore } from '@/stores/desktopUploads'
import { readLocalProfiles, writeLocalProfiles, localProfilesArePersistent, validateConnectionTarget, type ConnectionProfile, type LocalDesktopProfile } from '@/features/desktop/shell/localProfiles'
import {
  DESKTOP_APP_REGISTRY,
  type DesktopAppId
} from '@/features/desktop/shell/AppRegistry'
import {
  clampWindowRect,
  computeInitialWindowRect,
  snappedWindowRect,
  type ViewportBounds,
  type WindowRect
} from '@/features/desktop/windows/WindowController'
import {
  runUnifiedCloseGuard,
  type CloseGuardItem,
  type CloseSource
} from '@/features/desktop/shell/requestClose'
import {
  sharedDesktopRuntime,
  type DesktopServerEventFrame
} from '@/features/desktop/runtime/DesktopRuntime'
import {
  DEFAULT_TILES, DEFAULT_DESKTOP_SHORTCUTS, DEFAULT_TASKBAR_PINS,
  MAX_TRAY_PINS, TILE_LAYOUT_KEY, TRAY_PINS_KEY, DESKTOP_SHORTCUTS_KEY, TASKBAR_PINS_KEY,
  TERMINAL_FONT_KEY, FILES_SHOW_HIDDEN_KEY,
  isResizableTileId,
  normalizeTileLayout, normalizeTrayPins, restoreTrayPins, normalizeDesktopShortcuts, normalizeTaskbarPins,
  normalizeTerminalFontSize, normalizeFilesShowHidden,
  readDesktopPreference, writeDesktopPreference,
  type DesktopShortcutId, type TaskbarPinId, type DesktopTile, type TileId, type TileSize, type TrayPin
} from '@/features/desktop/shell/desktopPreferences'

export interface DesktopEditorDocument {
  id: string
  path: string
  untitled?: boolean
  label?: string
  connectionId: string | null
  target: ActiveConnectionDto['target'] | null
  dirty: boolean
  saveHandler?: (() => Promise<boolean>) | null
}

export interface DesktopFileClipboard {
  connectionId: string
  mode: 'copy' | 'cut'
  entry: FileEntryDto
}

export type TerminalFileWrite =
  | { action: 'create'; directory: string; name: string; kind: 'file' | 'directory' }
  | { action: 'delete'; path: string }
  | { action: 'transfer'; sourcePath: string; targetDirectory: string; targetName?: string; mode: 'copy' | 'cut' }

export interface DesktopWindowInstance {
  documents?: DesktopEditorDocument[]
  activeDocumentId?: string
  connectionId: string | null
  windowId: string
  appId: DesktopAppId
  title: string
  subtitle: string
  icon: string
  state: 'normal' | 'minimized' | 'maximized' | 'snapped-left' | 'snapped-right'
  minimizedFrom?: Exclude<DesktopWindowInstance['state'], 'minimized'>
  zIndex: number
  rect: WindowRect
  restoreRect: WindowRect | null
  dirty: boolean
  dirtyReason: string | null
  saveHandler?: (() => Promise<boolean>) | null
  payload: {
    terminalId?: string
    path?: string
    entry?: FileEntryDto
    initialTab?: string
  }
}

export interface ActiveChallengeModal {
  challengeId: string
  operationId: string
  connectionId: string
  kind: string
  deviceId: string
  displayValue: string | null
  serviceUuid?: string | null
  expiresAt: number
}
export interface PairingDisplay {
  operationId: string
  deviceId: string
  kind: string
  displayValue: string
  entered: number | null
}

const CLIENT_INSTANCE_STORAGE_KEY = 'chery_desktop_client_instance_id'
const ACTIVE_TERMINAL_STATES = new Set([
  'queued',
  'running',
  'awaiting-user',
  'transferring',
  'verifying',
  'committing'
])

function getOrCreateClientInstanceId(): string {
  if (entryKind === 'local-web') return localWebClientId ||= `document_${createIdempotencyKey()}`
  if (typeof sessionStorage !== 'undefined') {
    try {
      const existing = sessionStorage.getItem(CLIENT_INSTANCE_STORAGE_KEY)
      if (existing) return existing
      const next = `tab_${createIdempotencyKey()}`
      sessionStorage.setItem(CLIENT_INSTANCE_STORAGE_KEY, next)
      return next
    } catch {
      return fallbackClientId ||= `tab_${createIdempotencyKey()}`
    }
  }
  return fallbackClientId ||= `tab_${createIdempotencyKey()}`
}
let localWebClientId = ''
let fallbackClientId = ''

export const useDesktopStore = defineStore('desktop', () => {
  const uploads = useDesktopUploadsStore()
  const account = useDesktopAccount()
  const accountSource = entryKind === 'local-web' ? 'local-account' : 'account'
  const fileCreations = ref<{ id: string; windowId?: string; path: string }[]>([])
  const fileClipboard = ref<DesktopFileClipboard | null>(null)
  // Keep credentials outside Pinia's serializable clipboard state.
  const fileClipboardContexts = new WeakMap<DesktopFileClipboard, { context: DesktopRequestContext; desktopId: string; generation: number }>()
  let untitledCounter = 0
  const desktopId = ref<string | null>(null)
  const initializing = ref(false)
  const authMode = ref<'account' | 'guest' | 'local' | null>(null)
  // Best-effort guest session release when the tab hides (close or reload).
  registerGuestSessionUnloadRevoke(() => authMode.value === 'guest')
  const savedMethod = readDesktopPreference('chery-desktop-transport:v1')
  const connectionMethod = ref<'cloud' | 'local-extension' | 'local-web' | 'local-direct'>(entryKind === 'local-web' ? 'local-web' : savedMethod === 'local-extension' || savedMethod === 'local-direct' ? savedMethod : 'cloud')
  const directAccess = ref<{ state: 'unchecked' | 'checking' | 'ready' | 'interrupted' | 'unavailable'; message: string; origin: string; summary?: LocalDirectSummary }>({ state: 'unchecked', message: '填写映射服务地址与访问密钥后连接；尚未连接 SSH', origin: '' })
  const directAddressPreference = ref(readDirectAddressPreference())
  function readDirectAddressPreference() {
    const saved = readDesktopPreference('chery-desktop-direct-origin:v1')
    try { return parseLocalDirectAddress(typeof saved === 'string' ? saved : 'http://127.0.0.1:17865').origin }
    catch { return 'http://127.0.0.1:17865' }
  }
  const localAccess = ref<{ state: 'unchecked' | 'checking' | 'ready' | 'unavailable' | 'interrupted'; message: string; hello?: LocalBridgeHello }>({ state: 'unchecked', message: '使用本机直连前，请确认扩展和本地程序已准备好' })
  const browserDownloads = ref<Record<string, BrowserDownloadState>>({})
  let localTransport: DesktopTransport | null = null
  let localProbe = 0
  const downloadChecks = new Set<string>()
  const identityError = ref('')
  const sessionNotice = ref('')
  const profileScope = account.profileScope
  const canSaveAccountProfiles = account.canSaveAccountProfiles
  const canSaveCloudProfiles = canSaveAccountProfiles // Website compatibility; standalone labels use account semantics.
  const browserProfilesPersistent = ref(true)
  const profileEpoch = ref(0)
  const configurationIdentity = computed(() => `${profileScope.value}:${profileEpoch.value}`)
  const profiles = ref<ConnectionProfile[]>([])
  const profilesLoading = ref(false)
  const profilesError = ref('')
  const profileRequests = new Set<AbortController>()
  let profilesRevision = 0
  let profileLoad = 0
  const hostKeys = ref<HostKeyRecord[]>([])
  const activeAttempt = ref<ConnectionAttemptDto | null>(null)
  const loginDraft = ref<{ profileId: string; label: string; host: string; port: number | string; username: string; rememberHostKey: boolean } | null>(null)
  const activeConnection = ref<ActiveConnectionDto | null>(null)
  const lastTarget = ref<ActiveConnectionDto['target'] | null>(null)
  const capabilities = ref<CapabilityDescriptor[]>([])
  const terminals = ref<TerminalDto[]>([])
  const operations = ref<OperationDto[]>([])
  const operationsSyncError = ref('')
  const windows = ref<DesktopWindowInstance[]>([])
  const focusedWindowId = ref<string | null>(null)
  const zCounter = ref(100)
  const launcherVisible = ref(false)
  const homeVisible = ref(true)
  const closePending = ref(false)
  const trayPins = ref(restoreTrayPins())
  const tileLayout = ref(normalizeTileLayout(readDesktopPreference(TILE_LAYOUT_KEY)))
  const desktopShortcuts = ref(normalizeDesktopShortcuts(readDesktopPreference(DESKTOP_SHORTCUTS_KEY)))
  const taskbarPins = ref(normalizeTaskbarPins(readDesktopPreference(TASKBAR_PINS_KEY)))
  const terminalFontSize = ref(normalizeTerminalFontSize(readDesktopPreference(TERMINAL_FONT_KEY)))
  const filesShowHidden = ref(normalizeFilesShowHidden(readDesktopPreference(FILES_SHOW_HIDDEN_KEY)))
  const activeChallenge = ref<ActiveChallengeModal | null>(null)
  const pairingDisplay = ref<PairingDisplay | null>(null)
  const viewport = ref<ViewportBounds>({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
    topReserved: 0,
    bottomReserved: 56
  })

  let unsubscribeRuntime: (() => void) | null = null
  let initialization: Promise<string> | null = null
  let lifecycle = 0
  let cancelledConnectionId: string | null = null
  let geometryKey = 'chery-desktop-window-geometry:v1:local'
  let geometryTemplates: Partial<Record<DesktopAppId, WindowRect>> = {}
  let pendingConnectionAction: Promise<unknown> | null = null
  let cancellingConnection = false
  let connectionCancellationRequested = false
  let loginActionEpoch = 0
  let sessionSecret: { host: string; port: number; username: string; password: string } | null = null
  const reconnecting = ref(false)

  function resetConnectionProfiles() {
    loginDraft.value = null
    profileEpoch.value++
    profilesRevision++
    profileLoad++
    for (const request of profileRequests) request.abort()
    profileRequests.clear()
    profiles.value = readLocalProfiles(profileScope.value)
    profilesLoading.value = false
    profilesError.value = ''
  }
  watch(profileScope, (_scope, previous) => {
    resetConnectionProfiles()
    if (previous !== undefined && entryKind !== 'local-web' && (localTransport || authMode.value === 'local' || (initializing.value && connectionMethod.value !== 'cloud'))) void shutdownDesktopInstance()
  }, { flush: 'sync', immediate: true })

  async function detectLocalConnection() {
    if (entryKind === 'local-web') throw new Error('独立版无需扩展检测，请登录本地账号')
    if (connectionMethod.value === 'local-direct') throw new Error('本地映射请填写地址和访问密钥，不使用扩展检测')
    if (authMode.value === 'local' && desktopId.value) return localAccess.value
    const probe = ++localProbe
    const previous = localTransport
    localTransport = null
    await previous?.release().catch(() => {})
    if (probe !== localProbe) return localAccess.value
    const transport = createLocalDesktopTransport()
    localTransport = transport
    localAccess.value = { state: 'checking', message: '正在检测扩展与本地程序…' }
    try {
      const hello = await transport.probe!(getOrCreateClientInstanceId())
      if (probe !== localProbe || localTransport !== transport) return localAccess.value
      const state = hello.runtime.state
      localAccess.value = { state: state === 'ready' ? 'ready' : 'unavailable', hello,
        message: state === 'ready' ? '本机直连已就绪（尚未连接 SSH）' : state === 'not-paired' ? '请从本地托盘复制配对码，并在扩展设置中完成配对' : state === 'incompatible' ? '本地配对实例或版本不匹配，请重新配对或更新' : '本地程序未运行或端口不一致' }
    } catch (error) {
      if (probe === localProbe) localAccess.value = { state: 'unavailable', message: error instanceof Error ? error.message : '无法检测本机直连' }
    }
    return localAccess.value
  }

  async function switchConnectionMethod(method: 'cloud' | 'local-extension' | 'local-direct') {
    if (entryKind === 'local-web') throw new Error('独立版只使用随包本地服务')
    if (!['cloud', 'local-extension', 'local-direct'].includes(method)) throw new Error('连接方式无效')
    if (method === connectionMethod.value) return true
    if (closePending.value || initializing.value || pendingConnectionAction) throw new Error('正在处理连接，请稍后切换')
    const generation = lifecycle
    if (!await confirmBeforeDesktopLeave('route-leave')) return false
    if (generation !== lifecycle) return false
    if (!await shutdownDesktopInstance({ requireServerConfirmation: true })) return false
    connectionMethod.value = method
    writeDesktopPreference('chery-desktop-transport:v1', method)
    if (method === 'local-extension') await detectLocalConnection()
    return true
  }

  async function connectDirectService(address: string, accessKey: string, inputCurrent: () => boolean = () => true) {
    if (entryKind !== 'website' || connectionMethod.value !== 'local-direct') throw new Error('请先选择本地连接（无需插件）')
    const { origin } = parseLocalDirectAddress(address)
    if (closePending.value || initializing.value || pendingConnectionAction || directAccess.value.state === 'checking') throw new Error('正在处理连接，请稍后重试')
    if (directAccess.value.state === 'ready' && directAccess.value.origin === origin) throw new Error('此映射已经准入；如需更换密钥，请先断开')
    const generation = lifecycle, identity = configurationIdentity.value
    try {
      if (!await confirmBeforeDesktopLeave('route-leave')) return false
      if (generation !== lifecycle || identity !== configurationIdentity.value || !inputCurrent()) return false
      if (!await shutdownDesktopInstance({ requireServerConfirmation: true })) return false
      if (identity !== configurationIdentity.value || !inputCurrent() || connectionMethod.value !== 'local-direct') return false
      const transport = new LocalDirectDesktopTransport(origin), probe = ++localProbe
      localTransport = transport
      directAccess.value = { state: 'checking', origin, message: `正在访问 ${origin}，请留意浏览器本地网络权限提示…` }
      transport.onClosed(error => {
        if (localTransport !== transport) return
        directAccess.value = { ...directAccess.value, state: 'interrupted', message: error.message }
        if (desktopId.value || initializing.value) invalidateDesktopAccess(error.message)
      })
      try {
        const summary = await transport.connect(accessKey, getOrCreateClientInstanceId())
        accessKey = ''
        if (probe !== localProbe || localTransport !== transport || identity !== configurationIdentity.value || !inputCurrent()) { await transport.release(); return false }
        directAddressPreference.value = origin
        writeDesktopPreference('chery-desktop-direct-origin:v1', origin)
        directAccess.value = { state: 'ready', origin, summary, message: '映射已准入，尚未连接 SSH；请选择匹配的入口去登录' }
        return true
      } catch (error) {
        await transport.release()
        if (probe === localProbe && localTransport === transport) {
          localTransport = null
          directAccess.value = { state: 'unavailable', origin, message: error instanceof Error ? error.message : '本地准入失败' }
        }
        throw error
      }
    } finally { accessKey = '' }
  }
  async function cancelDirectAdmission() {
    if (directAccess.value.state !== 'checking') return
    const transport = localTransport
    localProbe++
    localTransport = null
    directAccess.value = { state: 'unchecked', origin: directAccess.value.origin, message: '已取消本地准入，重新连接时请填写访问密钥' }
    await transport?.release()
  }
  async function disconnectDirectService() {
    const generation = lifecycle
    if (!await confirmBeforeDesktopLeave('route-leave') || generation !== lifecycle) return false
    return shutdownDesktopInstance({ requireServerConfirmation: directAccess.value.state === 'ready' })
  }
  function assertDirectTarget(host: string, port: number) {
    if (connectionMethod.value !== 'local-direct') return
    if (!(localTransport instanceof LocalDirectDesktopTransport) || directAccess.value.state !== 'ready') throw new Error('请先连接本地服务并填写映射访问密钥，再去登录 SSH')
    localTransport.assertTarget(host, port)
  }

  async function profileRequest<T>(action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController()
    profileRequests.add(controller)
    try { return await action(controller.signal) }
    finally { profileRequests.delete(controller) }
  }

  const canEnterDesktopSession = computed(() => !!loginDraft.value || isConnected.value || activeConnection.value?.state === 'offline' || windows.value.length > 0 ||
    !!activeAttempt.value && ['awaiting-host-confirmation', 'awaiting-password', 'authenticating'].includes(activeAttempt.value.state))

  function setTrayPin(pin: TrayPin, enabled: boolean): boolean {
    const existing = trayPins.value.includes(pin)
    if (enabled && !existing && trayPins.value.length >= MAX_TRAY_PINS) return false
    if (enabled && !existing) trayPins.value = [...trayPins.value, pin]
    if (!enabled && existing) trayPins.value = trayPins.value.filter((item) => item !== pin)
    writeDesktopPreference(TRAY_PINS_KEY, trayPins.value)
    return true
  }

  function setTrayPinsOrder(next: TrayPin[]): void {
    trayPins.value = normalizeTrayPins(next)
    writeDesktopPreference(TRAY_PINS_KEY, trayPins.value)
  }

  function setDesktopShortcutVisible(id: DesktopShortcutId, enabled: boolean): void {
    const existing = desktopShortcuts.value.includes(id)
    if (enabled && !existing) desktopShortcuts.value = normalizeDesktopShortcuts([...desktopShortcuts.value, id])
    if (!enabled && existing) desktopShortcuts.value = desktopShortcuts.value.filter((item) => item !== id)
    writeDesktopPreference(DESKTOP_SHORTCUTS_KEY, desktopShortcuts.value)
  }

  function setDesktopShortcutsOrder(next: DesktopShortcutId[]): void {
    desktopShortcuts.value = normalizeDesktopShortcuts(next)
    writeDesktopPreference(DESKTOP_SHORTCUTS_KEY, desktopShortcuts.value)
  }

  function resetDesktopShortcuts(): void {
    desktopShortcuts.value = [...DEFAULT_DESKTOP_SHORTCUTS]
    writeDesktopPreference(DESKTOP_SHORTCUTS_KEY, desktopShortcuts.value)
  }

  function setTaskbarPin(id: TaskbarPinId, enabled: boolean): void {
    const existing = taskbarPins.value.includes(id)
    if (enabled && !existing) taskbarPins.value = normalizeTaskbarPins([...taskbarPins.value, id])
    if (!enabled && existing) taskbarPins.value = taskbarPins.value.filter((item) => item !== id)
    writeDesktopPreference(TASKBAR_PINS_KEY, taskbarPins.value)
  }

  function setTaskbarPinsOrder(next: TaskbarPinId[]): void {
    taskbarPins.value = normalizeTaskbarPins(next)
    writeDesktopPreference(TASKBAR_PINS_KEY, taskbarPins.value)
  }

  function moveTile(id: TileId, targetIndex: number): void {
    const index = tileLayout.value.findIndex((tile) => tile.id === id)
    if (index < 0 || !Number.isInteger(targetIndex)) return
    const next = [...tileLayout.value]
    const [tile] = next.splice(index, 1)
    next.splice(Math.max(0, Math.min(targetIndex, next.length)), 0, tile)
    tileLayout.value = next
    writeDesktopPreference(TILE_LAYOUT_KEY, next)
  }

  function setTileLayoutOrder(next: DesktopTile[]): void {
    tileLayout.value = normalizeTileLayout(next)
    writeDesktopPreference(TILE_LAYOUT_KEY, tileLayout.value)
  }

  function resizeTile(id: TileId, size: TileSize): void {
    if (!isResizableTileId(id) || !(['1x1', '2x1', '2x2'] as string[]).includes(size)) return
    tileLayout.value = tileLayout.value.map((tile) => tile.id === id ? { ...tile, size } : tile)
    writeDesktopPreference(TILE_LAYOUT_KEY, tileLayout.value)
  }

  function resetTileLayout(): void {
    tileLayout.value = DEFAULT_TILES.map((tile) => ({ ...tile }))
    writeDesktopPreference(TILE_LAYOUT_KEY, tileLayout.value)
  }

  function setTerminalFontSize(size: number): void {
    const normalized = normalizeTerminalFontSize(size)
    terminalFontSize.value = normalized
    writeDesktopPreference(TERMINAL_FONT_KEY, normalized)
  }

  function setFilesShowHidden(show: boolean): void {
    const normalized = normalizeFilesShowHidden(show)
    filesShowHidden.value = normalized
    writeDesktopPreference(FILES_SHOW_HIDDEN_KEY, normalized)
  }

  const isConnected = computed(
    () =>
      activeConnection.value !== null &&
      ['connected', 'degraded'].includes(activeConnection.value.state)
  )
  watch(() => `${desktopId.value}|${activeConnection.value?.connectionId}|${isConnected.value}`, (value, previous) => {
    if (value !== previous && uploads.items.length) uploads.invalidate()
  }, { flush: 'sync' })

  const capabilitiesMap = computed(() => {
    const map = new Map<CapabilityId, CapabilityDescriptor>()
    for (const cap of capabilities.value) {
      map.set(cap.id, cap)
    }
    return map
  })

  const activeOperationsCount = computed(
    () => operations.value.filter((op) => ACTIVE_TERMINAL_STATES.has(op.state)).length
  )

  const pendingNetworkCheckpointOp = computed(
    () =>
      operations.value.find(
        (op) =>
          op.kind.startsWith('network.') && !op.result?.manuallyResolved &&
          (op.state === 'awaiting-user' || op.state === 'unknown')
      ) || null
  )

  function getCapability(id: CapabilityId): CapabilityDescriptor | null {
    return capabilitiesMap.value.get(id) || null
  }

  function handleRuntimeFrame(frame: DesktopServerEventFrame) {
    if (frame.type === 'transport.download') {
      const change = frame.payload as unknown as BrowserDownloadState
      browserDownloads.value = { ...browserDownloads.value, [change.operationId]: change }
      if (change.state === 'complete' && !downloadChecks.has(change.operationId)) {
        downloadChecks.add(change.operationId)
        const generation = lifecycle
        setTimeout(() => { if (generation === lifecycle) void refreshOperations().catch(() => {}) }, 5000)
      }
      return
    }
    if (frame.type === 'ready' || frame.type === 'transport.resync') {
      void refreshOperations().catch(() => {}) // Lost control events are recovered from the durable task snapshot.
      return
    }
    if (frame.type === 'transport.closed') {
      if (authMode.value === 'local') {
        sessionSecret = null
        activeAttempt.value = null
        const message = typeof frame.payload.message === 'string' && frame.payload.message ? frame.payload.message : '本地连接通道已中断，SSH会话已结束；草稿可先复制，再重新连接'
        if (connectionMethod.value === 'local-direct') directAccess.value = { ...directAccess.value, state: 'interrupted', message }
        else localAccess.value = { state: 'interrupted', message }
        identityError.value = message
      }
      uploads.invalidate()
      operationsSyncError.value = '控制连接已中断，任务状态待重新核对'
      if (activeConnection.value) activeConnection.value = { ...activeConnection.value, state: 'offline' }
      activeChallenge.value = null
      pairingDisplay.value = null
      terminals.value = terminals.value.map((term) => ({ ...term, state: 'closed' }))
      return
    }
    if (frame.type === 'auth.revoked') {
      sessionSecret = null
      if (entryKind === 'local-web') { clearToken(); return }
      if (authMode.value === 'guest' || authMode.value === 'local') {
        uploads.clear()
        const message = connectionMethod.value === 'local-direct' ? '本地映射会话已到期或凭据被撤销；连接已关闭，草稿可先复制。请重新填写访问密钥连接。' : authMode.value === 'local' ? '本地会话已到期或配对被撤销；连接已关闭，草稿可先复制。请重新连接。' : '访客会话已到期或撤销；连接已关闭，请重新打开桌面。未保存的草稿可先复制。'
        identityError.value = message
        if (connectionMethod.value === 'local-direct') directAccess.value = { ...directAccess.value, state: 'interrupted', message }
        sharedDesktopRuntime.dispose()
        activeConnection.value = null
        activeAttempt.value = null
        terminals.value = []
        if (authMode.value === 'guest') { storeGuestToken(null); setDesktopIdentity('guest') }
        else void localTransport?.release().catch(() => {})
      } else clearToken()
      return
    }
    if (frame.type === 'auth.expiring' && authMode.value === 'guest') {
      sessionNotice.value = '访客会话即将到期；请保存文件并结束任务。会话不可自动续期。'
      return
    }
    if (frame.type === 'attempt.changed') {
      const dto = frame.payload as unknown as ConnectionAttemptDto
      if (dto.state === 'failed') sessionSecret = null
      activeAttempt.value = dto
      return
    }

    if (frame.type === 'connection.changed') {
      const dto = frame.payload as unknown as ActiveConnectionDto
      const wasConnected = isConnected.value
      if (dto.connectionId === cancelledConnectionId && dto.state !== 'closed') return
      if (activeConnection.value && activeConnection.value.connectionId !== dto.connectionId) return
      if (dto.state !== 'closed') lastTarget.value = dto.target
      if (dto.state === 'closed') {
        if (activeConnection.value?.connectionId === dto.connectionId) {
          uploads.invalidate()
          activeConnection.value = null
          capabilities.value = []
          terminals.value = []
          activeChallenge.value = null
          pairingDisplay.value = null
        }
      } else {
        activeConnection.value = dto
        if (['connected', 'degraded'].includes(dto.state)) {
          if (!wasConnected) {
            homeVisible.value = true
            launcherVisible.value = false
          }
        }
      }
      return
    }

    if (frame.type === 'capabilities.changed') {
      const items = (frame.payload?.capabilities as CapabilityDescriptor[] | undefined) || []
      if (activeConnection.value && frame.connectionId === activeConnection.value.connectionId) {
        capabilities.value = items
      }
      return
    }

    if (
      frame.type === 'terminal.ready' ||
      frame.type === 'terminal.state' ||
      frame.type === 'terminal.exit'
    ) {
      if (frame.connectionId !== activeConnection.value?.connectionId) return
      if (frame.type === 'terminal.exit') {
        const terminal = terminals.value.find((item) => item.terminalId === frame.terminalId && item.connectionId === frame.connectionId)
        if (terminal) {
          terminal.state = 'exited'
          terminal.exitCode = typeof frame.payload.exitCode === 'number' ? frame.payload.exitCode : null
          terminal.signal = typeof frame.payload.signal === 'string' ? frame.payload.signal : null
        }
        return
      }
      const dto = frame.payload as unknown as TerminalDto
      const idx = terminals.value.findIndex((t) => t.terminalId === dto.terminalId)
      if (idx >= 0) {
        terminals.value[idx] = { ...terminals.value[idx], ...dto }
      } else if (dto.terminalId) {
        terminals.value.push(dto)
      }
      return
    }

    if (frame.type === 'operation.changed') {
      const dto = frame.payload as unknown as OperationDto
      upsertOperation(dto)
      return
    }

    if (frame.type === 'challenge.created') {
      if (!activeConnection.value || frame.connectionId !== activeConnection.value.connectionId) return
      const p = frame.payload as unknown as ActiveChallengeModal
      activeChallenge.value = p
      return
    }

    if (frame.type === 'pairing.display') {
      if (!activeConnection.value || frame.connectionId !== activeConnection.value.connectionId) return
      const p = (frame.payload || {}) as Record<string, unknown>
      if (p.closed) {
        if (!p.operationId || pairingDisplay.value?.operationId === p.operationId) pairingDisplay.value = null
      } else if (typeof p.operationId === 'string' && typeof p.deviceId === 'string' && typeof p.kind === 'string' && typeof p.displayValue === 'string') {
        pairingDisplay.value = { operationId: p.operationId, deviceId: p.deviceId, kind: p.kind, displayValue: p.displayValue, entered: typeof p.entered === 'number' ? p.entered : null }
      }
      return
    }

    if (frame.type === 'challenge.closed') {
      const cid = frame.payload?.challengeId as string | undefined
      if (activeChallenge.value && (!cid || activeChallenge.value.challengeId === cid)) {
        activeChallenge.value = null
      }
    }
  }

  function upsertOperation(op: OperationDto) {
    const idx = operations.value.findIndex((item) => item.operationId === op.operationId)
    if (idx >= 0) {
      if (operations.value[idx].seq > op.seq) return
      operations.value[idx] = op
    } else {
      operations.value.unshift(op)
    }
    uploads.updateOperation(op)
  }

  async function createFileEntry(windowId: string | undefined, payload: { directory: string; name: string; kind: 'file' | 'directory' }) {
    if (!desktopId.value || !activeConnection.value || !isConnected.value || closePending.value) throw new Error('连接不可用或正在关闭')
    const id = createIdempotencyKey()
    const generation = lifecycle
    const connectionId = activeConnection.value.connectionId
    const desktop = desktopId.value, context = captureDesktopRequestContext()
    fileCreations.value.push({ id, windowId, path: `${payload.directory}/${payload.name}` })
    try {
      const operation = await createRemoteEntry(desktop, connectionId, payload, id, context)
      if (generation === lifecycle && desktopId.value === desktop && activeConnection.value?.connectionId === connectionId && isDesktopRequestContextCurrent(context)) upsertOperation(operation)
      return operation
    } finally { fileCreations.value = fileCreations.value.filter(item => item.id !== id) }
  }

  async function writeTerminalFile(
    owner: { windowId: string; desktopId: string; connectionId: string; context: DesktopRequestContext },
    write: TerminalFileWrite
  ) {
    const { windowId, desktopId: desktop, connectionId, context } = owner
    const generation = lifecycle
    const owns = () => generation === lifecycle && desktopId.value === desktop &&
      activeConnection.value?.connectionId === connectionId && isDesktopRequestContextCurrent(context)
    if (!owns() || !isConnected.value || closePending.value) throw new DesktopClientError(409, 'INVALID_STATE', '原终端连接不可用或正在关闭')
    const id = createIdempotencyKey()
    const path = write.action === 'create' ? `${write.directory.replace(/\/$/, '')}/${write.name}` : write.action === 'delete' ? write.path
      : `${write.targetDirectory.replace(/\/$/, '')}/${write.targetName ?? write.sourcePath.split('/').pop()}`
    fileCreations.value.push({ id, windowId, path })
    try {
      const operation = write.action === 'create'
        ? await createRemoteEntry(desktop, connectionId, { directory: write.directory, name: write.name, kind: write.kind }, id, context)
        : write.action === 'delete'
          ? await deleteRemoteEntry(desktop, connectionId, { path: write.path }, id, context)
          : await transferRemoteEntry(desktop, connectionId, {
            sourcePath: write.sourcePath, targetDirectory: write.targetDirectory, targetName: write.targetName, mode: write.mode
          }, id, context)
      if (owns()) upsertOperation(operation)
      return operation
    } finally { fileCreations.value = fileCreations.value.filter(item => item.id !== id) }
  }

  function setFileClipboard(mode: 'copy' | 'cut', entry: FileEntryDto) {
    if (!desktopId.value || !activeConnection.value || !isConnected.value || closePending.value) return
    fileClipboard.value = {
      connectionId: activeConnection.value.connectionId,
      mode,
      entry: { ...entry }
    }
    fileClipboardContexts.set(fileClipboard.value, { context: captureDesktopRequestContext(), desktopId: desktopId.value, generation: lifecycle })
  }

  function clearFileClipboard() {
    fileClipboard.value = null
  }

  async function deleteFileEntry(windowId: string | undefined, path: string) {
    if (!desktopId.value || !activeConnection.value || !isConnected.value || closePending.value) throw new Error('连接不可用或正在关闭')
    const id = createIdempotencyKey()
    const generation = lifecycle
    const connectionId = activeConnection.value.connectionId
    const desktop = desktopId.value, context = captureDesktopRequestContext(), clip = fileClipboard.value
    fileCreations.value.push({ id, windowId, path })
    try {
      const operation = await deleteRemoteEntry(desktop, connectionId, { path }, id, context)
      if (generation === lifecycle && desktopId.value === desktop && activeConnection.value?.connectionId === connectionId && isDesktopRequestContextCurrent(context)) {
        upsertOperation(operation)
        if (clip && fileClipboard.value === clip && (clip.entry.path === path || clip.entry.path.startsWith(`${path}/`))) {
          fileClipboard.value = null
        }
      }
      return operation
    } finally {
      fileCreations.value = fileCreations.value.filter(item => item.id !== id)
    }
  }

  async function pasteFileClipboard(windowId: string | undefined, targetDirectory: string) {
    if (!desktopId.value || !activeConnection.value || !isConnected.value || closePending.value) throw new Error('连接不可用或正在关闭')
    const clip = fileClipboard.value
    if (!clip || clip.connectionId !== activeConnection.value.connectionId) throw new Error('剪贴板为空或连接已切换')
    const owner = fileClipboardContexts.get(clip)
    if (!owner || owner.generation !== lifecycle || owner.desktopId !== desktopId.value || !isDesktopRequestContextCurrent(owner.context)) throw new Error('剪贴板所属身份已失效，请重新复制或剪切')
    const id = createIdempotencyKey()
    const generation = lifecycle
    const connectionId = activeConnection.value.connectionId
    const desktop = desktopId.value, context = owner.context
    fileCreations.value.push({ id, windowId, path: `${targetDirectory}/${clip.entry.name}` })
    try {
      const operation = await transferRemoteEntry(
        desktop,
        connectionId,
        {
          sourcePath: clip.entry.path,
          targetDirectory,
          mode: clip.mode
        },
        id, context
      )
      if (generation === lifecycle && desktopId.value === desktop && activeConnection.value?.connectionId === connectionId && isDesktopRequestContextCurrent(context)) {
        upsertOperation(operation)
        if (clip.mode === 'cut' && fileClipboard.value === clip) {
          fileClipboard.value = null
        }
      }
      return operation
    } finally {
      fileCreations.value = fileCreations.value.filter(item => item.id !== id)
    }
  }

  async function renameFileEntry(windowId: string | undefined, sourcePath: string, parentDirectory: string, newName: string) {
    if (!desktopId.value || !activeConnection.value || !isConnected.value || closePending.value) throw new Error('连接不可用或正在关闭')
    const id = createIdempotencyKey()
    const generation = lifecycle
    const connectionId = activeConnection.value.connectionId
    const desktop = desktopId.value, context = captureDesktopRequestContext()
    fileCreations.value.push({ id, windowId, path: `${parentDirectory}/${newName}` })
    try {
      // SFTP rename = atomic same-directory cut move with an explicit target name.
      const operation = await transferRemoteEntry(
        desktop,
        connectionId,
        { sourcePath, targetDirectory: parentDirectory, targetName: newName, mode: 'cut' },
        id, context
      )
      if (generation === lifecycle && desktopId.value === desktop && activeConnection.value?.connectionId === connectionId && isDesktopRequestContextCurrent(context)) {
        upsertOperation(operation)
      }
      return operation
    } finally { fileCreations.value = fileCreations.value.filter(item => item.id !== id) }
  }

  async function ensureDesktopInitialized(): Promise<string> {
    if (initialization) return initialization
    const pending = ensureCurrentDesktop()
    initialization = pending
    try {
      return await pending
    } finally {
      if (initialization === pending) initialization = null
    }
  }

  async function ensureCurrentDesktop(): Promise<string> {
    const preserveWorkspace = Boolean(lastTarget.value || windows.value.length)
    if (!desktopId.value) return initializeDesktop(preserveWorkspace)
    const id = desktopId.value
    const generation = lifecycle
    const context = captureDesktopRequestContext()
    try {
      await sharedDesktopRuntime.ensureWebSocketConnected()
    } catch (error) {
      if (generation !== lifecycle || id !== desktopId.value || !isDesktopRequestContextCurrent(context)) throw error
      // Only a desktop-scoped ticket rejection proves this instance is gone.
      // Never reinterpret network, authentication or unrelated resource errors.
      const unavailable = error instanceof DesktopClientError && (
        error.status === 404 && error.code === 'RESOURCE_NOT_FOUND' ||
        error.status === 409 && error.code === 'INVALID_STATE'
      )
      if (!unavailable) throw error
      forgetUnavailableDesktop(context)
      return initializeDesktop(preserveWorkspace) // One replacement; no retry loop.
    }
    await refreshHostKeys()
    if (generation !== lifecycle || id !== desktopId.value || !isDesktopRequestContextCurrent(context)) throw new Error('桌面初始化已取消')
    return id
  }

  function forgetUnavailableDesktop(context: DesktopRequestContext) {
    sharedDesktopRuntime.dispose()
    // Invalidate old resource callbacks without changing identity, transport or
    // the lifecycle of this explicit reconnect. Keep drafts and memory password.
    setDesktopIdentity(context.mode, context.token, context.transport)
    desktopId.value = null
    lastTarget.value = activeConnection.value?.target || lastTarget.value
    activeConnection.value = null
    activeAttempt.value = null
    capabilities.value = []
    terminals.value = terminals.value.map(term => ({ ...term, state: 'closed' }))
    activeChallenge.value = null
    pairingDisplay.value = null
    fileClipboard.value = null
    fileCreations.value = []
    uploads.invalidate()
    operations.value = []
    operationsSyncError.value = ''
  }

  async function initializeDesktop(preserveWorkspace = false): Promise<string> {
    const generation = lifecycle
    let reusedStoredGuestToken = false
    initializing.value = true
    try {
      if (!authMode.value) {
        if (connectionMethod.value === 'local-web') {
          const transport = getAccountDesktopTransport()
          localTransport = transport
          await transport.prepare(getOrCreateClientInstanceId())
          if (generation !== lifecycle) throw new Error('桌面初始化已取消')
          authMode.value = 'local'
          setDesktopIdentity('local', undefined, transport)
        } else if (connectionMethod.value === 'local-direct') {
          const transport = localTransport
          if (!(transport instanceof LocalDirectDesktopTransport) || directAccess.value.state !== 'ready') throw new Error('请先在连接配置页填写映射访问密钥并连接本地服务')
          await transport.prepare(getOrCreateClientInstanceId())
          if (generation !== lifecycle) throw new Error('桌面初始化已取消')
          authMode.value = 'local'
          setDesktopIdentity('local', undefined, transport)
        } else if (connectionMethod.value === 'local-extension') {
          if (!localTransport || localAccess.value.state !== 'ready') await detectLocalConnection()
          if (generation !== lifecycle) throw new Error('桌面初始化已取消')
          const transport = localTransport
          if (!transport || localAccess.value.state !== 'ready') throw new Error(localAccess.value.message)
          await transport.prepare(getOrCreateClientInstanceId())
          if (generation !== lifecycle) { await transport.release().catch(() => {}); throw new Error('桌面初始化已取消') }
          authMode.value = 'local'
          setDesktopIdentity('local', undefined, transport)
        } else if (hasTokenPair()) {
          authMode.value = 'account'
          setDesktopIdentity('account')
        } else {
          const storedGuestToken = readStoredGuestToken()
          if (storedGuestToken) {
            // Same-tab reload: reuse the tab's guest session instead of minting
            // a second one. A stale token fails fast below and gets cleared.
            reusedStoredGuestToken = true
            authMode.value = 'guest'
            setDesktopIdentity('guest', storedGuestToken)
          } else {
            const guest = await createGuestSession()
            if (generation !== lifecycle) throw new Error('桌面初始化已取消')
            authMode.value = 'guest'
            setDesktopIdentity('guest', guest.token)
            storeGuestToken(guest.token)
          }
        }
      }
      const clientInstanceId = getOrCreateClientInstanceId()
      const transport = localTransport
      const context = captureDesktopRequestContext()
      const created = await createDesktopInstance(clientInstanceId)
      if (generation !== lifecycle) {
        if (connectionMethod.value === 'local-extension' || transport) void transport?.release().catch(() => {})
        else void deleteDesktopInstance(created.desktopId, context).catch(() => {})
        throw new Error('桌面初始化已取消')
      }
      desktopId.value = created.desktopId
      setDesktopRequestContext(created.desktopId, created.ownerUserId)
      geometryKey = `chery-desktop-window-geometry:v1:${entryKind === 'local-web' ? profileScope.value : authMode.value === 'local' ? connectionMethod.value + ':' + created.ownerUserId : created.ownerUserId}`
      const templates = readDesktopPreference(geometryKey)
      geometryTemplates = {}
      if (templates && typeof templates === 'object') for (const [id, rect] of Object.entries(templates)) {
        if (!Object.hasOwn(DESKTOP_APP_REGISTRY, id) || !rect || typeof rect !== 'object') continue
        const r = rect as WindowRect
        if ([r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0) geometryTemplates[id as DesktopAppId] = { x: r.x, y: r.y, width: r.width, height: r.height }
      }
      sharedDesktopRuntime.setDesktopId(created.desktopId)
      if (!unsubscribeRuntime) {
        unsubscribeRuntime = sharedDesktopRuntime.onEvent(handleRuntimeFrame)
      }
      await sharedDesktopRuntime.ensureWebSocketConnected()
      await Promise.all([refreshHostKeys(), refreshOperations()])
      if (generation !== lifecycle) throw new Error('桌面初始化已取消')
      identityError.value = ''
      return created.desktopId
    } catch (error) {
      if (generation === lifecycle && reusedStoredGuestToken && authMode.value === 'guest') {
        // The tab's stored guest token no longer works; forget it so the next
        // attempt issues a fresh session instead of failing again.
        storeGuestToken(null)
      }
      if (generation === lifecycle) {
        if (preserveWorkspace) {
          const failedId = desktopId.value
          const failedContext = captureDesktopRequestContext()
          if (failedId) void deleteDesktopInstance(failedId, failedContext).catch(() => {})
          forgetUnavailableDesktop(failedContext)
          throw error
        }
        const local = connectionMethod.value === 'local-extension'
        const direct = connectionMethod.value === 'local-direct'
        await shutdownDesktopInstance()
        // Shutdown increments the epoch synchronously. Never write into a
        // replacement desktop that started while cleanup was awaiting IPC.
        if (generation + 1 === lifecycle && !initializing.value && !desktopId.value) {
          identityError.value = error instanceof Error ? error.message : '桌面初始化失败，请重新连接'
          if (local) localAccess.value = { state: 'unavailable', message: identityError.value }
          if (direct) directAccess.value = { state: 'unavailable', origin: directAccess.value.origin, message: identityError.value }
        }
      }
      throw error
    } finally {
      if (generation === lifecycle) initializing.value = false
    }
  }

  async function refreshHostKeys() {
    const generation = lifecycle
    const hRes = await listHostKeys()
    if (generation !== lifecycle) return
    hostKeys.value = hRes.items || []
  }

  async function loadConnectionProfiles() {
    const identity = configurationIdentity.value
    const revision = profilesRevision
    const load = ++profileLoad
    profiles.value = [...readLocalProfiles(profileScope.value), ...profiles.value.filter(p => p.source === accountSource)]
    browserProfilesPersistent.value = localProfilesArePersistent(profileScope.value)
    profilesError.value = ''
    if (!canSaveCloudProfiles.value) return
    profilesLoading.value = true
    try {
      const response = await profileRequest(signal => listProfiles(signal))
      if (identity !== configurationIdentity.value || load !== profileLoad || revision !== profilesRevision) return
      const accountProfiles = (response.items || []).map((p) => {
        if (p.rememberHostKey !== undefined && typeof p.rememberHostKey !== 'boolean') throw new Error('服务器返回的身份保存设置无效')
        return { ...p, rememberHostKey: p.rememberHostKey ?? true, source: accountSource as 'account' | 'local-account' }
      })
      profiles.value = [...readLocalProfiles(profileScope.value), ...accountProfiles]
    } catch (err) {
      if (identity !== configurationIdentity.value || load !== profileLoad) return
      profilesError.value = err instanceof Error ? err.message : '无法载入账号连接'
      throw err
    } finally {
      if (identity === configurationIdentity.value && load === profileLoad) profilesLoading.value = false
    }
  }

  async function refreshProfilesAndHostKeys() {
    await Promise.all([loadConnectionProfiles(), refreshHostKeys()])
  }

  async function ensureConnectionManagerInitialized() {
    const mode = connectionMethod.value !== 'cloud' ? 'local' : hasTokenPair() ? 'account' : 'guest'
    if (identityError.value || (authMode.value && authMode.value !== mode)) {
      if (!await confirmBeforeDesktopLeave('route-leave')) throw new Error('已取消身份切换，原桌面仍保留')
      await shutdownDesktopInstance()
    }
    return ensureDesktopInitialized()
  }

  async function saveConnectionProfile(payload: { profileId?: string; name: string; host: string; port: number | string; username: string; rememberHostKey?: boolean; destination?: 'local' | 'account' }) {
    payload = { ...payload }
    const destination = payload.destination ?? 'local'
    if (destination !== 'local' && destination !== 'account') throw new Error('保存位置无效，请重新选择')
    return saveProfile({ ...payload, local: destination === 'local', sync: destination === 'account' })
  }

  async function refreshOperations() {
    if (!desktopId.value) return
    const generation = lifecycle
    const id = desktopId.value
    const context = captureDesktopRequestContext()
    try {
      const res = await listOperations(id, { limit: 200 }, context)
      if (generation !== lifecycle || id !== desktopId.value || !isDesktopRequestContextCurrent(context)) return
      for (const op of res.items || []) upsertOperation(op)
      operationsSyncError.value = ''
    } catch (err) {
      if (generation === lifecycle && id === desktopId.value && isDesktopRequestContextCurrent(context)) operationsSyncError.value = err instanceof Error ? err.message : '无法同步任务快照'
      throw err
    }
  }

  async function saveProfile(payload: {
    profileId?: string
    name: string
    host: string
    port: number | string
    username: string
    local?: boolean
    sync?: boolean
    rememberHostKey?: boolean
  }) {
    if (!payload.local && !payload.sync) throw new Error('请选择本地保存或云端保存')
    if (payload.sync && !canSaveCloudProfiles.value) throw new Error(entryKind === 'local-web' ? '请先登录本地账号，不会自动上传浏览器入口' : '登录网站账号后才能保存到云端，不会自动上传本地入口')
    if (!payload.host.trim() || !payload.username.trim()) throw new Error('请填写主机地址和SSH用户名后保存')
    const identity = configurationIdentity.value
    const scope = profileScope.value
    const existing = profiles.value.find((p) => p.id === payload.profileId)
    const value = { label: payload.name.trim() ? payload.name : `${payload.username.trim()}@${payload.host.trim()}`, host: payload.host, port: payload.port, username: payload.username, rememberHostKey: payload.rememberHostKey ?? existing?.rememberHostKey ?? true }
    const failures: string[] = []
    let savedProfile: ConnectionProfile | undefined
    function acceptSaved(profile: ConnectionProfile) {
      if (identity !== configurationIdentity.value) throw new Error('登录身份已变化，请在原账号核对保存结果后重试')
      if (profile.source === accountSource) profilesRevision++
      profiles.value = [...readLocalProfiles(scope), ...profiles.value.filter(p => p.source === accountSource && p.id !== profile.id), ...(profile.source === accountSource ? [profile] : [])]
      savedProfile = profile
    }
    if (payload.local) {
      try {
        const items = readLocalProfiles(scope)
        const now = Date.now()
        const saved: LocalDesktopProfile = { ...value, id: existing?.source === 'local' ? existing.id : `local_${createIdempotencyKey()}`, createdAt: existing?.source === 'local' ? existing.createdAt : now, updatedAt: now, source: 'local' }
        writeLocalProfiles(scope, [...items.filter((p) => p.id !== saved.id), saved])
        browserProfilesPersistent.value = localProfilesArePersistent(scope)
        acceptSaved(saved)
      } catch (err) { failures.push(err instanceof Error ? err.message : '本机档案未保存') }
    }
    if (payload.sync) {
      try {
        const cloudValue = { ...value, label: payload.name.trim(), host: value.host.trim().toLowerCase(), username: value.username.trim(), port: Number(value.port) }
        const saved = await profileRequest(signal => existing?.source === accountSource ? updateProfile(existing.id, cloudValue, signal) : createProfile(cloudValue, signal))
        acceptSaved({ ...saved, source: accountSource, rememberHostKey: saved.rememberHostKey ?? value.rememberHostKey })
      } catch (err) { failures.push(`账号档案未保存：${err instanceof Error ? err.message : '同步失败'}`) }
    }
    if (identity !== configurationIdentity.value) throw new Error('登录身份已变化，请在原账号核对保存结果后重试')
    if (failures.length) throw new Error(failures.join('；') + '；其他已成功的保存不回滚')
    return savedProfile
  }

  async function removeProfile(profileId: string) {
    const identity = configurationIdentity.value
    const scope = profileScope.value
    const profile = profiles.value.find((p) => p.id === profileId)
    if (!profile) return
    if (profile.source === 'local') writeLocalProfiles(scope, readLocalProfiles(scope).filter((p) => p.id !== profileId))
    else {
      if (!canSaveCloudProfiles.value) throw new Error(entryKind === 'local-web' ? '登录本地账号后才能删除账号入口' : '登录网站账号后才能删除云端入口')
      await profileRequest(signal => deleteProfile(profileId, signal))
    }
    if (identity !== configurationIdentity.value) throw new Error('登录身份已变化，请在原账号核对删除结果')
    if (profile.source === accountSource) profilesRevision++
    profiles.value = profiles.value.filter(p => p.id !== profileId)
  }

  async function removeTrustedHostKey(hostKeyId: string) {
    const hostKey = hostKeys.value.find((item) => item.id === hostKeyId)
    if (!hostKey) throw new Error('主机信任记录已变化，请刷新后重试')
    await deleteHostKey(hostKeyId, hostKey.fingerprint)
    await refreshProfilesAndHostKeys()
  }

  async function resetHostTrust(records: HostKeyRecord[], target: { host: string; port: number }) {
    if (closePending.value) throw new Error('正在关闭或切换目标，请稍后重试')
    records = records.map(record => ({ ...record }))
    target = { ...target }
    closePending.value = true
    const generation = lifecycle
    try {
      const current = activeConnection.value?.target || lastTarget.value
      if (current?.host === target.host && current.port === target.port) {
        const decision = await runUnifiedCloseGuard('disconnect', collectCloseGuards())
        if (!decision.allowed) return false
      }
      for (const record of records) {
        if (generation !== lifecycle) throw new Error('身份已变化，已停止清除记录')
        if (record.host !== target.host || record.port !== target.port) throw new Error('服务器身份记录与目标不一致')
        try { await deleteHostKey(record.id, record.fingerprint) }
        catch (err) { if (!(err instanceof DesktopClientError) || err.status !== 404) throw err }
      }
      if (generation !== lifecycle) throw new Error('身份已变化，请重新核对记录')
      await refreshProfilesAndHostKeys()
      if (hostKeys.value.some(key => key.host === target.host && key.port === target.port)) throw new Error('仍有或新增了身份记录，请核对后重新确认清除')
      return true
    } catch (err) {
      if (generation === lifecycle) await refreshProfilesAndHostKeys().catch(() => {})
      throw err
    } finally { closePending.value = false }
  }

  function collectCloseGuards(targetWindowId?: string): CloseGuardItem[] {
    const items: CloseGuardItem[] = []
    for (const creation of fileCreations.value) {
      if (!targetWindowId || creation.windowId === targetWindowId) items.push({ id: creation.id, kind: 'active-file-write', title: '正在创建文件项目', detail: creation.path })
    }
    const targetWindows = targetWindowId
      ? windows.value.filter((w) => w.windowId === targetWindowId)
      : windows.value

    for (const win of targetWindows) {
      if (win.documents) {
        for (const doc of win.documents.filter((item) => item.dirty)) items.push({
          id: doc.id, kind: 'dirty-editor', title: doc.path || doc.label || '未命名文档', detail: '存在未保存的编辑内容',
          canSaveBeforeClose: typeof doc.saveHandler === 'function',
          onSaveAndContinue: async () => {
            activateEditorDocument(win.windowId, doc.id)
            return !!await doc.saveHandler?.()
          }
        })
      } else if (win.dirty) {
        items.push({
          id: win.windowId,
          kind: 'dirty-editor',
          title: win.title,
          detail: win.dirtyReason || '存在未保存的编辑内容',
          canSaveBeforeClose: typeof win.saveHandler === 'function',
          onSaveAndContinue: win.saveHandler || undefined
        })
      }
      if (win.appId === 'terminal' && win.payload.terminalId && terminals.value.some((term) => term.terminalId === win.payload.terminalId && !['exited', 'closed', 'error'].includes(term.state))) {
        items.push({ id: win.payload.terminalId, kind: 'active-terminal', title: win.title, detail: '关闭将结束终端会话' })
      }
    }

    if (!targetWindowId) {
      if (uploads.running || uploads.activeCount) items.push({ id: 'upload-queue-active', kind: 'active-transfer', title: '上传正在准备或传输', detail: '请先完成尺寸/冲突决策或等待上传结果' })
      if (uploads.pendingCount) items.push({ id: 'upload-queue-pending', kind: 'pending-upload', title: '待上传文件', detail: `${uploads.pendingCount} 项尚未上传，离开将丢弃本地队列` })
      for (const op of operations.value) {
        if ((op.kind === 'file.create' || op.kind === 'file.delete' || op.kind === 'file.copy' || op.kind === 'file.move') && ACTIVE_TERMINAL_STATES.has(op.state)) items.push({ id: op.operationId, kind: 'active-file-write', title: '文件操作进行中', detail: '请等待结果，不能撤销文件变更' })
        if ((op.kind.startsWith('network.') || op.kind === 'bluetooth.pair') &&
          (ACTIVE_TERMINAL_STATES.has(op.state) || (op.state === 'unknown' && op.kind.startsWith('network.') && !op.result?.manuallyResolved))) {
          items.push({ id: op.operationId, kind: 'active-system', title: '系统变更需要核对', detail: '请先在任务中心完成、取消或核对网络/配对操作；离开不能证明已回滚。' })
        }
        if (
          (op.kind === 'file.upload' || op.kind === 'file.download') &&
          ACTIVE_TERMINAL_STATES.has(op.state)
        ) {
          items.push({
            id: op.operationId,
            kind: 'active-transfer',
            title: op.kind === 'file.upload' ? '文件上传进行中' : '文件下载进行中',
            detail: op.operationId
          })
        }
      }
    }

    return items
  }

  async function beginConnectionAttempt(payload: { profileId?: string; host?: string; port?: number; username?: string; rememberHostKey?: boolean }) {
    if (pendingConnectionAction || cancellingConnection || connectionCancellationRequested) throw new Error('正在处理连接，请先完成取消再重试')
    const pending = createConnectionAttempt(payload)
    pendingConnectionAction = pending
    try { return await pending }
    finally { if (pendingConnectionAction === pending) pendingConnectionAction = null }
  }

  function selectLoginProfile(profile: ConnectionProfile) {
    assertDirectTarget(profile.host.trim(), Number(profile.port))
    loginDraft.value = { profileId: profile.id, label: profile.label, host: profile.host, port: profile.port, username: profile.username, rememberHostKey: profile.rememberHostKey ?? true }
  }

  function clearLoginDraft() { loginDraft.value = null }

  async function startLoginAttempt(payload: { host: string; port: number; username: string; rememberHostKey: boolean; profileId?: string }) {
    assertDirectTarget(payload.host.trim(), payload.port)
    if (pendingConnectionAction || cancellingConnection || connectionCancellationRequested) throw new Error('正在处理连接，请先完成取消再重试')
    const epoch = loginActionEpoch
    const identity = configurationIdentity.value
    const pending = (async () => {
      await ensureConnectionManagerInitialized()
      if (epoch !== loginActionEpoch || identity !== configurationIdentity.value || connectionCancellationRequested) return null
      return createConnectionAttempt(payload)
    })()
    pendingConnectionAction = pending
    try { return await pending }
    finally { if (pendingConnectionAction === pending) pendingConnectionAction = null }
  }

  async function createConnectionAttempt(payload: {
    profileId?: string
    host?: string
    port?: number
    username?: string
    rememberHostKey?: boolean
  }) {
    const selectedProfile = profiles.value.find((p) => p.id === payload.profileId)
    payload = { ...payload, ...validateConnectionTarget({ host: payload.host ?? selectedProfile?.host ?? '', port: payload.port ?? selectedProfile?.port ?? 22, username: payload.username ?? selectedProfile?.username ?? '' }) }
    assertDirectTarget(payload.host || '', payload.port || 0)
    if (identityError.value) throw new Error(identityError.value)
    if (closePending.value) throw new Error('正在处理关闭或目标切换，请稍后重试')
    closePending.value = true
    const generation = lifecycle
    payload = { ...payload }
    payload.rememberHostKey = payload.rememberHostKey ?? selectedProfile?.rememberHostKey ?? true
    if (connectionMethod.value === 'local-extension' || connectionMethod.value === 'local-direct' || payload.profileId?.startsWith('local_')) delete payload.profileId
    try {
    const dId = await ensureDesktopInitialized()
    if (generation !== lifecycle) throw new Error('连接操作已取消')
    if (!dId) throw new Error('桌面实例尚未就绪')

    if (activeConnection.value || windows.value.length) {
      const oldTarget = activeConnection.value?.target || lastTarget.value
      const selected = payload.profileId ? profiles.value.find((p) => p.id === payload.profileId) : null
      const sameOfflineTarget = !isConnected.value && oldTarget && oldTarget.host === (payload.host || selected?.host)?.trim().toLowerCase() &&
        oldTarget.port === (payload.port || selected?.port || 22) && oldTarget.username === (payload.username || selected?.username)
      if (!sameOfflineTarget) sessionSecret = null
      const guards = collectCloseGuards()
      const decision = await runUnifiedCloseGuard('switch-profile', sameOfflineTarget ? guards.filter((item) => item.kind !== 'dirty-editor' && item.kind !== 'active-system') : guards)
      if (generation !== lifecycle) throw new Error('连接操作已取消')
      if (!decision.allowed) return null
      const kept = sameOfflineTarget ? windows.value.filter((win) => win.appId === 'editor' && win.dirty) : []
      await disconnectCurrentTarget(true, true)
      if (generation !== lifecycle) throw new Error('连接操作已取消')
      windows.value = kept
      focusedWindowId.value = kept[0]?.windowId || null
    }

    await sharedDesktopRuntime.ensureWebSocketConnected()
    if (generation !== lifecycle) throw new Error('连接操作已取消')
    const context = captureDesktopRequestContext()
    const attempt = await startConnectionAttempt(dId, payload)
    if (generation !== lifecycle) {
      void cancelConnectionAttempt(dId, attempt.attemptId, context).catch(() => {})
      throw new Error('连接操作已取消')
    }
    if (!activeAttempt.value || activeAttempt.value.attemptId !== attempt.attemptId) {
      activeAttempt.value = attempt
    }
    return attempt
    } finally { if (generation === lifecycle) closePending.value = false }
  }

  async function submitHostKeyDecision(accept: boolean) {
    if (!accept) { await abortConnectionAttempt(); return null }
    if (!desktopId.value || !activeAttempt.value || !activeAttempt.value.hostKey) return null
    const generation = lifecycle
    const updated = await confirmAttemptHostKey(
      desktopId.value,
      activeAttempt.value.attemptId,
      {
        algorithm: activeAttempt.value.hostKey.algorithm,
        fingerprint: activeAttempt.value.hostKey.fingerprint,
        accept
      }
    )
    if (generation !== lifecycle) throw new Error('连接操作已取消')
    if (activeAttempt.value?.attemptId === updated.attemptId && activeAttempt.value.state === 'awaiting-host-confirmation') {
      activeAttempt.value = updated
    }
    if (accept) {
      await refreshProfilesAndHostKeys()
    }
    return updated
  }

  async function submitAttemptPassword(password: string) {
    if (pendingConnectionAction || cancellingConnection || connectionCancellationRequested) throw new Error('正在处理连接，请先完成取消再重试')
    const pending = authenticateAttemptPassword(password)
    pendingConnectionAction = pending
    try { return await pending }
    finally { if (pendingConnectionAction === pending) pendingConnectionAction = null }
  }

  async function authenticateAttemptPassword(password: string) {
    if (!desktopId.value || !activeAttempt.value) return null
    const generation = lifecycle
    const originalDesktopId = desktopId.value
    const context = captureDesktopRequestContext()
    const target = activeAttempt.value.target
    const res = await authenticateConnectionAttempt(
      desktopId.value,
      activeAttempt.value.attemptId,
      password
    )
    if (generation !== lifecycle) {
      if (res.state === 'connected' && res.connectionId) void closeActiveConnection(originalDesktopId, res.connectionId, context).catch(() => {})
      throw new Error('连接操作已取消')
    }
    if (activeAttempt.value?.attemptId === res.attemptId && activeAttempt.value.state === 'awaiting-password') {
      activeAttempt.value = res
    }
    if (res.state === 'failed') {
      sessionSecret = null
    } else if (target) {
      sessionSecret = {
        host: target.host.trim().toLowerCase(),
        port: target.port,
        username: target.username,
        password
      }
    }
    if (res.state === 'connected') {
      await refreshProfilesAndHostKeys()
    }
    return res
  }

  async function abortConnectionAttempt() {
    if (!desktopId.value || !activeAttempt.value) return
    const generation = lifecycle
    const originalDesktopId = desktopId.value
    const attemptId = activeAttempt.value.attemptId
    const context = captureDesktopRequestContext()
    try {
      const res = await cancelConnectionAttempt(originalDesktopId, attemptId, context)
      if (generation === lifecycle && activeAttempt.value?.attemptId === attemptId) activeAttempt.value = res
      if (res.state === 'connected' && res.connectionId) {
        await closeActiveConnection(originalDesktopId, res.connectionId, context)
        if (generation !== lifecycle) return
        cancelledConnectionId = res.connectionId
        if (activeConnection.value?.connectionId === res.connectionId) {
          activeConnection.value = null
          capabilities.value = []
          terminals.value = []
        }
      }
    } catch (err) {
      throw err
    }
  }

  async function cancelPendingConnectionAttempt() {
    loginActionEpoch++
    const generation = lifecycle
    const shouldCancel = connectionCancellationRequested || !!pendingConnectionAction || !!activeAttempt.value &&
      !['failed', 'cancelled', 'expired', 'connected'].includes(activeAttempt.value.state)
    if (!shouldCancel) return
    if (cancellingConnection) throw new Error('正在取消连接，请稍候')
    connectionCancellationRequested = true
    cancellingConnection = true
    try {
      await pendingConnectionAction?.catch(() => {})
      if (generation !== lifecycle) return
      if (activeAttempt.value) await abortConnectionAttempt()
      if (generation !== lifecycle) return
      connectionCancellationRequested = false
    } finally { if (generation === lifecycle) cancellingConnection = false }
  }

  async function disconnectCurrentTarget(skipGuard = false, preserveWindows = false) {
    const generation = lifecycle
    if (!skipGuard && closePending.value) return false
    if (!skipGuard) closePending.value = true
    try {
    if (!desktopId.value || !activeConnection.value) return true
    const originalDesktopId = desktopId.value
    const connectionId = activeConnection.value.connectionId
    const context = captureDesktopRequestContext()
    if (!skipGuard) {
      const guards = collectCloseGuards()
      const decision = await runUnifiedCloseGuard('disconnect', guards)
      if (generation !== lifecycle) return false
      if (!decision.allowed) return false
      sessionSecret = null
    }
    await closeActiveConnection(originalDesktopId, connectionId, context)
    if (generation !== lifecycle) return false
    uploads.clear()
    fileClipboard.value = null
    activeConnection.value = null
    activeChallenge.value = null
    pairingDisplay.value = null
    capabilities.value = []
    terminals.value = []
    if (!preserveWindows) windows.value = []
    focusedWindowId.value = null
    return true
    } finally { if (!skipGuard && generation === lifecycle) closePending.value = false }
  }

  async function reconnectLastTarget(): Promise<'reconnected' | 'needs-config' | 'cancelled'> {
    if (reconnecting.value) return 'cancelled'
    const generation = lifecycle
    const target = activeConnection.value?.target || lastTarget.value
    const cached = sessionSecret
    if (!target || !cached || cached.host !== target.host.trim().toLowerCase() || cached.port !== target.port || cached.username !== target.username) {
      return 'needs-config'
    }
    reconnecting.value = true
    try {
      const attempt = await beginConnectionAttempt({
        profileId: target.profileId || undefined,
        host: target.host,
        port: target.port,
        username: target.username
      })
      if (generation !== lifecycle) return 'cancelled'
      if (!attempt) return 'cancelled'
      for (let i = 0; i < 60 && generation === lifecycle && activeAttempt.value?.attemptId === attempt.attemptId && activeAttempt.value.state === 'connecting'; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      if (generation !== lifecycle) return 'cancelled'
      const current = activeAttempt.value?.attemptId === attempt.attemptId ? activeAttempt.value : attempt
      if (current.state !== 'awaiting-password') return 'needs-config'
      const authRes = await submitAttemptPassword(cached.password)
      if (generation !== lifecycle) return 'cancelled'
      if (!authRes || authRes.state === 'failed' || authRes.state === 'cancelled' || authRes.state === 'expired') {
        return 'needs-config'
      }
      return 'reconnected'
    } catch (error) {
      if (generation !== lifecycle) return 'cancelled'
      throw error
    } finally {
      if (generation === lifecycle) reconnecting.value = false
    }
  }

  function updateViewportBounds(next: Partial<ViewportBounds>) {
    viewport.value = {
      ...viewport.value,
      ...next
    }
    for (const win of windows.value) {
      if (viewport.value.width <= 768) continue // Narrow presentation must not overwrite desktop geometry.
      const def = DESKTOP_APP_REGISTRY[win.appId]
      if (win.state === 'snapped-left' || win.state === 'snapped-right') {
        const snapped = snappedWindowRect(win.state === 'snapped-left' ? 'left' : 'right', viewport.value, def)
        if (snapped) { win.rect = snapped; continue }
        win.state = 'normal'
        if (win.restoreRect) win.rect = win.restoreRect
      }
      win.rect = clampWindowRect(win.rect, viewport.value, {
        minWidth: def.minWidth,
        minHeight: def.minHeight
      })
    }
  }

  function focusWindow(windowId: string) {
    const win = windows.value.find((w) => w.windowId === windowId)
    if (!win) return
    if (win.state === 'minimized') {
      win.state = win.minimizedFrom || 'normal'
    }
    homeVisible.value = false
    if (focusedWindowId.value === windowId) return
    zCounter.value += 1
    if (zCounter.value > 9000) {
      [...windows.value].sort((a, b) => a.zIndex - b.zIndex).forEach((item, index) => { item.zIndex = index + 100 })
      zCounter.value = windows.value.length + 101
    }
    win.zIndex = zCounter.value
    focusedWindowId.value = win.windowId
  }

  function openAppWindow(
    appId: DesktopAppId,
    payload: DesktopWindowInstance['payload'] = {},
    newInstance = false
  ): DesktopWindowInstance {
    const def = DESKTOP_APP_REGISTRY[appId]
    if (closePending.value) {
      const existingWindow = windows.value.find((win) => win.appId === appId)
      if (existingWindow) return existingWindow
      throw new Error('正在处理关闭，请稍后打开应用')
    }
    launcherVisible.value = false

    if (appId === 'editor' && (payload.path || !newInstance)) {
      const editor = windows.value.find((win) => win.appId === 'editor')
      if (editor) {
        if (payload.path) {
          const target = activeConnection.value?.target
          const doc = editor.documents?.find((item) => item.path === payload.path &&
            (item.connectionId === activeConnection.value?.connectionId || (item.target && target &&
              item.target.host === target.host && item.target.port === target.port && item.target.username === target.username &&
              item.target.fingerprint === target.fingerprint && item.target.algorithm === target.algorithm)))
          const selected = doc || createEditorDocument(payload.path)
          if (!doc) (editor.documents ||= []).push(selected)
          activateEditorDocument(editor.windowId, selected.id)
        } else {
          if (!editor.documents?.length) {
            const doc = createEditorDocument('')
            editor.documents = [doc]
            editor.activeDocumentId = doc.id
          }
          if (editor.activeDocumentId) {
            activateEditorDocument(editor.windowId, editor.activeDocumentId)
          } else {
            focusWindow(editor.windowId)
          }
        }
        return editor
      }
    }

    // Single-instance apps or same-path editor/viewer reuse existing window
    const existing = [...windows.value].sort((a, b) => b.zIndex - a.zIndex).find((w) => {
      if (!def.multiInstance && w.appId === appId) return true
      if (!newInstance && (appId === 'terminal' || appId === 'files' || appId === 'editor') && w.appId === appId && w.connectionId === activeConnection.value?.connectionId) return true
      if ((appId === 'editor' || appId === 'viewer' || appId === 'properties') && payload.path && w.appId === appId) {
        return w.payload.path === payload.path && w.connectionId === activeConnection.value?.connectionId
      }
      return false
    })

    if (existing) {
      if (payload.initialTab) {
        existing.payload.initialTab = payload.initialTab
      }
      focusWindow(existing.windowId)
      return existing
    }

    zCounter.value += 1
    const template = geometryTemplates[appId]
    const rect = template ? clampWindowRect(template, viewport.value, def) : computeInitialWindowRect(windows.value.length, viewport.value, def)
    const fileLabel = payload.path ? payload.path.split('/').filter(Boolean).pop() : null
    const win: DesktopWindowInstance = {
      connectionId: activeConnection.value?.connectionId || null,
      windowId: `win_${createIdempotencyKey()}`,
      appId,
      title: fileLabel ? `${def.title} — ${fileLabel}` : def.title,
      subtitle: payload.path || def.subtitle,
      icon: def.icon,
      state: 'normal',
      zIndex: zCounter.value,
      rect,
      restoreRect: null,
      dirty: false,
      dirtyReason: null,
      saveHandler: null,
      payload: { ...payload }
    }

    windows.value.push(win)
    if (appId === 'editor') {
      const doc = createEditorDocument(payload.path || '')
      win.documents = [doc]
      win.activeDocumentId = doc.id
      const docLabel = doc.path ? doc.path.split('/').pop() : doc.label
      win.title = docLabel ? `${def.title} — ${docLabel}` : def.title
      win.subtitle = doc.path
    }
    focusedWindowId.value = win.windowId
    homeVisible.value = false
    return win
  }

  function updateWindowRect(windowId: string, rect: WindowRect) {
    const win = windows.value.find((w) => w.windowId === windowId)
    if (!win || win.state !== 'normal' || !Object.values(rect).every(Number.isFinite)) return
    const def = DESKTOP_APP_REGISTRY[win.appId]
    win.rect = clampWindowRect(rect, viewport.value, {
      minWidth: def.minWidth,
      minHeight: def.minHeight
    })
  }

  function commitWindowRect(windowId: string) {
    const win = windows.value.find((item) => item.windowId === windowId)
    if (!win || win.state !== 'normal' || viewport.value.width <= 768) return
    geometryTemplates[win.appId] = { ...win.rect }
    writeDesktopPreference(geometryKey, geometryTemplates)
  }

  function snapWindow(windowId: string, side: 'left' | 'right') {
    if (viewport.value.width <= 768) return false
    const win = windows.value.find((item) => item.windowId === windowId)
    if (!win) return false
    const rect = snappedWindowRect(side, viewport.value, DESKTOP_APP_REGISTRY[win.appId])
    if (!rect) return false
    if (win.state === 'normal') win.restoreRect = { ...win.rect }
    win.state = side === 'left' ? 'snapped-left' : 'snapped-right'
    win.rect = rect
    focusWindow(windowId)
    return true
  }

  function resetWindowRect(windowId: string) {
    const win = windows.value.find((item) => item.windowId === windowId)
    if (!win) return
    win.state = 'normal'
    win.restoreRect = null
    win.rect = computeInitialWindowRect(0, viewport.value, DESKTOP_APP_REGISTRY[win.appId])
    commitWindowRect(windowId)
  }

  function minimizeWindow(windowId: string) {
    const win = windows.value.find((w) => w.windowId === windowId)
    if (!win) return
    if (win.state !== 'minimized') win.minimizedFrom = win.state
    win.state = 'minimized'
    if (focusedWindowId.value === windowId) {
      const nextTop = [...windows.value]
        .filter((w) => w.state !== 'minimized' && w.windowId !== windowId)
        .sort((a, b) => b.zIndex - a.zIndex)[0]
      focusedWindowId.value = nextTop ? nextTop.windowId : null
    }
  }

  function toggleMaximizeWindow(windowId: string) {
    if (viewport.value.width <= 768) return
    const win = windows.value.find((w) => w.windowId === windowId)
    if (!win) return
    focusWindow(windowId)
    if (win.state !== 'normal') {
      win.state = 'normal'
      if (win.restoreRect) {
        const def = DESKTOP_APP_REGISTRY[win.appId]
        win.rect = clampWindowRect(win.restoreRect, viewport.value, {
          minWidth: def.minWidth,
          minHeight: def.minHeight
        })
      }
    } else {
      win.restoreRect = { ...win.rect }
      win.state = 'maximized'
    }
  }

  function setWindowDirtyState(
    windowId: string,
    options: {
      dirty: boolean
      reason?: string | null
      saveHandler?: (() => Promise<boolean>) | null
    }
  ) {
    const win = windows.value.find((w) => w.windowId === windowId)
    if (!win) return
    win.dirty = options.dirty
    win.dirtyReason = options.reason ?? null
    if (options.saveHandler !== undefined) {
      win.saveHandler = options.saveHandler
    }
  }

  function setWindowTerminal(windowId: string, terminalId: string) {
    const win = windows.value.find((item) => item.windowId === windowId)
    if (win) win.payload.terminalId = terminalId
  }

  function toggleLauncher(force?: boolean) { launcherVisible.value = force ?? !launcherVisible.value }
  function showHome() {
    for (const win of windows.value) {
      if (win.state !== 'minimized') {
        win.minimizedFrom = win.state
        win.state = 'minimized'
      }
    }
    focusedWindowId.value = null
    homeVisible.value = true
    launcherVisible.value = false
  }
  function createEditorDocument(path = ''): DesktopEditorDocument {
    const untitled = !path
    const label = untitled ? `未命名-${++untitledCounter}.txt` : path.split('/').pop() || '未命名文档'
    return {
      id: `doc_${createIdempotencyKey()}`,
      path,
      untitled,
      label,
      connectionId: activeConnection.value?.connectionId || null,
      target: activeConnection.value?.target ? { ...activeConnection.value.target } : null,
      dirty: false
    }
  }
  function createUntitledEditorDocument(windowId: string) {
    const win = windows.value.find((item) => item.windowId === windowId)
    if (!win || win.appId !== 'editor') return null
    const doc = createEditorDocument('')
    ;(win.documents ||= []).push(doc)
    activateEditorDocument(windowId, doc.id)
    return doc
  }
  function updateEditorDocumentPath(windowId: string, documentId: string, newPath: string) {
    const win = windows.value.find((item) => item.windowId === windowId)
    const doc = win?.documents?.find((item) => item.id === documentId)
    if (!win || !doc) return
    doc.path = newPath
    doc.untitled = false
    doc.label = newPath.split('/').pop() || newPath
    if (win.activeDocumentId === documentId) {
      win.title = `文本编辑器 — ${doc.label}`
      win.subtitle = newPath
    }
  }
  function activateEditorDocument(windowId: string, documentId: string) {
    const win = windows.value.find((item) => item.windowId === windowId)
    const doc = win?.documents?.find((item) => item.id === documentId)
    if (!win || !doc) return
    win.activeDocumentId = doc.id
    const docLabel = doc.path ? doc.path.split('/').pop() : doc.label
    win.title = docLabel ? `文本编辑器 — ${docLabel}` : '文本编辑器'
    win.subtitle = doc.path
    focusWindow(windowId)
  }
  function setEditorDocumentDirty(windowId: string, documentId: string, options: { dirty: boolean; saveHandler: () => Promise<boolean> }) {
    const win = windows.value.find((item) => item.windowId === windowId)
    const doc = win?.documents?.find((item) => item.id === documentId)
    if (!win || !doc) return
    Object.assign(doc, options)
    win.dirty = win.documents!.some((item) => item.dirty)
  }
  async function requestCloseDocument(windowId: string, documentId: string): Promise<boolean> {
    if (closePending.value) return false
    const win = windows.value.find((item) => item.windowId === windowId)
    const doc = win?.documents?.find((item) => item.id === documentId)
    if (!win || !doc) return true
    const generation = lifecycle, id = desktopId.value, context = captureDesktopRequestContext()
    const current = () => generation === lifecycle && id === desktopId.value && isDesktopRequestContextCurrent(context)
    closePending.value = true
    try {
      const decision = await runUnifiedCloseGuard('window-close', collectCloseGuards(windowId).filter((item) => item.id === documentId))
      if (!decision.allowed || !current() || !windows.value.includes(win) || !win.documents?.includes(doc)) return false
      win.documents = win.documents.filter((item) => item !== doc)
      win.dirty = win.documents.some((item) => item.dirty)
      if (!win.documents.length) removeWindow(windowId)
      else if (win.activeDocumentId === documentId) activateEditorDocument(windowId, win.documents[0].id)
      return true
    } finally { if (current()) closePending.value = false }
  }
  function bindRecoveredEditor(windowId: string, connectionId: string, documentId?: string) {
    const win = windows.value.find((item) => item.windowId === windowId)
    if (win?.appId === 'editor' && connectionId === activeConnection.value?.connectionId) {
      win.connectionId = connectionId
      const doc = win.documents?.find((item) => item.id === documentId)
      if (doc) doc.connectionId = connectionId
    }
  }

  function registerTerminal(terminal: TerminalDto) {
    const index = terminals.value.findIndex((item) => item.terminalId === terminal.terminalId)
    if (index < 0) terminals.value.push(terminal)
    else if (terminals.value[index].state === 'creating' || terminal.state !== 'creating') {
      terminals.value[index] = { ...terminals.value[index], ...terminal }
    }
  }

  async function requestCloseWindow(windowId: string, force = false): Promise<boolean> {
    if (closePending.value) return false
    const win = windows.value.find((item) => item.windowId === windowId)
    if (!win) return true
    const generation = lifecycle, id = desktopId.value, connectionId = activeConnection.value?.connectionId, context = captureDesktopRequestContext()
    const current = () => generation === lifecycle && id === desktopId.value && isDesktopRequestContextCurrent(context)
    const ownsWindow = () => current() && windows.value.includes(win) && activeConnection.value?.connectionId === connectionId
    closePending.value = true
    try {
    if (!force) {
      const guards = collectCloseGuards(windowId)
      const decision = await runUnifiedCloseGuard('window-close', guards)
      if (!decision.allowed || !ownsWindow()) return false
    }
    if (win.appId === 'terminal' && win.payload.terminalId && id && isConnected.value && connectionId && win.connectionId === connectionId) {
      await closeTerminalSession(id, connectionId, win.payload.terminalId, context)
    }
    if (!ownsWindow()) return false
    removeWindow(windowId)
    return true
    } finally { if (current()) closePending.value = false }
  }

  function removeWindow(windowId: string) {
    const currentIndex = windows.value.findIndex((item) => item.windowId === windowId)
    if (currentIndex < 0) return true
    windows.value.splice(currentIndex, 1)
    if (focusedWindowId.value === windowId) {
      const nextTop = [...windows.value]
        .filter((w) => w.state !== 'minimized')
        .sort((a, b) => b.zIndex - a.zIndex)[0]
      focusedWindowId.value = nextTop ? nextTop.windowId : null
    }
  }

  async function confirmBeforeDesktopLeave(source: CloseSource): Promise<boolean> {
    if (!desktopId.value) return true // Forced logout cannot be blocked by an older pending guard.
    if (closePending.value) return false
    const generation = lifecycle, id = desktopId.value, context = captureDesktopRequestContext()
    const current = () => generation === lifecycle && id === desktopId.value && isDesktopRequestContextCurrent(context)
    closePending.value = true
    try {
    if (!desktopId.value) return true
    const guards = collectCloseGuards()
    const decision = await runUnifiedCloseGuard(source, guards)
    return current() && decision.allowed
    } finally { if (current()) closePending.value = false }
  }

  async function cancelTaskOperation(operationId: string) {
    if (!desktopId.value) return
    const generation = lifecycle, id = desktopId.value, context = captureDesktopRequestContext(), transport = localTransport
    const current = () => generation === lifecycle && id === desktopId.value && isDesktopRequestContextCurrent(context)
    sharedDesktopRuntime.abortLocalUpload(operationId)
    if (authMode.value === 'local' && transport?.cancelDownload && operations.value.some((op) => op.operationId === operationId && op.kind === 'file.download')) {
      await transport.cancelDownload(operationId)
      if (current() && transport === localTransport) await refreshOperations()
      return
    }
    const op = await cancelOperation(id, operationId, context)
    if (current()) upsertOperation(op)
  }

  async function respondToActiveChallenge(decision: 'accept' | 'reject', value?: string) {
    if (!desktopId.value || !activeChallenge.value) return
    const ch = activeChallenge.value
    const id = desktopId.value, generation = lifecycle, context = captureDesktopRequestContext()
    const op = await respondOperationChallenge(
      id,
      ch.operationId,
      ch.challengeId,
      { decision, value }, context
    )
    if (generation !== lifecycle || id !== desktopId.value || !isDesktopRequestContextCurrent(context)) return
    upsertOperation(op)
    if (activeChallenge.value === ch) activeChallenge.value = null
  }

  async function runNetworkTask(operationId: string, action: (desktopId: string, operationId: string, connectionId: string, context: DesktopRequestContext) => Promise<OperationDto>) {
    if (!desktopId.value || !activeConnection.value) return
    const id = desktopId.value, connectionId = activeConnection.value.connectionId, generation = lifecycle
    const context = captureDesktopRequestContext()
    const op = await action(id, operationId, connectionId, context)
    if (generation !== lifecycle || desktopId.value !== id || activeConnection.value?.connectionId !== connectionId || !isDesktopRequestContextCurrent(context)) return
    upsertOperation(op)
  }

  function confirmPendingNetworkChange(operationId: string) { return runNetworkTask(operationId, confirmNetworkCheckpoint) }
  function reconcilePendingOperation(operationId: string) { return runNetworkTask(operationId, reconcileSystemOperation) }
  function rollbackPendingNetworkChange(operationId: string) { return runNetworkTask(operationId, rollbackNetworkCheckpoint) }
  function resolveReviewedNetworkChange(operationId: string) { return runNetworkTask(operationId, resolveNetworkOperation) }

  async function shutdownDesktopInstance(options: { notifyServer?: boolean; requireServerConfirmation?: boolean } = {}) {
    const closingGeneration = lifecycle
    const closingTransport = localTransport
    let serverClosed = false
    if (options.requireServerConfirmation && options.notifyServer !== false && desktopId.value) {
      const generation = lifecycle
      closePending.value = true
      try { await deleteDesktopInstance(desktopId.value) }
      catch (err) { if (generation === lifecycle) closePending.value = false; throw err }
      if (generation !== lifecycle) return false
      serverClosed = true
    }
    if (options.requireServerConfirmation && closingTransport) {
      try { await closingTransport.release() }
      catch (error) {
        if (closingGeneration === lifecycle) {
          closePending.value = false
          identityError.value = '旧本地会话的关闭结果未确认；连接方式未切换，请重新检测后核对。'
        }
        throw error
      }
      if (closingGeneration !== lifecycle) return false
    }
    lifecycle++
    sessionSecret = null
    reconnecting.value = false
    uploads.clear()
    fileCreations.value = []
    fileClipboard.value = null
    cancelledConnectionId = null
    connectionCancellationRequested = false
    cancellingConnection = false
    pendingConnectionAction = null
    initialization = null
    const currentId = desktopId.value
    desktopId.value = null
    initializing.value = false
    closePending.value = false
    hostKeys.value = []
    geometryTemplates = {}
    homeVisible.value = true
    activeAttempt.value = null
    activeConnection.value = null
    lastTarget.value = null
    capabilities.value = []
    terminals.value = []
    operations.value = []
    browserDownloads.value = {}
    downloadChecks.clear()
    operationsSyncError.value = ''
    windows.value = []
    focusedWindowId.value = null
    activeChallenge.value = null
    pairingDisplay.value = null
    launcherVisible.value = false

    sharedDesktopRuntime.dispose()
    unsubscribeRuntime?.()
    unsubscribeRuntime = null
    // Capture both notifications under the old identity before clearing it.
    // No state may be cleared after awaiting: a new desktop may already exist.
    const notifications: Promise<unknown>[] = []
    if (options.notifyServer !== false && currentId && !serverClosed) notifications.push(deleteDesktopInstance(currentId))
    if (options.notifyServer !== false && authMode.value === 'guest') notifications.push(revokeGuestSession())
    if (closingTransport) notifications.push(closingTransport.release())
    if (localTransport === closingTransport) localTransport = null
    if (connectionMethod.value === 'local-direct') directAccess.value = { state: 'unchecked', origin: directAccess.value.origin, message: '本地映射已断开；重新连接需要访问密钥' }
    localProbe++
    clearDesktopIdentity()
    authMode.value = null
    identityError.value = ''
    sessionNotice.value = ''
    await Promise.allSettled(notifications)
    return lifecycle === closingGeneration + 1 && !desktopId.value && !initializing.value
  }

  function invalidateDesktopAccess(message: string) {
    lifecycle++
    closePending.value = false
    sessionSecret = null
    initialization = null
    initializing.value = false
    reconnecting.value = false
    pendingConnectionAction = null
    uploads.invalidate()
    sharedDesktopRuntime.dispose()
    clearDesktopIdentity()
    activeAttempt.value = null
    activeChallenge.value = null
    pairingDisplay.value = null
    fileClipboard.value = null
    if (activeConnection.value) activeConnection.value = { ...activeConnection.value, state: 'offline' }
    terminals.value = terminals.value.map(term => ({ ...term, state: 'closed' }))
    identityError.value = message
  }
  onTokenCleared(() => {
    resetConnectionProfiles()
    if (entryKind === 'local-web') {
      if (desktopId.value || initializing.value) invalidateDesktopAccess('本地登录已变化或失效；旧连接已关闭，草稿可先复制，再重新登录。')
      return
    }
    if (localTransport || authMode.value === 'account' || authMode.value === 'local' || (initializing.value && connectionMethod.value !== 'cloud')) void shutdownDesktopInstance({ notifyServer: false })
  })
  onTokenSessionChanged(() => {
    resetConnectionProfiles()
    if (!localTransport && authMode.value !== 'account' && authMode.value !== 'local' && !(initializing.value && connectionMethod.value !== 'cloud')) return
    identityError.value = '网站登录会话已切换，正在关闭旧桌面。'
    const closingGeneration = lifecycle + 1
    void shutdownDesktopInstance().then(() => {
      if (lifecycle === closingGeneration && !desktopId.value && !initializing.value) identityError.value = '网站登录会话已切换，旧桌面已关闭；请重新打开桌面，不会认领旧资源。'
    })
  })
  async function restartDesktopSession() {
    if (!await confirmBeforeDesktopLeave('route-leave')) return
    if (!await shutdownDesktopInstance()) return
    await ensureDesktopInitialized()
  }

  return {
    connectionMethod,
    localAccess,
    directAccess,
    directAddressPreference,
    connectDirectService,
    cancelDirectAdmission,
    disconnectDirectService,
    browserDownloads,
    detectLocalConnection,
    switchConnectionMethod,
    canSaveCloudProfiles,
    canSaveAccountProfiles,
    browserProfilesPersistent,
    invalidateDesktopAccess,
    configurationIdentity,
    profilesLoading,
    profilesError,
    loadConnectionProfiles,
    authMode,
    restartDesktopSession,
    identityError,
    sessionNotice,
    desktopId,
    initializing,
    profiles,
    hostKeys,
    activeAttempt,
    loginDraft,
    selectLoginProfile,
    clearLoginDraft,
    startLoginAttempt,
    activeConnection,
    terminals,
    operations,
    operationsSyncError,
    windows,
    focusedWindowId,
    launcherVisible,
    homeVisible,
    closePending,
    trayPins,
    tileLayout,
    desktopShortcuts,
    taskbarPins,
    terminalFontSize,
    filesShowHidden,
    activeChallenge,
    pairingDisplay,
    viewport,
    isConnected,
    canEnterDesktopSession,
    capabilitiesMap,
    activeOperationsCount,
    pendingNetworkCheckpointOp,
    getCapability,
    setTrayPin,
    setTrayPinsOrder,
    setDesktopShortcutVisible,
    setDesktopShortcutsOrder,
    resetDesktopShortcuts,
    setTaskbarPin,
    setTaskbarPinsOrder,
    moveTile,
    setTileLayoutOrder,
    resizeTile,
    resetTileLayout,
    setTerminalFontSize,
    setFilesShowHidden,
    upsertOperation,
    createFileEntry,
    writeTerminalFile,
    fileClipboard,
    setFileClipboard,
    clearFileClipboard,
    deleteFileEntry,
    pasteFileClipboard,
    renameFileEntry,
    ensureDesktopInitialized,
    ensureConnectionManagerInitialized,
    refreshProfilesAndHostKeys,
    refreshOperations,
    saveProfile,
    saveConnectionProfile,
    removeProfile,
    removeTrustedHostKey,
    resetHostTrust,
    collectCloseGuards,
    beginConnectionAttempt,
    submitHostKeyDecision,
    submitAttemptPassword,
    abortConnectionAttempt,
    cancelPendingConnectionAttempt,
    disconnectCurrentTarget,
    reconnectLastTarget,
    reconnecting,
    updateViewportBounds,
    focusWindow,
    openAppWindow,
    updateWindowRect,
    commitWindowRect,
    snapWindow,
    resetWindowRect,
    minimizeWindow,
    toggleMaximizeWindow,
    setWindowDirtyState,
    setWindowTerminal,
    registerTerminal,
    toggleLauncher,
    showHome,
    bindRecoveredEditor,
    createUntitledEditorDocument,
    updateEditorDocumentPath,
    activateEditorDocument,
    setEditorDocumentDirty,
    requestCloseDocument,
    requestCloseWindow,
    confirmBeforeDesktopLeave,
    cancelTaskOperation,
    respondToActiveChallenge,
    confirmPendingNetworkChange,
    rollbackPendingNetworkChange,
    resolveReviewedNetworkChange,
    reconcilePendingOperation,
    shutdownDesktopInstance
  }
})
