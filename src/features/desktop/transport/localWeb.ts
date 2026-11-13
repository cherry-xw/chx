import { localWebHttp, LocalWebError, type LocalWebPage } from '@/api/localWeb'
import { openNativeControl, startNativeDownload } from '@/features/desktop/transport/nativeBrowser'
import type { ControlHandlers, ControlSocket, DesktopTransport, DownloadStart, TransportRequest } from './types'

export interface LocalWebLease {
  assertCurrent(): void
  page(): Promise<LocalWebPage>
  renew(): Promise<void>
  invalidate(message: string): void
  subscribe(listener: (error: Error) => void): () => void
}
/** One immutable parent-login lease per document; never borrows a new cookie identity. */
export class LocalWebDesktopTransport implements DesktopTransport {
  readonly kind = 'local-web' as const
  readonly ownsHeartbeat = false
  private controllers = new Set<AbortController>()
  private sockets = new Set<ControlSocket>()
  private readonly lease: LocalWebLease
  constructor(lease: LocalWebLease) {
    this.lease = lease
    lease.subscribe(() => {
      for (const controller of this.controllers) controller.abort()
      for (const socket of this.sockets) socket.close(4003, '本地登录或页面会话已结束')
      this.controllers.clear(); this.sockets.clear()
    })
  }
  async prepare() { this.lease.assertCurrent(); return { ownerScope: (await this.lease.page()).ownerScope } }
  // A desktop is a child of the document's page session. Returning to configuration
  // must not consume another of the account's four page slots.
  async release() {}
  renewSession() { return this.lease.renew() }
  onClosed(listener: (error: Error) => void) { return this.lease.subscribe(listener) }
  async request(path: string, options: TransportRequest) {
    this.lease.assertCurrent()
    const page = await this.lease.page()
    this.lease.assertCurrent()
    options.signal?.throwIfAborted()
    const controller = new AbortController()
    const abort = () => controller.abort(options.signal?.reason)
    options.signal?.addEventListener('abort', abort, { once: true }); this.controllers.add(controller)
    try {
      const response = await localWebHttp(`/desktop${path}`, { ...options, signal: controller.signal,
        headers: { ...options.headers, Authorization: `LocalWeb ${page.token}` } })
      this.lease.assertCurrent()
      if (response.status === 401) {
        const message = '本地页面会话已失效，连接已关闭；草稿可先复制，再重新登录。'
        this.lease.invalidate(message)
        throw new LocalWebError(401, 'LOCAL_WEB_SESSION_EXPIRED', message)
      }
      return response
    } finally { options.signal?.removeEventListener('abort', abort); this.controllers.delete(controller) }
  }
  openControl(input: { desktopId: string; ticket: string; wsPath?: string }, handlers: ControlHandlers) {
    this.lease.assertCurrent()
    const socket = openNativeControl(input, { ...handlers,
      onFrame: frame => {
        if (frame.type === 'auth.revoked') this.lease.invalidate('本地页面会话已撤销；旧连接已关闭，草稿可先复制，再重新登录。')
        else handlers.onFrame(frame)
      },
      onClose: (code, reason) => { this.sockets.delete(socket); handlers.onClose(code, reason) }
    })
    this.sockets.add(socket)
    return socket
  }
  async startDownload(input: DownloadStart) { this.lease.assertCurrent(); await this.lease.page(); this.lease.assertCurrent(); await startNativeDownload(input) }
}
