import { DesktopBridgeError, bridgeId, bridgeRecord, type BridgePort, type BrowserDownloadState, type ExternalBridgeRuntime, type LocalBridgeConfig, type LocalBridgeHello } from '@/api/desktopBridge'
import type { ControlHandlers, ControlSocket, DesktopTransport, DownloadStart, TransportRequest, TransportResponse } from './types'

interface Pending {
  expected: string
  resolve(payload: Record<string, unknown>): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
  cleanup(): void
}
interface HttpJob {
  size: number
  reserve: number
  large: boolean
  priority: boolean
  running: boolean
  run(): Promise<void>
  fail(error: Error): void
  cleanup(): void
  timer: ReturnType<typeof setTimeout>
}
interface LocalSocket extends ControlSocket { state: 'connecting' | 'open' | 'closed'; id?: string; seq: number; handlers: ControlHandlers; early: Record<string, unknown>[] }
const failure = (code: string, message: string) => new DesktopBridgeError(code, message)
const aborted = () => failure('REQUEST_ABORTED', '请求已取消；已发生的写操作仍需核对')
let generation = 0

/** Bound trusted application DTOs before serializing or posting; omit optional undefined fields. */
function jsonSize(value: unknown, limit: number): number {
  let size = 0, nodes = 0
  const active = new Set<object>()
  const add = (amount: number) => { size += amount; if (size > limit) throw failure('BRIDGE_BODY_TOO_LARGE', '请求正文超过本地桥接限制') }
  const string = (text: string) => {
    if (text.length > limit) throw failure('BRIDGE_BODY_TOO_LARGE', '请求正文超过本地桥接限制')
    add(new TextEncoder().encode(text).byteLength + 2)
    for (const char of text) if (char === '"' || char === '\\') add(1); else if (char.charCodeAt(0) < 32) add(5)
  }
  const visit = (item: unknown, depth: number) => {
    if (++nodes > 65536 || depth > 64) throw failure('BRIDGE_PROTOCOL_ERROR', '请求结构过于复杂')
    if (item === null) return add(4)
    if (typeof item === 'string') return string(item)
    if (typeof item === 'boolean') return add(5)
    if (typeof item === 'number' && Number.isFinite(item)) return add(String(item).length)
    if (!item || typeof item !== 'object' || active.has(item)) throw failure('BRIDGE_PROTOCOL_ERROR', '请求正文无效')
    active.add(item); add(2)
    if (Array.isArray(item)) for (const child of item) { add(1); visit(child, depth + 1) }
    else for (const [key, child] of Object.entries(bridgeRecord(item))) if (child !== undefined) { string(key); add(2); visit(child, depth + 1) }
    active.delete(item)
  }
  visit(value, 0)
  return size
}

export class ExtensionDesktopTransport implements DesktopTransport {
  readonly kind = 'local-extension' as const
  readonly ownsHeartbeat = true
  private config: LocalBridgeConfig | null
  private runtime?: ExternalBridgeRuntime
  private port: BridgePort | null = null
  private readonly generation = ++generation
  private context: string | null = null
  private hello: Promise<LocalBridgeHello> | null = null
  private opening: Promise<{ ownerScope: string }> | null = null
  private pending = new Map<string, Pending>()
  private retired = new Set<string>()
  private stopped = false
  private closing: Promise<void> | null = null
  private socket: LocalSocket | null = null
  private http = new Set<HttpJob>()
  private pumping = false
  private downloads = new Set<(change: BrowserDownloadState) => void>()
  private closed = new Set<(error: Error) => void>()
  constructor(config: LocalBridgeConfig | null, runtime?: ExternalBridgeRuntime) { this.config = config; this.runtime = runtime }

  probe(clientInstanceId: string): Promise<LocalBridgeHello> {
    if (this.stopped) return Promise.reject(failure('LOCAL_SESSION_EXPIRED', '本地通道已结束，请重新检测'))
    if (this.hello) return this.hello
    this.hello = this.handshake(clientInstanceId).catch((error: unknown) => { this.fail(error instanceof Error ? error : failure('EXTENSION_MISSING', '未检测到浏览器扩展')); throw error })
    return this.hello
  }
  private async handshake(clientInstanceId: string): Promise<LocalBridgeHello> {
    if (!this.config) throw failure('BRIDGE_CONFIGURATION_ERROR', '此网页构建尚未配置本机直连扩展')
    const origin = window.location.origin
    if (!this.config.allowedWebOrigins.includes(origin)) throw failure('ORIGIN_NOT_ALLOWED', '当前网站不在本机直连允许列表中')
    this.runtime ??= (globalThis as { chrome?: { runtime?: ExternalBridgeRuntime } }).chrome?.runtime
    if (!this.runtime?.connect) throw failure('EXTENSION_UNSUPPORTED', '当前浏览器不支持扩展直连，请使用 Chrome 148 或更新版本')
    try { this.port = this.runtime.connect(this.config.extensionId, { name: 'chery.desktop.v1' }) }
    catch { throw failure('EXTENSION_MISSING', '未检测到浏览器扩展，请检查安装与扩展ID') }
    this.port.onMessage.addListener(this.receive)
    this.port.onDisconnect.addListener(this.disconnected)
    const data = await this.command('hello', { clientInstanceId, origin, desktopProtocolVersion: 1 }, 'hello.result', 5000)
    const runtime = bridgeRecord(data.runtime)
    if (typeof data.extensionVersion !== 'string' || !['ready', 'not-running', 'not-paired', 'incompatible'].includes(String(runtime.state)) ||
        !Array.isArray(data.capabilities) || data.capabilities.some((value) => typeof value !== 'string')) throw failure('BRIDGE_PROTOCOL_ERROR', '扩展握手响应无效')
    bridgeRecord(data.limits)
    if (runtime.state === 'ready' && (!['http', 'websocket', 'arraybuffer', 'native-download', 'response-ack'].every((name) => (data.capabilities as string[]).includes(name)) ||
        typeof runtime.version !== 'string' || typeof runtime.coreRevision !== 'string' || !runtime.instanceId || !runtime.bootId)) throw failure('BRIDGE_VERSION_MISMATCH', '扩展不支持当前桌面协议，请更新')
    return data as unknown as LocalBridgeHello
  }
  async prepare(clientInstanceId: string): Promise<{ ownerScope: string }> {
    const hello = await this.probe(clientInstanceId)
    if (hello.runtime.state !== 'ready') {
      const state = hello.runtime.state
      throw failure(state === 'not-paired' ? 'LOCAL_NOT_PAIRED' : state === 'incompatible' ? hello.runtime.code || 'BRIDGE_VERSION_MISMATCH' : 'LOCAL_UNAVAILABLE',
        state === 'not-paired' ? '请从本地托盘复制配对码，在扩展设置中完成配对' : state === 'incompatible' ? '本地实例或版本不匹配，请重新配对或更新' : '本地程序未运行或端口不一致')
    }
    if (!this.opening) this.opening = this.command('session.open', {}, 'session.open.result', 10000).then((data) => {
      if (typeof data.ownerScope !== 'string' || !/^local:[A-Za-z0-9_-]{1,128}$/.test(data.ownerScope) || !Number.isSafeInteger(data.expiresAt) || Number(data.expiresAt) <= Date.now()) throw failure('BRIDGE_PROTOCOL_ERROR', '本地会话响应无效')
      return { ownerScope: data.ownerScope }
    })
    return this.opening
  }
  private post(type: string, payload: unknown, requestId?: string) {
    if (!this.port || this.stopped) throw failure('LOCAL_SESSION_EXPIRED', '本地通道已结束')
    this.port.postMessage({ bridgeVersion: 1, type, generation: this.generation, ...(this.context ? { pageContextId: this.context } : {}), ...(requestId ? { requestId } : {}), payload })
  }
  private command(type: string, payload: Record<string, unknown>, expected: string, timeout = 90000, signal?: AbortSignal) {
    if (signal?.aborted) return Promise.reject(aborted())
    if (this.stopped || (this.closing && type !== 'session.close')) return Promise.reject(failure('LOCAL_SESSION_EXPIRED', '本地通道已结束'))
    const id = crypto.randomUUID()
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const abort = () => { try { this.post('request.cancel', { targetRequestId: id }, crypto.randomUUID()) } catch { this.fail(aborted()) } }
      const cleanup = () => signal?.removeEventListener('abort', abort)
      const timer = setTimeout(() => {
        this.pending.delete(id); this.retire(id); cleanup()
        reject(failure(type === 'hello' ? 'EXTENSION_MISSING' : 'REQUEST_TIMEOUT', type === 'hello' ? '未检测到浏览器扩展，请检查安装与扩展ID' : '本地请求超时；写操作结果需核对'))
      }, timeout)
      this.pending.set(id, { expected, resolve: (data) => signal?.aborted ? reject(aborted()) : resolve(data), reject, timer, cleanup })
      signal?.addEventListener('abort', abort, { once: true })
      try { this.post(type, payload, id) }
      catch (error) { this.pending.delete(id); clearTimeout(timer); cleanup(); reject(error) }
    })
  }
  private retire(id: string) { this.retired.add(id); if (this.retired.size > 1024) this.retired.delete(this.retired.values().next().value!) }
  private receive = (value: unknown) => {
    if (this.stopped) return
    try {
      const message = bridgeRecord(value)
      if (message.bridgeVersion !== 1 || message.generation !== this.generation) return // Old context cannot affect this generation.
      const context = bridgeId(message.pageContextId)
      const type = String(message.type), data = bridgeRecord(message.payload)
      if (!this.context) {
        if (type !== 'hello.result' || context !== data.pageContextId) throw failure('BRIDGE_PROTOCOL_ERROR', '扩展未正确建立页面上下文')
        this.context = context
      }
      if (context !== this.context) return
      if (type === 'page.challenge') { this.post('page.alive', { nonce: bridgeId(data.nonce) }); return }
      if (type === 'download.changed') {
        bridgeId(data.operationId)
        if (!Number.isSafeInteger(data.downloadId) || !['in_progress', 'complete', 'interrupted', 'unknown'].includes(String(data.state))) throw failure('BRIDGE_PROTOCOL_ERROR', '浏览器下载状态无效')
        for (const listener of this.downloads) listener(data as unknown as BrowserDownloadState)
        return
      }
      if (type === 'ws.event') { this.socketEvent(data); return }
      if (type === 'ws.closed') {
        const socket = this.socket
        if (socket && socket.id === data.socketId) { this.socket = null; socket.state = 'closed'; socket.handlers.onClose(Number(data.code), typeof data.reason === 'string' ? data.reason : '') }
        return
      }
      if (type === 'bridge.error' && !message.requestId) throw this.bridgeError(data)
      const id = bridgeId(message.requestId)
      const pending = this.pending.get(id)
      if (!pending) {
        if (type === 'http.response' && this.retired.has(id)) this.post('http.response.ack', { targetRequestId: id })
        return
      }
      if (type !== pending.expected && type !== 'bridge.error') throw failure('BRIDGE_PROTOCOL_ERROR', '扩展请求回应类型不匹配')
      clearTimeout(pending.timer); pending.cleanup(); this.pending.delete(id); this.retire(id)
      if (type === 'bridge.error') pending.reject(this.bridgeError(data))
      else {
        pending.resolve(data)
        // Awaiting request() validates/delivers the response before this credit is returned.
        if (type === 'http.response') queueMicrotask(() => {
          if (!this.stopped) { try { this.post('http.response.ack', { targetRequestId: id }) } catch { this.fail(failure('LOCAL_CHANNEL_INTERRUPTED', '本地通道已中断')) } }
        })
      }
    } catch (error) { this.fail(error instanceof Error ? error : failure('BRIDGE_PROTOCOL_ERROR', '扩展响应无效')) }
  }
  private bridgeError(data: Record<string, unknown>) {
    return new DesktopBridgeError(typeof data.code === 'string' ? data.code : 'BRIDGE_PROTOCOL_ERROR', typeof data.message === 'string' ? data.message : '本地通道已中断', data.retryable === true)
  }
  private disconnected = () => {
    // Reading lastError consumes Chrome's diagnostic without exposing its raw message.
    void this.runtime?.lastError
    this.fail(failure(this.context ? 'LOCAL_CHANNEL_INTERRUPTED' : 'EXTENSION_MISSING', this.context ? '本地连接通道已中断，SSH会话已结束；草稿可先复制' : '未检测到浏览器扩展，请检查安装与扩展ID'))
  }
  private fail(error: Error) {
    if (this.stopped) return
    this.stopped = true
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.cleanup(); pending.reject(error) }
    this.pending.clear()
    for (const job of [...this.http]) if (!job.running) job.fail(error)
    const socket = this.socket; this.socket = null
    if (socket) { socket.state = 'closed'; socket.handlers.onClose(4003, error.message) }
    const port = this.port; this.port = null
    port?.onMessage.removeListener(this.receive); port?.onDisconnect.removeListener(this.disconnected)
    try { port?.disconnect() } catch { /* already disconnected */ }
    if (!this.closing) for (const listener of this.closed) listener(error)
    this.downloads.clear(); this.closed.clear(); this.retired.clear()
  }

  request(path: string, options: TransportRequest): Promise<TransportResponse> {
    if (options.signal?.aborted) return Promise.reject(aborted())
    if (this.stopped || this.closing || !this.opening) return Promise.reject(failure('LOCAL_SESSION_EXPIRED', '请先建立本地页面会话'))
    const url = new URL(`/api/desktop${path}`, 'https://bridge.invalid')
    const query: Record<string, string> = {}
    for (const [key, value] of url.searchParams) { if (key in query) return Promise.reject(failure('BRIDGE_PROTOCOL_ERROR', '查询参数重复')); query[key] = value }
    const large = options.responseKind === 'binary' || (options.method === 'POST' && /\/files\/text$/.test(url.pathname))
    const editor = options.method === 'PUT' && /\/files\/text$/.test(url.pathname)
    let size: number
    try { size = options.formData ? Number((options.formData.get('chunk') as Blob | null)?.size || 0) + 1024 : options.body === undefined ? 0 : jsonSize(options.body, editor ? 16777216 : 65536) }
    catch (error) { return Promise.reject(error) }
    if (this.http.size >= 24 || [...this.http].filter((job) => !job.running).length >= 16 || [...this.http].reduce((sum, job) => sum + job.reserve, 0) + size > 33554432) return Promise.reject(failure('BRIDGE_BUSY', '本地请求队列或载荷预算已满'))
    return new Promise<TransportResponse>((resolve, reject) => {
      const abort = () => { if (!job.running) job.fail(aborted()) }
      const finish = () => { clearTimeout(job.timer); job.cleanup(); this.http.delete(job); this.pump() }
      const job: HttpJob = { size, reserve: size, large, priority: options.method === 'DELETE' || /\/cancel$/.test(url.pathname), running: false,
        timer: setTimeout(() => job.fail(failure('REQUEST_TIMEOUT', '本地请求排队超过10秒')), 10000),
        cleanup: () => options.signal?.removeEventListener('abort', abort),
        fail: (error) => { finish(); reject(error) },
        run: async () => {
          let payload: Record<string, unknown> | undefined
          try {
            let body = options.body === undefined ? undefined : JSON.parse(JSON.stringify(options.body)) as unknown
            let bodyKind = body === undefined ? 'none' : 'json'
            if (options.formData) {
              const chunk = options.formData.get('chunk')
              if (!(chunk instanceof Blob) || chunk.size > 1048576) throw failure('BRIDGE_BODY_TOO_LARGE', '上传分块超过1MiB限制')
              body = { offset: options.formData.get('offset'), sha256: options.formData.get('sha256'), bytes: await chunk.arrayBuffer() }
              bodyKind = 'upload-chunk'
            }
            if (options.signal?.aborted) throw aborted()
            payload = await this.command('http.request', { method: options.method, path: url.pathname, query, headers: options.headers, bodyKind, ...(body === undefined ? {} : { body }), responseKind: options.responseKind }, 'http.response', 90000, options.signal)
            if (!Number.isInteger(payload.status) || Number(payload.status) < 100 || Number(payload.status) > 599 || !['json', 'binary', 'empty'].includes(String(payload.bodyKind))) throw failure('INVALID_LOCAL_RESPONSE', '本地HTTP响应无效')
            const headers = new Headers()
            for (const [key, value] of Object.entries(bridgeRecord(payload.headers))) { if (typeof value !== 'string') throw failure('INVALID_LOCAL_RESPONSE', '本地HTTP响应头无效'); headers.set(key, value) }
            let responseBody = payload.body
            if (payload.bodyKind === 'binary') {
              if (!(responseBody instanceof ArrayBuffer) || responseBody.byteLength > 20971520) throw failure('INVALID_LOCAL_RESPONSE', '本地二进制响应无效')
              responseBody = new Blob([responseBody], { type: headers.get('content-type') || '' })
            }
            resolve({ status: Number(payload.status), headers, bodyKind: payload.bodyKind as TransportResponse['bodyKind'], body: responseBody })
          } catch (error) { reject(error) }
          finally {
            finish()
          }
        } }
      options.signal?.addEventListener('abort', abort, { once: true }); this.http.add(job); this.pump()
    })
  }
  private pump() {
    if (this.pumping || this.stopped || this.closing) return
    this.pumping = true
    try {
      for (const job of [...this.http].filter((job) => !job.running).sort((a, b) => Number(b.priority) - Number(a.priority))) {
        const active = [...this.http].filter((job) => job.running)
        if (active.length >= 8 || (!job.priority && active.filter((job) => !job.priority).length >= 6) || (job.large && active.some((job) => job.large))) continue
        const reserve = job.large ? 33554432 : 4194304 + (job.size > 65536 ? job.size : 0)
        if ([...this.http].reduce((sum, entry) => sum + entry.reserve, 0) - job.reserve + reserve > 33554432) continue
        job.reserve = reserve; job.running = true; clearTimeout(job.timer); void job.run()
      }
    } finally { this.pumping = false }
  }

  openControl(input: { desktopId: string; ticket: string }, handlers: ControlHandlers): ControlSocket {
    if (this.socket) throw failure('BRIDGE_BUSY', '已有本地控制连接')
    let buffered = 0
    const socket: LocalSocket = { state: 'connecting', seq: 0, handlers, early: [],
      get bufferedAmount() { return buffered },
      send: (text: string) => {
        if (socket.state !== 'open' || !socket.id) throw failure('LOCAL_CHANNEL_INTERRUPTED', '控制连接不可用，本次输入未发送')
        const size = new TextEncoder().encode(text).byteLength
        if (size > 262144 || buffered + size > 1048576) throw failure('BRIDGE_BACKPRESSURE', '终端输入超过桥接限制，本次输入未发送')
        buffered += size
        try { this.post('ws.send', { socketId: socket.id, frame: JSON.parse(text) as unknown }) }
        finally { queueMicrotask(() => { buffered -= size }) }
      },
      close: () => { if (socket.state === 'closed') return; socket.state = 'closed'; if (socket.id && !this.stopped) this.post('ws.close', { socketId: socket.id }); if (this.socket === socket) this.socket = null; handlers.onClose(1000, 'Client closed') }
    }
    this.socket = socket
    void this.command('ws.open', { desktopId: input.desktopId, ticket: input.ticket }, 'ws.opened', 10000).then((data) => {
      socket.id = bridgeId(data.socketId)
      if (this.socket !== socket || socket.state === 'closed') { if (!this.stopped) this.post('ws.close', { socketId: socket.id }); return }
      socket.state = 'open'
      for (const event of socket.early.splice(0)) this.socketEvent(event)
    }).catch((error: unknown) => { handlers.onError(error instanceof Error ? error : failure('LOCAL_CHANNEL_INTERRUPTED', '本地控制连接失败')); socket.close() })
    return socket
  }
  private socketEvent(data: Record<string, unknown>) {
    const socket = this.socket
    if (!socket) return
    if (!socket.id) { if (socket.early.length >= 32) throw failure('BRIDGE_BACKPRESSURE', '控制连接准备期间事件过多'); socket.early.push(data); return }
    if (data.socketId !== socket.id) return
    if (data.bridgeSeq !== socket.seq + 1) throw failure('BRIDGE_PROTOCOL_ERROR', '本地控制事件缺号，SSH会话已结束')
    const frame = bridgeRecord(data.frame)
    if (frame.v !== 1 || typeof frame.type !== 'string') throw failure('BRIDGE_PROTOCOL_ERROR', '本地控制帧无效')
    bridgeRecord(frame.payload)
    socket.seq++
    socket.handlers.onFrame(frame as unknown as Parameters<ControlHandlers['onFrame']>[0])
    if (!this.stopped) this.post('event.ack', { socketId: socket.id, throughBridgeSeq: socket.seq })
  }
  async startDownload(input: DownloadStart) { await this.command('download.start', { operationId: input.operationId, ticket: input.ticket, expiresAt: input.expiresAt }, 'download.started', 15000) }
  async cancelDownload(operationId: string) { await this.command('download.cancel', { operationId }, 'download.cancel.result', 15000) }
  onDownload(listener: (change: BrowserDownloadState) => void) { this.downloads.add(listener); return () => { this.downloads.delete(listener) } }
  onClosed(listener: (error: Error) => void) { this.closed.add(listener); return () => { this.closed.delete(listener) } }
  release(): Promise<void> {
    if (this.closing) return this.closing
    if (this.stopped) return Promise.resolve()
    const closing = this.context ? this.command('session.close', {}, 'session.close.result', 10000).then(() => {}) : Promise.resolve()
    this.closing = closing.finally(() => { this.fail(failure('LOCAL_SESSION_EXPIRED', '本地会话已关闭')) })
    return this.closing
  }
}
