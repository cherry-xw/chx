import { defaultDesktopTransport, getAccountDesktopTransport } from '@/features/desktop/entry'
import type { DesktopTransport } from '@/features/desktop/transport/types'
import { DesktopBridgeError } from '@/api/desktopBridge'
import { cloudOrigin } from '@/api/cloudOrigin'
import { desktopRandomId } from '@/features/desktop/randomId'

export interface DesktopApiResponse<T> {
  status: boolean
  msg: string
  data: T
}

export type CapabilityId =
  | 'pty'
  | 'sftp'
  | 'system.helper'
  | 'network'
  | 'network.interfaces'
  | 'network.addresses'
  | 'network.routes'
  | 'network.dns'
  | 'network.hardware'
  | 'network.driver'
  | 'bluetooth'
  | 'audio'

export type CapabilityState =
  | 'probing'
  | 'available'
  | 'service-unavailable'
  | 'permission-denied'
  | 'missing-dependency'
  | 'no-hardware'
  | 'unsupported-version'

export interface CapabilityDescriptor {
  id: CapabilityId
  provider: string
  state: CapabilityState
  readable: boolean
  writable: boolean
  reasonCode: string | null
  providerVersion: string | null
  details: Record<string, unknown> | null
  observedAt: number
}

export interface DesktopProfile {
  source?: 'local' | 'account' | 'local-account'
  id: string
  label: string
  host: string
  port: number
  username: string
  rememberHostKey: boolean
  createdAt: number
  updatedAt: number
}

export interface HostKeyRecord {
  id: string
  host: string
  port: number
  algorithm: string
  fingerprint: string
  trustedAt: number
}

export interface ConnectionAttemptDto {
  attemptId: string
  rememberHostKey: boolean
  desktopId: string
  target: { profileId: string | null; host: string; port: number; username: string }
  state:
    | 'connecting'
    | 'awaiting-host-confirmation'
    | 'awaiting-password'
    | 'authenticating'
    | 'connected'
    | 'cancelled'
    | 'failed'
    | 'expired'
  hostKey: {
    algorithm: string
    fingerprint: string
    knownFingerprint: string | null
  } | null
  connectionId: string | null
  error: {
    code: string
    message: string
    retryable?: boolean
  } | null
  expiresAt: number
}

export interface ActiveConnectionDto {
  connectionId: string
  desktopId: string
  target: { profileId: string | null; host: string; port: number; username: string; fingerprint: string; algorithm: string }
  state: 'connected' | 'degraded' | 'offline' | 'closing' | 'closed'
  generation: number
  homePath: string | null
  createdAt: number
}

export interface TerminalDto {
  terminalId: string
  connectionId: string
  ordinal: number
  cols: number
  rows: number
  state: 'creating' | 'ready' | 'exited' | 'closed' | 'error'
  exitCode: number | null
  signal: string | null
}

export interface FileEntryDto {
  unsupportedName?: boolean
  resolvedPath?: string
  targetKind?: 'file' | 'directory' | 'other'
  name: string
  path: string
  kind: 'file' | 'directory' | 'symlink' | 'other'
  readable: boolean | null
  writable: boolean | null
  size: string | null
  mtime: number | null
  mode: number | null
  uid: number | null
  gid: number | null
  linkTarget: string | null
  brokenLink?: boolean
  version: string | null
  versionStrength: 'stat' | 'content-hash' | null
}

export interface DirectoryCountsDto {
  totalCount: number
  fileCount: number
  directoryCount: number
  otherCount: number
}

export interface DirectoryListingDto {
  path: string
  snapshotId: string
  totalCount: number
  directoryCounts?: DirectoryCountsDto
  entries: FileEntryDto[]
  nextCursor: string | null
  expiresAt: number
}

export interface ShortcutDirectoryDto {
  id: string
  label: string
  path: string
  kind: 'home' | 'standard' | 'custom' | 'root'
  availability?: 'available' | 'unknown'
  reason?: string
}

export interface FileShortcutsDto {
  language?: 'zh' | 'en'
  locale?: string | null
  missingIds?: string[]
  homePath: string | null
  homeSource: 'sftp-realpath' | 'passwd' | 'fallback'
  desktopPath: string | null
  directories: ShortcutDirectoryDto[]
  observedAt: number
}

export interface TextDocumentDto {
  path: string
  size: string
  version: string
  versionStrength: 'content-hash'
  encoding: 'utf-8'
  bom: boolean
  newline: 'lf' | 'crlf' | 'mixed'
  text: string
  contentType: string
}

export interface OperationDto {
  operationId: string
  connectionId: string | null
  seq: number
  kind: string
  state:
    | 'queued'
    | 'running'
    | 'awaiting-user'
    | 'transferring'
    | 'verifying'
    | 'committing'
    | 'sent-to-browser'
    | 'succeeded'
    | 'failed'
    | 'cancelled'
    | 'interrupted'
    | 'unknown'
  cancellable: boolean
  progress: {
    completedBytes?: string
    totalBytes?: string
  } | null
  error: {
    code: string
    message: string
  } | null
  result: Record<string, unknown> | null
  cleanupPending: boolean | null
  createdAt: number
  updatedAt: number
}

export interface SystemOverviewState {
  os: string | null
  versionId: string | null
  prettyName: string | null
  arch: string | null
  hostname: string | null
  kernel: string | null
  uptimeSeconds: number | null
  loadAvg: number[] | null
  cpuPercent: number | null
  memory: {
    totalBytes: string
    availableBytes: string
    usedBytes: string
    usedPercent: number
  } | null
  capabilities: CapabilityDescriptor[]
  observedAt: number
}

export interface WifiNetworkItem {
  networkId: string
  adapterId?: string
  ssidDisplay: string
  security: string
  signal: number
  bssid: string
  connected: boolean
}

export interface WifiAdapterItem {
  id: string
  name: string
  provider: string
  state: string
  enabled: boolean | null
  hardwareBlocked: boolean | null
  currentNetwork: WifiNetworkItem | null
  ipAddresses: string[]
}

export interface SystemNetworkState {
  capability: CapabilityDescriptor
  adapters: WifiAdapterItem[]
  networks: WifiNetworkItem[]
  observedAt: number
  inventory?: NetworkInventoryState
}

export interface NetworkAddress {
  family: 'inet' | 'inet6'
  address: string
  prefixLength: number
  netmask: string | null
  scope: string | null
  broadcast: string | null
  peer: string | null
  validLifetime: number | string | null
  preferredLifetime: number | string | null
}

export interface NetworkInterfaceItem {
  id: string
  ifindex: number
  name: string
  kind: string
  hardwareClass: 'hardware' | 'virtual' | 'unknown'
  medium: 'ethernet' | 'wireless' | 'other' | 'unknown'
  adminUp: boolean | null
  carrier: boolean | null
  operstate: string | null
  mac: string | null
  mtu: number | null
  master: string | null
  link: string | number | null
  addresses: NetworkAddress[]
  hardware: {
    devicePath: string | null
    bus: string | null
    driver: string | null
    permanentMac: string | null
    driverVersion: string | null
    firmwareVersion: string | null
    busInfo: string | null
    vendorId: string | null
    deviceId: string | null
    subsystemVendorId: string | null
    subsystemDeviceId: string | null
    manufacturer: string | null
    product: string | null
    speedMbps: number | null
    duplex: string | null
    driverReasonCode: string | null
  }
  statistics: Record<string, string>
}

export interface NetworkRoute {
  family: 'inet' | 'inet6'
  destination: string
  gateway: string | null
  device: string | null
  metric: number | null
  table: string | number
  protocol: string | null
  type: string
  nextHops: { gateway: string | null; device: string | null; weight: number | null }[]
}

export interface NetworkInventoryState {
  observedAt: number
  interfaces: NetworkInterfaceItem[]
  routes: NetworkRoute[]
  dns: {
    source: string | null
    resolvConfServers: string[]
    stubResolvers: string[]
    servers: string[]
    searchDomains: string[]
    links: { ifindex: number; name: string; servers: string[]; domains: string[] }[]
  }
  capabilities: CapabilityDescriptor[]
}

export interface BluetoothDeviceItem {
  id: string
  address: string
  name: string
  paired: boolean | null
  connected: boolean | null
  adapterId?: string
  audioCapable?: boolean
}

export interface BluetoothAdapterItem {
  id: string
  address: string
  name: string
  powered: boolean | null
  discovering: boolean | null
}

export interface SystemBluetoothState {
  capability: CapabilityDescriptor
  adapters: BluetoothAdapterItem[]
  devices: BluetoothDeviceItem[]
  observedAt: number
}

export interface AudioSinkItem {
  id: string
  serial: string
  name: string
  volumePercent: number
  muted: boolean
}

export interface SystemAudioState {
  capability: CapabilityDescriptor
  defaultSink: AudioSinkItem | null
  observedAt: number
}

export interface DesktopRequestOptions {
  context?: DesktopRequestContext
  publicRequest?: boolean
  accountRequest?: boolean
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  desktopId?: string | null
  idempotencyKey?: string
  body?: unknown
  formData?: FormData
  headers?: Record<string, string>
  signal?: AbortSignal
}

type DesktopAuthMode = 'account' | 'guest' | 'local'
export interface DesktopRequestContext {
  readonly mode: DesktopAuthMode
  readonly token?: string
  readonly desktopId?: string
  readonly ownerScope?: string
  readonly transport: DesktopTransport
  readonly generation: number
}
let identityGeneration = 0
let desktopIdentity: { mode: DesktopAuthMode; token?: string; desktopId?: string; ownerScope?: string; transport: DesktopTransport } = { mode: 'account', transport: defaultDesktopTransport }
export function getDesktopAuthMode(): DesktopAuthMode { return desktopIdentity.mode }
export function getDesktopTransport(): DesktopTransport { return desktopIdentity.transport }
export function captureDesktopRequestContext(): DesktopRequestContext { return Object.freeze({ ...desktopIdentity, generation: identityGeneration }) }
export function isDesktopRequestContextCurrent(context: DesktopRequestContext): boolean { return context.generation === identityGeneration && context.transport === desktopIdentity.transport }
export function getDesktopCacheScope(): string { return `${desktopIdentity.transport.kind}:${desktopIdentity.ownerScope || desktopIdentity.mode}:${identityGeneration}` }
export function setDesktopIdentity(mode: DesktopAuthMode, token?: string, transport: DesktopTransport = defaultDesktopTransport) {
  if ((mode === 'local') !== (transport.kind !== 'cloud')) throw new Error('桌面身份与连接方式不一致')
  desktopIdentity = { mode, token, transport }
  identityGeneration++
}
export function setDesktopRequestContext(desktopId: string, ownerScope?: string) { desktopIdentity.desktopId = desktopId; desktopIdentity.ownerScope = ownerScope }
export function clearDesktopIdentity() { desktopIdentity = { mode: 'account', transport: defaultDesktopTransport }; identityGeneration++ }
export function createGuestSession() {
  return requestDesktopJson<{ token: string; expiresAt: number }>('/guest-session', { method: 'POST', body: {}, publicRequest: true })
}
export function revokeGuestSession() {
  storeGuestToken(null)
  return requestDesktopJson<{ revoked: boolean }>('/guest-session', { method: 'DELETE' })
}

// The guest token is intentionally scoped to one browser tab (sessionStorage):
// a reload reuses the same session instead of minting another one, and a tab
// close never leaves a stale token behind for the next tab to trust blindly.
const GUEST_TOKEN_STORAGE_KEY = 'chery-desktop-guest-token:v1'
export function readStoredGuestToken(): string | null {
  try { return sessionStorage.getItem(GUEST_TOKEN_STORAGE_KEY) } catch { return null }
}
export function storeGuestToken(token: string | null): void {
  try {
    if (token) sessionStorage.setItem(GUEST_TOKEN_STORAGE_KEY, token)
    else sessionStorage.removeItem(GUEST_TOKEN_STORAGE_KEY)
  } catch { /* storage unavailable; the in-memory identity keeps working */ }
}

let guestUnloadRegistered = false
export function registerGuestSessionUnloadRevoke(isActive: () => boolean): void {
  if (guestUnloadRegistered || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
  guestUnloadRegistered = true
  window.addEventListener('pagehide', () => {
    if (!isActive()) return
    const token = desktopIdentity.mode === 'guest' ? desktopIdentity.token : undefined
    storeGuestToken(null)
    if (!token) return
    // Best effort: browsers may drop this request on tab close, so the backend
    // still evicts same-source leftovers when issuing replacements.
    void fetch(`${cloudOrigin}/api/desktop/guest-session`, {
      method: 'DELETE',
      headers: { Authorization: `Guest ${token}` },
      keepalive: true
    }).catch(() => {})
  })
}

export class DesktopClientError extends Error {
  status: number
  code: string
  retryable: boolean
  details: Record<string, unknown> | null

  constructor(
    status: number,
    code: string,
    message: string,
    options: { retryable?: boolean; details?: Record<string, unknown> | null } = {}
  ) {
    super(message)
    this.name = 'DesktopClientError'
    this.status = status
    this.code = code
    this.retryable = Boolean(options.retryable)
    this.details = options.details || null
  }
}

export function createIdempotencyKey(): string {
  return desktopRandomId()
}

async function desktopRequest<T>(path: string, options: DesktopRequestOptions, responseType: 'json' | 'blob'): Promise<{ data: T; headers: Headers }> {
  const identity = options.context || desktopIdentity // Capture before awaiting; old responses never select a new transport.
  // Account authentication is supplied by website middleware, not this snapshot.
  // Never let a late old operation borrow a replacement website identity.
  if (!options.accountRequest && !options.publicRequest && options.context?.mode === 'account' && !isDesktopRequestContextCurrent(options.context)) {
    throw new DesktopClientError(0, 'DESKTOP_CONTEXT_EXPIRED', '原桌面身份已变化，本次请求未发送')
  }
  const transport = options.accountRequest ? getAccountDesktopTransport() : options.publicRequest ? defaultDesktopTransport : identity.transport
  const headers: Record<string, string> = {
    ...(options.headers || {})
  }
  if (!options.publicRequest && !options.accountRequest && (options.desktopId || identity.desktopId)) {
    headers['X-Desktop-ID'] = options.desktopId || identity.desktopId || ''
  }
  const guest = !options.publicRequest && !options.accountRequest && identity.mode === 'guest'
  if (guest) {
    if (!identity.token) throw new DesktopClientError(401, 'GUEST_SESSION_EXPIRED', '访客会话已结束，请重新打开桌面')
    headers.Authorization = `Guest ${identity.token}`
  }
  const method = options.method || (options.body !== undefined || options.formData ? 'POST' : 'GET')
  if (method !== 'GET') headers['Idempotency-Key'] = options.idempotencyKey || createIdempotencyKey()
  try {
    const response = await transport.request(path, { method, headers, body: options.body, formData: options.formData,
      signal: options.signal, responseKind: responseType === 'blob' ? 'binary' : 'json', publicRequest: Boolean(guest || options.publicRequest) })
    if (response.status < 200 || response.status >= 300 || (responseType === 'blob' && response.bodyKind === 'json')) {
      const json = response.body as DesktopApiResponse<Record<string, unknown>> | null
      const payload = json?.data || {}
      throw new DesktopClientError(response.status, typeof payload.code === 'string' ? payload.code : `HTTP_${response.status}`, json?.msg || `请求失败 (${response.status})`, {
        retryable: Boolean(payload.retryable), details: (payload.details || payload) as Record<string, unknown>
      })
    }
    return { data: response.body as T, headers: response.headers }
  } catch (err) {
    if (err instanceof DesktopBridgeError) throw new DesktopClientError(0, err.code, err.message, { retryable: err.retryable })
    throw err instanceof Error ? err : new Error(String(err || '请求失败'))
  }
}

export async function requestDesktopJson<T>(
  path: string,
  options: DesktopRequestOptions = {}
): Promise<T> {
  const { data: json } = await desktopRequest<DesktopApiResponse<T>>(path, options, 'json')
  if (!json || !json.status) {
    const errPayload = (json?.data as Record<string, unknown> | undefined) || {}
    const code = typeof errPayload.code === 'string' ? errPayload.code : 'INVALID_RESPONSE'
    const msg = json?.msg || '接口响应无效'
    const retryable = Boolean(errPayload.retryable)
    const details =
      errPayload.details && typeof errPayload.details === 'object'
        ? (errPayload.details as Record<string, unknown>)
        : errPayload
    throw new DesktopClientError(502, code, msg, { retryable, details })
  }

  return json.data
}

export async function requestDesktopBinary(
  path: string,
  options: DesktopRequestOptions = {}
): Promise<{ blob: Blob; headers: Headers }> {
  const { data: blob, headers } = await desktopRequest<Blob>(path, options, 'blob')
  return { blob, headers }
}

// ==================== Desktop Instance & Profiles ====================

export function createDesktopInstance(clientInstanceId: string) {
  return requestDesktopJson<{
    desktopId: string
    ownerUserId: string
    siteSessionId: string
    activeConnectionId: string | null
    activeAttemptId: string | null
    createdAt: number
  }>('/desktops', {
    method: 'POST',
    idempotencyKey: createIdempotencyKey(),
    body: { clientInstanceId }
  })
}

export function reauthorizeDesktop(desktopId: string, context?: DesktopRequestContext) {
  return requestDesktopJson<{ accessExpiresAt: number }>(`/desktops/${desktopId}/reauthorize`, {
    method: 'POST',
    context,
    body: {}
  })
}

export function deleteDesktopInstance(desktopId: string, context?: DesktopRequestContext) {
  return requestDesktopJson<{ closed: boolean; desktopId: string }>(`/desktops/${desktopId}`, {
    method: 'DELETE', context
  })
}

export function createDesktopWsTicket(desktopId: string, context?: DesktopRequestContext) {
  return requestDesktopJson<{
    ticket: string
    expiresAt: number
    wsPath: string
  }>(`/desktops/${desktopId}/ws-tickets`, {
    method: 'POST',
    context,
    body: {}
  })
}

export function listProfiles(signal?: AbortSignal) {
  return requestDesktopJson<{ items: DesktopProfile[] }>('/profiles', {
    method: 'GET', accountRequest: true, signal
  })
}

export function createProfile(payload: {
  label: string
  host: string
  port: number
  username: string
  rememberHostKey?: boolean
}, signal?: AbortSignal) {
  return requestDesktopJson<DesktopProfile>('/profiles', {
    method: 'POST',
    accountRequest: true,
    signal,
    idempotencyKey: createIdempotencyKey(),
    body: payload
  })
}

export function updateProfile(
  profileId: string,
  payload: { label: string; host: string; port: number; username: string; rememberHostKey?: boolean },
  signal?: AbortSignal
) {
  return requestDesktopJson<DesktopProfile>(`/profiles/${profileId}`, {
    method: 'PUT',
    accountRequest: true,
    signal,
    idempotencyKey: createIdempotencyKey(),
    body: payload
  })
}

export function deleteProfile(profileId: string, signal?: AbortSignal) {
  return requestDesktopJson<{ deleted: boolean }>(`/profiles/${profileId}`, {
    method: 'DELETE', accountRequest: true, signal
  })
}

export function listHostKeys() {
  return requestDesktopJson<{ items: HostKeyRecord[] }>('/host-trust', {
    method: 'GET'
  })
}

export function deleteHostKey(hostKeyId: string, expectedFingerprint: string) {
  return requestDesktopJson<{ deleted: boolean }>(`/host-trust/${hostKeyId}`, {
    method: 'DELETE',
    body: { expectedFingerprint }
  })
}

// ==================== Connection Attempts & Connections ====================

export function startConnectionAttempt(
  desktopId: string,
  payload: { profileId?: string; host?: string; port?: number; username?: string; rememberHostKey?: boolean }
) {
  return requestDesktopJson<ConnectionAttemptDto>('/connection-attempts', {
    method: 'POST',
    desktopId,
    idempotencyKey: createIdempotencyKey(),
    body: payload
  })
}

export function confirmAttemptHostKey(
  desktopId: string,
  attemptId: string,
  payload: { algorithm: string; fingerprint: string; accept: boolean }
) {
  return requestDesktopJson<ConnectionAttemptDto>(`/connection-attempts/${attemptId}/confirm-host`, {
    method: 'POST',
    desktopId,
    idempotencyKey: createIdempotencyKey(),
    body: payload
  })
}

export function authenticateConnectionAttempt(
  desktopId: string,
  attemptId: string,
  password: string
) {
  return requestDesktopJson<ConnectionAttemptDto>(
    `/connection-attempts/${attemptId}/authenticate`,
    {
      method: 'POST',
      desktopId,
      idempotencyKey: createIdempotencyKey(),
      body: { password }
    }
  )
}

export function cancelConnectionAttempt(desktopId: string, attemptId: string, context?: DesktopRequestContext) {
  return requestDesktopJson<ConnectionAttemptDto>(`/connection-attempts/${attemptId}`, {
    method: 'DELETE',
    context,
    desktopId
  })
}

export function getConnectionInfo(desktopId: string, connectionId: string) {
  return requestDesktopJson<ActiveConnectionDto>(`/connections/${connectionId}`, {
    method: 'GET',
    desktopId
  })
}

export function getConnectionCapabilities(desktopId: string, connectionId: string, context?: DesktopRequestContext) {
  return requestDesktopJson<{ capabilities: CapabilityDescriptor[]; limits: Record<string, number | string> }>(`/connections/${connectionId}/capabilities`, { method: 'GET', desktopId, context })
}

export function resolveNetworkOperation(desktopId: string, operationId: string, connectionId: string, context?: DesktopRequestContext) {
  return requestDesktopJson<OperationDto>(`/operations/${operationId}/resolve-network`, {
    method: 'POST', desktopId, context, body: { connectionId, acknowledgeUnknown: true }
  })
}

export function probeSystemCapabilities(desktopId: string, connectionId: string, context?: DesktopRequestContext) {
  return requestDesktopJson<OperationDto>(`/connections/${connectionId}/probe`, {
    method: 'POST',
    desktopId, context,
    body: {}
  })
}

export function closeActiveConnection(desktopId: string, connectionId: string, context?: DesktopRequestContext) {
  return requestDesktopJson<ActiveConnectionDto>(`/connections/${connectionId}`, {
    method: 'DELETE',
    context,
    desktopId
  })
}

// ==================== Terminals ====================

export function listTerminals(desktopId: string, connectionId: string) {
  return requestDesktopJson<{ items: TerminalDto[] }>(
    `/connections/${connectionId}/terminals`,
    {
      method: 'GET',
      desktopId
    }
  )
}

export function createTerminalSession(
  desktopId: string,
  connectionId: string,
  payload: { cols: number; rows: number },
  context?: DesktopRequestContext
) {
  return requestDesktopJson<TerminalDto>(`/connections/${connectionId}/terminals`, {
    method: 'POST',
    desktopId, context,
    idempotencyKey: createIdempotencyKey(),
    body: payload
  })
}

export function closeTerminalSession(
  desktopId: string,
  connectionId: string,
  terminalId: string,
  context?: DesktopRequestContext
) {
  return requestDesktopJson<{ closed: boolean; terminalId: string }>(
    `/connections/${connectionId}/terminals/${terminalId}`,
    {
      method: 'DELETE',
      desktopId, context
    }
  )
}

export interface TerminalGitEntry {
  path: string
  staged: string | null
  unstaged: string | null
  actionable: boolean
}
export interface TerminalGitRepository {
  root: string
  branch: string
  head: string | null
  version: string
  entries: TerminalGitEntry[]
}
export interface TerminalGitCommit {
  hash: string
  time: string
  author: string
  title: string
  message: string
}
export interface TerminalGitCommitFile {
  path: string
  status: 'A' | 'M' | 'D' | 'T'
}
export type TerminalGitScope = { kind: 'group' } | { kind: 'folder'; path: string } | { kind: 'files'; paths: string[] }
export type TerminalGitAction = 'stage' | 'unstage'

export function getTerminalGitStatus(desktopId: string, connectionId: string, cwd: string, context: DesktopRequestContext) {
  return requestDesktopJson<{ repository: TerminalGitRepository | null }>(`/connections/${connectionId}/git/status`, {
    method: 'POST', desktopId, context, body: { cwd }
  })
}
export function updateTerminalGitIndex(desktopId: string, connectionId: string,
  body: { cwd: string; root: string; version: string; action: TerminalGitAction; scope: TerminalGitScope }, context: DesktopRequestContext) {
  return requestDesktopJson<{ repository: TerminalGitRepository | null }>(`/connections/${connectionId}/git/index`, {
    method: 'POST', desktopId, context, body
  })
}
export function getTerminalGitHistory(desktopId: string, connectionId: string,
  body: { cwd: string; root: string; head: string | null; offset: number }, context: DesktopRequestContext) {
  return requestDesktopJson<{ commits: TerminalGitCommit[]; nextOffset: number | null }>(`/connections/${connectionId}/git/history`, {
    method: 'POST', desktopId, context, body
  })
}
export function getTerminalGitCommitFiles(desktopId: string, connectionId: string,
  body: { cwd: string; root: string; commit: string }, context: DesktopRequestContext) {
  return requestDesktopJson<{ files: TerminalGitCommitFile[] }>(`/connections/${connectionId}/git/history`, {
    method: 'POST', desktopId, context, body
  })
}

// ==================== Files & Transfers ====================

export function getFileShortcuts(desktopId: string, connectionId: string) {
  return requestDesktopJson<FileShortcutsDto>(`/connections/${connectionId}/files/shortcuts`, {
    method: 'GET',
    desktopId
  })
}

export function listDirectoryEntries(
  desktopId: string,
  connectionId: string,
  params: {
    path?: string
    cursor?: string
    limit?: number
    sort?: 'name' | 'size' | 'mtime' | 'kind'
    order?: 'asc' | 'desc'
    includeHidden?: boolean
    filter?: string
  } = {}
) {
  const qs = new URLSearchParams()
  if (params.path) qs.set('path', params.path)
  if (params.cursor) qs.set('cursor', params.cursor)
  if (params.limit) qs.set('limit', String(params.limit))
  if (params.sort) qs.set('sort', params.sort)
  if (params.order) qs.set('order', params.order)
  if (params.filter) qs.set('filter', params.filter)
  if (params.includeHidden !== undefined) qs.set('hidden', params.includeHidden ? '1' : '0')
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return requestDesktopJson<DirectoryListingDto>(
    `/connections/${connectionId}/files${suffix}`,
    {
      method: 'GET',
      desktopId
    }
  )
}

export function statRemotePath(desktopId: string, connectionId: string, path: string, context?: DesktopRequestContext) {
  return requestDesktopJson<FileEntryDto>(`/connections/${connectionId}/files/stat`, {
    method: 'POST',
    desktopId, context,
    body: { path }
  })
}

export function createRemoteEntry(
  desktopId: string,
  connectionId: string,
  payload: { directory: string; name: string; kind: 'file' | 'directory' },
  idempotencyKey = createIdempotencyKey(),
  context?: DesktopRequestContext
) {
  return requestDesktopJson<OperationDto>(`/connections/${connectionId}/files/entries`, {
    method: 'POST', desktopId, context, idempotencyKey, body: payload
  })
}

export function deleteRemoteEntry(
  desktopId: string,
  connectionId: string,
  payload: { path: string },
  idempotencyKey = createIdempotencyKey(),
  context?: DesktopRequestContext
) {
  return requestDesktopJson<OperationDto>(`/connections/${connectionId}/files/delete`, {
    method: 'POST',
    desktopId, context,
    idempotencyKey,
    body: payload
  })
}

export function transferRemoteEntry(
  desktopId: string,
  connectionId: string,
  payload: {
    sourcePath: string
    targetDirectory: string
    targetName?: string
    mode: 'copy' | 'cut'
  },
  idempotencyKey = createIdempotencyKey(),
  context?: DesktopRequestContext
) {
  return requestDesktopJson<OperationDto>(`/connections/${connectionId}/files/transfer`, {
    method: 'POST',
    desktopId, context,
    idempotencyKey,
    body: payload
  })
}

export function readRemoteTextFile(desktopId: string, connectionId: string, path: string, context?: DesktopRequestContext) {
  return requestDesktopJson<TextDocumentDto>(`/connections/${connectionId}/files/text`, {
    method: 'POST',
    desktopId, context,
    body: { path }
  })
}

export function saveRemoteTextFile(
  desktopId: string,
  connectionId: string,
  payload: {
    path: string
    baseVersion: string | null
    text: string
    bom: boolean
    newline: 'lf' | 'crlf'
    createOrReplace?: boolean
  },
  context?: DesktopRequestContext
) {
  return requestDesktopJson<OperationDto>(`/connections/${connectionId}/files/text`, {
    method: 'PUT',
    desktopId, context,
    idempotencyKey: createIdempotencyKey(),
    body: payload
  })
}

export function previewRemoteBinaryFile(
  desktopId: string,
  connectionId: string,
  payload: { path: string; kind: 'image' },
  context?: DesktopRequestContext
) {
  return requestDesktopBinary(`/connections/${connectionId}/files/preview`, {
    method: 'POST',
    desktopId, context,
    body: payload
  })
}

export function createUploadSession(
  desktopId: string,
  connectionId: string,
  payload: {
    directory: string
    name: string
    size: string
    conflict: 'reject' | 'replace'
    expectedVersion?: string
  },
  context?: DesktopRequestContext
) {
  return requestDesktopJson<{
    operation: OperationDto
    chunkBytes: number
    nextOffset: string
  }>(`/connections/${connectionId}/uploads`, {
    method: 'POST',
    context,
    desktopId,
    idempotencyKey: createIdempotencyKey(),
    body: payload
  })
}

export function uploadSingleChunk(
  desktopId: string,
  operationId: string,
  payload: { offset: string; sha256: string; chunk: Blob },
  signal?: AbortSignal,
  idempotencyKey = createIdempotencyKey(),
  context?: DesktopRequestContext
) {
  const formData = new FormData()
  formData.append('offset', payload.offset)
  formData.append('sha256', payload.sha256)
  formData.append('chunk', payload.chunk, 'chunk.bin')
  return requestDesktopJson<{ nextOffset: string; receivedBytes: string }>(
    `/uploads/${operationId}/chunks`,
    {
      method: 'PUT',
      context,
      desktopId,
      formData,
      signal,
      idempotencyKey
    }
  )
}

export function completeUploadSession(
  desktopId: string,
  operationId: string,
  payload: { size: string; sha256: string },
  idempotencyKey = createIdempotencyKey(),
  context?: DesktopRequestContext
) {
  return requestDesktopJson<OperationDto>(`/uploads/${operationId}/complete`, {
    method: 'POST',
    context,
    desktopId,
    idempotencyKey,
    body: payload
  })
}

export function createDownloadTicket(desktopId: string, connectionId: string, path: string, context?: DesktopRequestContext) {
  return requestDesktopJson<{
    operation: OperationDto
    ticket: string
    expiresAt: number
  }>(`/connections/${connectionId}/downloads`, {
    method: 'POST',
    context,
    desktopId,
    idempotencyKey: createIdempotencyKey(),
    body: { path }
  })
}

// ==================== Operations & System ====================

export function listOperations(
  desktopId: string,
  params: { connectionId?: string; cursor?: string; limit?: number } = {},
  context?: DesktopRequestContext
) {
  const qs = new URLSearchParams()
  if (params.connectionId) qs.set('connectionId', params.connectionId)
  if (params.cursor) qs.set('cursor', params.cursor)
  if (params.limit) qs.set('limit', String(params.limit))
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return requestDesktopJson<{ items: OperationDto[]; nextCursor: string | null }>(
    `/operations${suffix}`,
    {
      method: 'GET',
      desktopId, context
    }
  )
}

export function getOperationInfo(operationId: string, desktopId?: string) {
  return requestDesktopJson<OperationDto>(`/operations/${operationId}`, {
    method: 'GET',
    desktopId
  })
}

export function cancelOperation(desktopId: string, operationId: string, context?: DesktopRequestContext) {
  return requestDesktopJson<OperationDto>(`/operations/${operationId}/cancel`, {
    method: 'POST',
    context,
    desktopId,
    body: {}
  })
}

export function respondOperationChallenge(
  desktopId: string,
  operationId: string,
  challengeId: string,
  payload: { decision: 'accept' | 'reject'; value?: string },
  context?: DesktopRequestContext
) {
  return requestDesktopJson<OperationDto>(
    `/operations/${operationId}/challenges/${challengeId}/respond`,
    {
      method: 'POST',
      desktopId, context,
      body: payload
    }
  )
}

export function reconcileSystemOperation(
  desktopId: string,
  operationId: string,
  connectionId: string,
  context?: DesktopRequestContext
) {
  return requestDesktopJson<OperationDto>(`/operations/${operationId}/reconcile`, {
    method: 'POST',
    desktopId, context,
    body: { connectionId }
  })
}

export function confirmNetworkCheckpoint(
  desktopId: string,
  operationId: string,
  connectionId: string,
  context?: DesktopRequestContext
) {
  return requestDesktopJson<OperationDto>(`/operations/${operationId}/confirm`, {
    method: 'POST',
    desktopId, context,
    body: { connectionId }
  })
}

export function rollbackNetworkCheckpoint(desktopId: string, operationId: string, connectionId: string, context?: DesktopRequestContext) {
  return requestDesktopJson<OperationDto>(`/operations/${operationId}/rollback`, {
    method: 'POST', desktopId, context, body: { connectionId }
  })
}

export function getSystemSectionState<T>(
  desktopId: string,
  connectionId: string,
  section: 'overview' | 'network' | 'network-details' | 'bluetooth' | 'audio',
  context?: DesktopRequestContext
) {
  return requestDesktopJson<T>(
    `/connections/${connectionId}/system/state?section=${encodeURIComponent(section)}`,
    {
      method: 'GET',
      desktopId, context
    }
  )
}

export function executeSystemAction(
  desktopId: string,
  connectionId: string,
  payload: { action: string; params: Record<string, unknown> },
  context?: DesktopRequestContext
) {
  return requestDesktopJson<OperationDto>(`/connections/${connectionId}/system/actions`, {
    method: 'POST',
    desktopId, context,
    idempotencyKey: createIdempotencyKey(),
    body: payload
  })
}
