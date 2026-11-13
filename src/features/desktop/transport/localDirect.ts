import { directFailure, directId, directRecord, localDirectHttp, localDirectRaw, parseLocalDirectAddress, requestLocalDirect, validateDirectInfo, validateDirectSession, type LocalDirectSession, type LocalDirectSummary } from '@/api/localDirect'
import type { BrowserDownloadState } from '@/api/desktopBridge'
import { desktopRandomId } from '@/features/desktop/randomId'
import { openNativeControl } from '@/features/desktop/transport/nativeBrowser'
import type { ControlHandlers, ControlSocket, DesktopTransport, DownloadDestination, DownloadStart, TransportRequest } from './types'

const MAX_DOWNLOAD_BYTES = 1024 * 1024 * 1024
export class LocalDirectDesktopTransport implements DesktopTransport {
  readonly kind = 'local-direct' as const
  readonly ownsHeartbeat = false
  readonly origin: string
  #session: LocalDirectSession | null = null
  #client = ''
  #closed = false
  #controllers = new Set<AbortController>()
  #sockets = new Set<ControlSocket>()
  #downloads = new Map<string, { controller: AbortController; desktopId: string; done: Promise<void> }>()
  #listeners = new Set<(error: Error) => void>()
  #downloadListeners = new Set<(state: BrowserDownloadState) => void>()
  #renewal: Promise<void> | null = null
  #timer: ReturnType<typeof setTimeout> | undefined
  #opening = false
  #pagehide = () => { void this.release() }

  constructor(origin: string) { this.origin = parseLocalDirectAddress(origin).origin }
  summary(): LocalDirectSummary | null {
    if (!this.#session) return null
    const { token: _secret, ...summary } = this.#session
    return structuredClone(summary)
  }
  async connect(accessKey: string, clientInstanceId: string) {
    if (this.#closed || this.#opening || this.#session) throw directFailure('LOCAL_DIRECT_BUSY', '本地准入正在处理或已结束，请重新连接')
    if (!accessKey || accessKey.length > 512 || /[\s\x00-\x1f]/.test(accessKey)) throw directFailure('LOCAL_DIRECT_KEY_REQUIRED', '请填写本机生成的映射访问密钥，不是 SSH 密码')
    this.#opening = true
    this.#client = clientInstanceId
    try {
      const info = await this.#job(signal => requestLocalDirect<unknown>(this.origin, '/info', { signal }), 15000)
      validateDirectInfo(info)
      if (this.#closed) throw directFailure('REQUEST_ABORTED', '本地准入已取消')
      const session = await this.#job(signal => requestLocalDirect<unknown>(this.origin, '/sessions', { method: 'POST', body: { accessKey, clientInstanceId, requestId: desktopRandomId() }, signal }), 15000)
      accessKey = ''
      // Even invalid/late responses must only be revoked at the original endpoint.
      try { validateDirectSession(session, info) }
      catch (error) { await this.#revokeCandidate(session); throw error }
      if (this.#closed) { await this.#revokeCandidate(session); throw directFailure('REQUEST_ABORTED', '本地准入已取消') }
      this.#session = session
      this.#schedule()
      if (typeof window !== 'undefined') window.addEventListener?.('pagehide', this.#pagehide)
      return this.summary()!
    } finally { accessKey = ''; this.#opening = false }
  }
  async prepare(clientInstanceId: string) {
    const session = this.#current()
    if (this.#client !== clientInstanceId) throw directFailure('LOCAL_DIRECT_CONTEXT_EXPIRED', '本地准入不属于当前页面')
    return { ownerScope: session.ownerScope }
  }
  assertTarget(host: string, port: number) {
    const target = this.#current().mapping.target
    if (host.toLowerCase() !== target.host.toLowerCase() || port !== target.port) throw directFailure('LOCAL_DIRECT_TARGET_MISMATCH', `入口与映射固定目标 ${target.host}:${target.port} 不匹配；请选择正确入口，或回本机修改映射`)
  }
  #current() {
    const session = this.#session
    if (this.#closed || !session) throw directFailure('LOCAL_DIRECT_AUTH_REQUIRED', '请先连接本地服务并填写映射访问密钥')
    if (Date.now() >= session.expiresAt || Date.now() >= session.absoluteExpiresAt) {
      this.#invalidate(directFailure('LOCAL_DIRECT_SESSION_EXPIRED', '本地准入已到期，请重新填写映射密钥；草稿可先复制'))
      throw directFailure('LOCAL_DIRECT_SESSION_EXPIRED', '本地准入已到期，请重新连接')
    }
    return session
  }
  async #job<T>(action: (signal: AbortSignal) => Promise<T>, timeout = 90000, external?: AbortSignal): Promise<T> {
    external?.throwIfAborted()
    const controller = new AbortController()
    const signal = external ? AbortSignal.any([external, controller.signal]) : controller.signal
    this.#controllers.add(controller)
    const timer = setTimeout(() => controller.abort(), timeout)
    try { return await action(signal) }
    finally { clearTimeout(timer); this.#controllers.delete(controller) }
  }
  async request(path: string, options: TransportRequest) {
    const session = this.#current()
    // Never accept website/guest/cookie credentials from a caller.
    const headers: Record<string, string> = {}
    for (const [key, value] of Object.entries(options.headers)) {
      if (!['x-desktop-id', 'idempotency-key', 'content-type'].includes(key.toLowerCase())) throw directFailure('LOCAL_DIRECT_INVALID_HEADER', '不允许的本地请求头')
      if (!(options.formData && key.toLowerCase() === 'content-type')) headers[key] = value
    }
    headers.Authorization = `LocalDirect ${session.token}`
    const response = await this.#job(signal => localDirectHttp(this.origin, `/api/desktop${path}`, { ...options, headers, signal }), 90000, options.signal)
    if (this.#closed || this.#session !== session) throw directFailure('LOCAL_DIRECT_CONTEXT_EXPIRED', '原本地准入已结束，请核对旧操作结果')
    if (response.status === 401) this.#invalidate(directFailure('LOCAL_DIRECT_SESSION_EXPIRED', '映射已停用、改动或凭据失效，请重新连接；旧草稿可先复制'))
    return response
  }
  openControl(input: { desktopId: string; ticket: string; wsPath?: string }, handlers: ControlHandlers) {
    this.#current()
    const socket = openNativeControl({ ...input, origin: this.origin }, {
      ...handlers,
      onClose: (code, reason) => {
        this.#sockets.delete(socket)
        if (code === 4003) this.#invalidate(directFailure('LOCAL_DIRECT_SESSION_EXPIRED', '本地控制会话已失效，请重新连接'))
        handlers.onClose(code, reason)
      }
    })
    this.#sockets.add(socket)
    return socket
  }
  renewSession(): Promise<void> {
    if (this.#renewal) return this.#renewal
    const session = this.#current()
    const pending = this.#job(signal => requestLocalDirect<unknown>(this.origin, `/sessions/${session.sessionId}/renew`, { method: 'POST', body: { requestId: desktopRandomId() }, token: session.token, signal }), 15000).then(value => {
      if (this.#closed || this.#session !== session) return
      if (!directRecord(value) || value.sessionId !== session.sessionId || !Number.isSafeInteger(value.expiresAt) || Number(value.expiresAt) <= Date.now() || Number(value.expiresAt) > session.absoluteExpiresAt) throw directFailure('LOCAL_DIRECT_INVALID_RESPONSE', '本地续期响应无效')
      session.expiresAt = Number(value.expiresAt)
      this.#schedule()
    }).catch(error => { if (!this.#closed) this.#invalidate(directFailure('LOCAL_DIRECT_SESSION_EXPIRED', '本地准入续期失败，请重新连接；未保存草稿保留')); throw error })
      .finally(() => { if (this.#renewal === pending) this.#renewal = null })
    this.#renewal = pending
    return pending
  }
  #schedule() {
    clearTimeout(this.#timer)
    const session = this.#session!
    this.#timer = setTimeout(() => { void this.renewSession().catch(() => {}) }, Math.max(1, Math.floor((session.expiresAt - Date.now()) * 2 / 3)))
    this.#timer.unref?.()
  }
  onClosed(listener: (error: Error) => void) { this.#listeners.add(listener); return () => { this.#listeners.delete(listener) } }
  onDownload(listener: (state: BrowserDownloadState) => void) { this.#downloadListeners.add(listener); return () => { this.#downloadListeners.delete(listener) } }
  #emit(state: BrowserDownloadState) { for (const listener of this.#downloadListeners) listener({ ...state, source: 'file-system' }) }
  #invalidate(error: Error) {
    if (this.#closed) return
    void this.release()
    for (const listener of this.#listeners) listener(error)
  }
  async #revokeCandidate(value: unknown) {
    if (!directRecord(value) || !directId(value.sessionId) || typeof value.token !== 'string' || !/^[A-Za-z0-9_-]{32,512}$/.test(value.token)) return
    await requestLocalDirect(this.origin, `/sessions/${value.sessionId}`, { method: 'DELETE', token: value.token, signal: AbortSignal.timeout(2000) }).catch(() => {})
  }
  async release() {
    if (this.#closed) return
    this.#closed = true
    clearTimeout(this.#timer)
    if (typeof window !== 'undefined') window.removeEventListener?.('pagehide', this.#pagehide)
    const session = this.#session
    this.#session = null
    for (const controller of this.#controllers) controller.abort()
    for (const download of this.#downloads.values()) download.controller.abort()
    for (const socket of this.#sockets) socket.close(1000, 'Page session closed')
    this.#sockets.clear()
    await this.#revokeCandidate(session)
  }
  prepareDownload(suggestedName: string): Promise<DownloadDestination> {
    this.#current()
    const browser = typeof window === 'undefined' ? undefined : window as unknown as { showSaveFilePicker?: (options: { suggestedName: string }) => Promise<DownloadDestination> }
    if (!browser?.showSaveFilePicker) return Promise.reject(directFailure('LOCAL_DIRECT_SAVE_UNSUPPORTED', '当前浏览器不支持流式保存文件；未创建下载任务，请使用支持保存选择器的 Chrome'))
    // Called synchronously by Runtime in the original click, before its first await.
    return browser.showSaveFilePicker({ suggestedName })
  }
  async startDownload(input: DownloadStart) {
    this.#current()
    if (!input.destination || !directId(input.operationId) || input.expiresAt <= Date.now()) throw directFailure('LOCAL_DIRECT_SAVE_NOT_PREPARED', '保存位置未准备好或下载票据已过期，请重新点击下载')
    if (this.#downloads.has(input.operationId)) throw directFailure('LOCAL_DIRECT_DOWNLOAD_BUSY', '该下载已经开始，不重复消费票据')
    const controller = new AbortController()
    const done = this.#save(input, input.destination, controller.signal).finally(() => { this.#downloads.delete(input.operationId) })
    this.#downloads.set(input.operationId, { controller, desktopId: input.desktopId, done })
    // Save is observed in task events; returning now makes cancellation available.
    void done.catch(() => {})
  }
  async #cancelCore(desktopId: string, operationId: string) {
    if (this.#closed) return
    await this.request(`/operations/${operationId}/cancel`, { method: 'POST', headers: { 'X-Desktop-ID': desktopId, 'Idempotency-Key': desktopRandomId() }, body: {}, responseKind: 'json' }).catch(() => {})
  }
  async cancelDownload(operationId: string) {
    const download = this.#downloads.get(operationId)
    if (!download) return
    download.controller.abort()
    await download.done
  }
  async #save(input: DownloadStart, destination: DownloadDestination, signal: AbortSignal) {
    let writer: Awaited<ReturnType<DownloadDestination['createWritable']>> | undefined
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
    let received = 0
    const timer = setTimeout(() => { this.#downloads.get(input.operationId)?.controller.abort() }, 30 * 60 * 1000)
    this.#emit({ operationId: input.operationId, state: 'in_progress', bytesReceived: 0 })
    try {
      const session = this.#current()
      const body = new URLSearchParams({ ticket: input.ticket })
      const response = await localDirectRaw(this.origin, `/api/desktop/downloads/${input.operationId}/content`, { method: 'POST', body, signal,
        headers: { Authorization: `LocalDirect ${session.token}`, 'X-Desktop-ID': input.desktopId, 'Content-Type': 'application/x-www-form-urlencoded' } })
      signal.throwIfAborted()
      this.#current()
      const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
      if (response.status !== 200 || type !== 'application/octet-stream' || !response.body) { await response.body?.cancel(); throw new Error('下载响应无效，未将错误正文写入文件') }
      const rawLength = response.headers.get('content-length')
      const length = rawLength !== null && /^\d+$/.test(rawLength) ? Number(rawLength) : undefined
      if (rawLength !== null && (length === undefined || !Number.isSafeInteger(length) || length > MAX_DOWNLOAD_BYTES)) { await response.body.cancel(); throw new Error('下载长度无效或超过 1 GiB 上限') }
      reader = response.body.getReader()
      writer = await destination.createWritable()
      signal.throwIfAborted()
      let lastProgress = 0
      for (;;) {
        const chunk = await reader.read()
        signal.throwIfAborted()
        this.#current()
        if (chunk.done) break
        received += chunk.value.byteLength
        if (received > MAX_DOWNLOAD_BYTES || (length !== undefined && received > length)) throw new Error('下载超过声明长度或大小上限')
        await writer.write(chunk.value)
        if (Date.now() - lastProgress > 250) {
          this.#emit({ operationId: input.operationId, state: 'in_progress', bytesReceived: received, totalBytes: length })
          lastProgress = Date.now()
        }
      }
      if (length !== undefined && received !== length) throw new Error('下载长度不完整')
      signal.throwIfAborted()
      await writer.close()
      signal.throwIfAborted()
      this.#current()
      this.#emit({ operationId: input.operationId, state: 'complete', bytesReceived: received, totalBytes: length })
    } catch {
      await reader?.cancel().catch(() => {})
      await writer?.abort().catch(() => {})
      this.#emit({ operationId: input.operationId, state: 'interrupted', bytesReceived: received,
        error: writer ? '保存中断或落盘结果未知，请核对目标文件；可能留有残留，不保证原文件未变化' : '下载失败或已取消，未开始写文件；请核对本地服务与核心任务' })
      await this.#cancelCore(input.desktopId, input.operationId)
    } finally { clearTimeout(timer); reader?.releaseLock() }
  }
}
