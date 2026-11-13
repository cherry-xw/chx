/** Non-secret bridge contracts. Credentials remain exclusively in the extension. */
export type DesktopTransportKind = 'cloud' | 'local-extension' | 'local-web' | 'local-direct'
export interface LocalBridgeConfig { bridgeVersion: 1; extensionId: string; allowedWebOrigins: readonly string[]; defaultPort: number; websiteUrl: string }
export interface LocalBridgeHello {
  pageContextId: string
  extensionVersion: string
  runtime: { state: 'ready' | 'not-running' | 'not-paired' | 'incompatible'; version?: string; instanceId?: string; bootId?: string; coreRevision?: string; code?: string }
  capabilities: string[]
  limits: Record<string, unknown>
}
export interface BrowserDownloadState {
  operationId: string
  downloadId?: number
  source?: 'extension' | 'file-system'
  state: 'in_progress' | 'complete' | 'interrupted' | 'unknown'
  error?: string
  bytesReceived?: number
  totalBytes?: number
}
export class DesktopBridgeError extends Error {
  readonly code: string
  readonly retryable: boolean
  constructor(code: string, message: string, retryable = false) {
    super(message)
    this.name = 'DesktopBridgeError'
    this.code = code
    this.retryable = retryable
  }
}
export interface BridgePort {
  postMessage(value: unknown): void
  disconnect(): void
  onMessage: { addListener(listener: (value: unknown) => void): void; removeListener(listener: (value: unknown) => void): void }
  onDisconnect: { addListener(listener: () => void): void; removeListener(listener: () => void): void }
}
export interface ExternalBridgeRuntime { connect(id: string, options: { name: string }): BridgePort; lastError?: { message?: string } }
export function bridgeRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) throw new DesktopBridgeError('BRIDGE_PROTOCOL_ERROR', '本地桥接响应格式无效')
  return value as Record<string, unknown>
}
export function bridgeId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new DesktopBridgeError('BRIDGE_PROTOCOL_ERROR', '本地桥接对象标识无效')
  return value
}
