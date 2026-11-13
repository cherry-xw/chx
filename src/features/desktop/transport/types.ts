import type { BrowserDownloadState, DesktopTransportKind, LocalBridgeHello } from '@/api/desktopBridge'

export interface TransportRequest {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  headers: Record<string, string>
  body?: unknown
  formData?: FormData
  signal?: AbortSignal
  responseKind: 'json' | 'binary'
  publicRequest?: boolean
}
export interface TransportResponse { status: number; headers: Headers; bodyKind: 'json' | 'binary' | 'empty'; body?: unknown }
export interface ControlFrame { v: 1; type: string; seq?: number; desktopId?: string; connectionId?: string; terminalId?: string; operationId?: string; requestId?: string; payload: Record<string, unknown> }
export interface ControlHandlers { onFrame(frame: ControlFrame): void; onClose(code: number, reason: string): void; onError(error: Error): void }
export interface ControlSocket {
  readonly state: 'connecting' | 'open' | 'closed'
  readonly bufferedAmount: number
  send(frame: string): void
  close(code?: number, reason?: string): void
}
export interface DownloadDestination { createWritable(): Promise<{ write(data: Uint8Array): Promise<void>; close(): Promise<void>; abort(): Promise<void> }> }
export interface DownloadStart { desktopId: string; operationId: string; ticket: string; expiresAt: number; destination?: DownloadDestination }
export interface DesktopTransport {
  readonly kind: DesktopTransportKind
  readonly ownsHeartbeat: boolean
  prepare(clientInstanceId: string): Promise<{ ownerScope?: string }>
  request(path: string, request: TransportRequest): Promise<TransportResponse>
  openControl(input: { desktopId: string; ticket: string; wsPath?: string }, handlers: ControlHandlers): ControlSocket
  startDownload(input: DownloadStart): Promise<void>
  prepareDownload?(suggestedName: string): Promise<DownloadDestination>
  cancelDownload?(operationId: string): Promise<void>
  renewSession?(): Promise<void>
  onDownload?(listener: (change: BrowserDownloadState) => void): () => void
  onClosed?(listener: (error: Error) => void): () => void
  probe?(clientInstanceId: string): Promise<LocalBridgeHello>
  release(): Promise<void>
}
