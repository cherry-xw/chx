import {
  createDesktopWsTicket,
  createUploadSession,
  uploadSingleChunk,
  completeUploadSession,
  cancelOperation,
  createDownloadTicket,
  reauthorizeDesktop,
  getDesktopTransport,
  captureDesktopRequestContext,
  isDesktopRequestContextCurrent,
  createIdempotencyKey,
  type DesktopRequestContext,
  type OperationDto
} from '@/api/desktop'
import CryptoJS from 'crypto-js'
import { refreshSessionToken } from '@/features/desktop/entry'
import type { ControlSocket, DesktopTransport } from '@/features/desktop/transport/types'
import type { BrowserDownloadState } from '@/api/desktopBridge'

export interface DesktopServerEventFrame {
  v: 1
  type: string
  seq?: number
  desktopId?: string
  connectionId?: string
  terminalId?: string
  operationId?: string
  requestId?: string
  payload: Record<string, unknown>
}

export type DesktopEventHandler = (frame: DesktopServerEventFrame) => void

function toHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let out = ''
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0')
  }
  return out
}

export async function sha256ArrayBuffer(buffer: ArrayBuffer): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', buffer)
    return toHex(digest)
  }
  // Fallback pure JS SHA-256 for non-secure test contexts if needed
  const rightRotate = (value: number, amount: number) =>
    (value >>> amount) | (value << (32 - amount))
  const mathPow = Math.pow
  const maxWord = mathPow(2, 32)
  const k: number[] = []
  const hash: number[] = []
  const isComposite: Record<number, number> = {}
  let primeCounter = 0

  for (let candidate = 2; primeCounter < 64; candidate += 1) {
    if (!isComposite[candidate]) {
      for (let i = 0; i < 313; i += candidate) {
        isComposite[i] = candidate
      }
      hash[primeCounter] = (mathPow(candidate, 0.5) * maxWord) | 0
      k[primeCounter] = (mathPow(candidate, 1 / 3) * maxWord) | 0
      primeCounter += 1
    }
  }

  const bytes = new Uint8Array(buffer)
  const bitLength = bytes.length * 8
  const paddedLength = (((bytes.length + 8) >> 6) + 1) << 6
  const padded = new Uint8Array(paddedLength)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(paddedLength - 8, Math.floor(bitLength / maxWord), false)
  view.setUint32(paddedLength - 4, bitLength >>> 0, false)

  const w = new Int32Array(64)
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getInt32(offset + i * 4, false)
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15]
      const s0 = rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3)
      const w2 = w[i - 2]
      const s1 = rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0
    }

    let a = hash[0]
    let b = hash[1]
    let c = hash[2]
    let d = hash[3]
    let e = hash[4]
    let f = hash[5]
    let g = hash[6]
    let h = hash[7]

    for (let i = 0; i < 64; i += 1) {
      const S1 = rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + k[i] + w[i]) | 0
      const S0 = rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) | 0

      h = g
      g = f
      f = e
      e = (d + temp1) | 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) | 0
    }

    hash[0] = (hash[0] + a) | 0
    hash[1] = (hash[1] + b) | 0
    hash[2] = (hash[2] + c) | 0
    hash[3] = (hash[3] + d) | 0
    hash[4] = (hash[4] + e) | 0
    hash[5] = (hash[5] + f) | 0
    hash[6] = (hash[6] + g) | 0
    hash[7] = (hash[7] + h) | 0
  }

  return hash.map((v) => (v >>> 0).toString(16).padStart(8, '0')).join('')
}

export class DesktopRuntime {
  private desktopId: string | null = null
  private ws: ControlSocket | null = null
  private transport: DesktopTransport | null = null
  private requestContext: DesktopRequestContext | null = null
  private unsubscribeDownload: (() => void) | null = null
  private unsubscribeTransport: (() => void) | null = null
  private wsReady = false
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private connecting: Promise<void> | null = null
  private rejectConnectionReady: ((error: Error) => void) | null = null
  private disposed = false
  private generation = 0
  private listeners = new Set<DesktopEventHandler>()
  private terminalInputSeq = new Map<string, number>()
  private activeUploadAbortControllers = new Map<string, AbortController>()
  private inputLimits = new Map<string, { queue: number; frame: number }>()

  setTerminalLimits(connectionId: string, queue: number, frame: number) {
    if (![queue, frame].every((value) => Number.isSafeInteger(value) && value > 0)) throw new Error('终端限额无效')
    this.inputLimits.set(connectionId, { queue, frame })
  }

  setDesktopId(desktopId: string | null) {
    if (this.desktopId !== desktopId) {
      this.closeWebSocket()
      this.generation++
      this.desktopId = desktopId
      for (const controller of this.activeUploadAbortControllers.values()) controller.abort()
      this.activeUploadAbortControllers.clear()
      this.terminalInputSeq.clear()
      this.inputLimits.clear()
      this.unsubscribeDownload?.()
      this.unsubscribeTransport?.()
      this.transport = desktopId ? getDesktopTransport() : null
      this.requestContext = desktopId ? captureDesktopRequestContext() : null
      const generation = this.generation
      this.unsubscribeDownload = this.transport?.onDownload?.((change: BrowserDownloadState) => {
        if (!this.disposed && this.generation === generation) this.emit({ v: 1, type: 'transport.download', payload: { ...change } })
      }) || null
      this.unsubscribeTransport = this.transport?.onClosed?.((error) => {
        if (!this.disposed && this.generation === generation) this.emit({ v: 1, type: 'transport.closed', payload: { code: 4003, message: error.message, local: true } })
      }) || null
      this.connecting = null
      this.disposed = false
    }
  }

  onEvent(handler: DesktopEventHandler): () => void {
    this.listeners.add(handler)
    return () => {
      this.listeners.delete(handler)
    }
  }

  private emit(frame: DesktopServerEventFrame) {
    for (const listener of this.listeners) {
      try {
        listener(frame)
      } catch {
        // ignore listener failure
      }
    }
  }

  async ensureWebSocketConnected(): Promise<void> {
    if (this.disposed || !this.desktopId) throw new Error('桌面尚未初始化')
    if (this.wsReady && this.ws?.state === 'open') return
    if (this.connecting) return this.connecting
    if (this.transport?.kind === 'cloud' && typeof WebSocket === 'undefined') throw new Error('浏览器不支持 WebSocket')
    const pending = this.connectWebSocket(this.desktopId)
    this.connecting = pending
    try {
      await pending
    } finally {
      if (this.connecting === pending) this.connecting = null
    }
  }

  private async connectWebSocket(currentDesktopId: string): Promise<void> {
    const generation = this.generation
    const transport = this.transport || getDesktopTransport()
    const context = this.requestContext || captureDesktopRequestContext()
    const ticketRes = await createDesktopWsTicket(currentDesktopId, context)
    if (this.disposed || this.desktopId !== currentDesktopId || this.generation !== generation || !isDesktopRequestContextCurrent(context)) throw new Error('桌面已关闭')
    let lastEventSeq: number | null = null
    this.wsReady = false
    let resolveReady: () => void = () => {}
    let rejectReady: (error: Error) => void = () => {}
    const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject })
    const socket = transport.openControl({ desktopId: currentDesktopId, ticket: ticketRes.ticket, wsPath: ticketRes.wsPath }, {
      onFrame: (parsed) => {
        if (this.ws !== socket || this.disposed || this.generation !== generation) return
        if (Number.isSafeInteger(parsed.seq) && parsed.seq! >= 0) {
          if (parsed.type !== 'ready' && lastEventSeq !== null) {
            if (parsed.seq! <= lastEventSeq) return
            if (parsed.seq! > lastEventSeq + 1) this.emit({ v: 1, type: 'transport.resync', payload: {} })
          }
          lastEventSeq = parsed.seq!
        }
          if (parsed.type === 'ready') {
            this.wsReady = true
            resolveReady()
            if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
            if (!transport.ownsHeartbeat) this.heartbeatTimer = setInterval(() => {
              if (this.ws === socket && socket.state === 'open') {
                socket.send(JSON.stringify({ v: 1, type: 'ping', payload: { sentAt: Date.now() } }))
              }
            }, 15000)
          }
          if (parsed.type === 'auth.expiring' && transport.kind === 'cloud' && context.mode === 'account' && isDesktopRequestContextCurrent(context)) {
            void refreshSessionToken().then((token) => {
              if (!token) throw new Error('站点会话续期失败')
              if (this.generation === generation && this.ws === socket && isDesktopRequestContextCurrent(context)) return reauthorizeDesktop(currentDesktopId, context)
            }).catch(() => {
              socket.close(4003, 'Session renewal failed')
            })
          }
          if (parsed.type === 'auth.expiring' && (transport.kind === 'local-web' || transport.kind === 'local-direct') && isDesktopRequestContextCurrent(context)) {
            void transport.renewSession?.().then(() => {
              if (this.generation === generation && this.ws === socket && isDesktopRequestContextCurrent(context)) return reauthorizeDesktop(currentDesktopId, context)
            }).catch(() => socket.close(4003, '本地页面会话续期失败'))
          }
          this.emit(parsed)
      },
      onError: rejectReady,
      onClose: (code, reason) => {
        rejectReady(new Error('桌面连接已关闭'))
        if (this.ws !== socket) return
        this.ws = null
        this.wsReady = false
        if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
        this.heartbeatTimer = null
        this.emit({ v: 1, type: 'transport.closed', payload: { code, message: reason, local: transport.kind !== 'cloud' } })
        // Replaced or auth expired should not loop blindly
        if (transport.kind !== 'cloud' || this.disposed || code === 4001 || code === 4002 || code === 4003 || code === 4008) {
          return
        }
        if (this.desktopId) {
          if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
          this.reconnectTimer = setTimeout(() => {
            this.ensureWebSocketConnected().catch(() => {})
          }, 2000)
        }
      }
    })
    this.ws = socket
    this.rejectConnectionReady = rejectReady
    const timeout = setTimeout(() => { rejectReady(new Error('桌面连接认证超时')); socket.close() }, 10000)
    try {
      await ready
    } catch (error) {
      if (this.ws === socket) this.closeWebSocket()
      throw error
    } finally {
      clearTimeout(timeout)
      if (this.rejectConnectionReady === rejectReady) this.rejectConnectionReady = null
    }
  }

  sendTerminalInput(connectionId: string, terminalId: string, data: string) {
    if (!this.ws || !this.wsReady || this.ws.state !== 'open') throw new Error('控制连接不可用，本次输入未发送')
    const limits = this.inputLimits.get(connectionId)
    if (!limits) throw new Error('终端限额尚未取得，本次输入未发送')
    if (this.ws.bufferedAmount > limits.queue || new TextEncoder().encode(data).length > limits.queue) throw new Error('输入超过客户端背压上限，本次输入未发送；请减小粘贴内容')
    const nextSeq = (this.terminalInputSeq.get(terminalId) || 0) + 1
    const frame = JSON.stringify({
        v: 1,
        type: 'terminal.input',
        connectionId,
        terminalId,
        payload: {
          inputSeq: nextSeq,
          data
        }
      })
    if (new TextEncoder().encode(frame).length > limits.frame) throw new Error('输入帧超过限额，本次输入未发送')
    this.ws.send(frame)
    this.terminalInputSeq.set(terminalId, nextSeq)
  }

  sendTerminalResize(connectionId: string, terminalId: string, cols: number, rows: number) {
    if (!this.ws || !this.wsReady || this.ws.state !== 'open') return
    this.ws.send(
      JSON.stringify({
        v: 1,
        type: 'terminal.resize',
        connectionId,
        terminalId,
        payload: { cols, rows }
      })
    )
  }

  sendTerminalAck(
    connectionId: string,
    terminalId: string,
    outputSeq: number,
    processedBytes: number
  ) {
    if (!this.ws || !this.wsReady || this.ws.state !== 'open') return
    this.ws.send(
      JSON.stringify({
        v: 1,
        type: 'terminal.ack',
        connectionId,
        terminalId,
        payload: { outputSeq, processedBytes }
      })
    )
  }

  resetTerminalSeq(terminalId: string) {
    this.terminalInputSeq.delete(terminalId)
  }

  async uploadFileInChunks(options: {
    desktopId: string
    connectionId: string
    directory: string
    file: File
    conflict?: 'reject' | 'replace'
    expectedVersion?: string
    context?: DesktopRequestContext
    onOperationUpdated?: (op: OperationDto) => void
    onProgress?: (confirmedBytes: number) => void
    shouldContinue?: () => boolean
  }): Promise<OperationDto> {
    const generation = this.generation
    const context = options.context || this.requestContext || captureDesktopRequestContext()
    const assertCurrent = () => {
      if (this.disposed || generation !== this.generation || !isDesktopRequestContextCurrent(context) || (options.shouldContinue && !options.shouldContinue())) throw new Error('原上传目标已失效')
    }
    assertCurrent()
    const initRes = await createUploadSession(options.desktopId, options.connectionId, {
      directory: options.directory,
      name: options.file.name,
      size: String(options.file.size),
      conflict: options.conflict || 'reject',
      expectedVersion: options.expectedVersion
    }, context)

    const operationId = initRes.operation.operationId
    try { assertCurrent() }
    catch (error) {
      void cancelOperation(options.desktopId, operationId, context).catch(() => {})
      throw error
    }
    const abortController = new AbortController()
    this.activeUploadAbortControllers.set(operationId, abortController)

    try {
      options.onOperationUpdated?.(initRes.operation)
      assertCurrent()
      const chunkSize = initRes.chunkBytes
      if (!Number.isSafeInteger(chunkSize) || chunkSize < 1 || chunkSize > (context.transport.kind === 'local-extension' ? 1024 * 1024 : 16 * 1024 * 1024)) throw new Error('服务端分块限额无效')
      let offset = 0
      const totalHasher = CryptoJS.algo.SHA256.create()

      while (offset < options.file.size) {
        assertCurrent()
        const end = Math.min(offset + chunkSize, options.file.size)
        const sliceBlob = options.file.slice(offset, end)
        const sliceBuffer = await sliceBlob.arrayBuffer()
        if (abortController.signal.aborted) throw new DOMException('上传已取消', 'AbortError')
        assertCurrent()
        const chunkSha = await sha256ArrayBuffer(sliceBuffer)
        if (abortController.signal.aborted) throw new DOMException('上传已取消', 'AbortError')
        assertCurrent()
        totalHasher.update(CryptoJS.lib.WordArray.create(sliceBuffer))

        const ack = await uploadSingleChunk(
          options.desktopId,
          operationId,
          {
            offset: String(offset),
            sha256: chunkSha,
            chunk: sliceBlob
          },
          abortController.signal,
          createIdempotencyKey(),
          context
        )
        if (abortController.signal.aborted) throw new DOMException('上传已取消', 'AbortError')
        assertCurrent()
        if (Number(ack.nextOffset) !== end) throw new Error('服务端上传位置与当前分块不一致，请在任务中心核对')
        offset = end
        options.onProgress?.(offset)
      }

      if (abortController.signal.aborted) throw new DOMException('上传已取消', 'AbortError')
      assertCurrent()
      const finalOp = await completeUploadSession(options.desktopId, operationId, {
        size: String(options.file.size),
        sha256: totalHasher.finalize().toString(CryptoJS.enc.Hex)
      }, createIdempotencyKey(), context)
      if (abortController.signal.aborted) throw new DOMException('上传已取消', 'AbortError')
      assertCurrent()
      options.onOperationUpdated?.(finalOp)
      return finalOp
    } catch (err) {
      // Cancellation is rejected by the server once commit has begun.
      // Never retry a commit whose response was lost.
      void cancelOperation(options.desktopId, operationId, context).catch(() => {})
      throw err
    } finally {
      if (this.activeUploadAbortControllers.get(operationId) === abortController) this.activeUploadAbortControllers.delete(operationId)
    }
  }

  abortLocalUpload(operationId: string) {
    const ctrl = this.activeUploadAbortControllers.get(operationId)
    if (ctrl) {
      ctrl.abort()
      this.activeUploadAbortControllers.delete(operationId)
    }
  }

  async triggerBrowserDownload(
    desktopId: string,
    connectionId: string,
    remotePath: string
  ): Promise<OperationDto> {
    const generation = this.generation
    const transport = this.transport || getDesktopTransport()
    const context = this.requestContext || captureDesktopRequestContext()
    const current = () => !this.disposed && this.generation === generation && isDesktopRequestContextCurrent(context)
    const destination = transport.prepareDownload ? await transport.prepareDownload(remotePath.split('/').pop() || 'download') : undefined
    if (!current()) throw new Error('保存位置选择期间桌面身份已变化，未创建下载任务')
    const dl = await createDownloadTicket(desktopId, connectionId, remotePath, context)
    if (!current()) {
      void cancelOperation(desktopId, dl.operation.operationId, context).catch(() => {})
      throw new Error('下载所属桌面已关闭，请在原任务核对结果')
    }
    try {
      await transport.startDownload({ desktopId, operationId: dl.operation.operationId, ticket: dl.ticket, expiresAt: dl.expiresAt, destination })
    } catch (error) {
      void cancelOperation(desktopId, dl.operation.operationId, context).catch(() => {})
      throw error
    }
    if (!current()) throw new Error('下载所属桌面已关闭，请在原任务核对结果')
    return dl.operation
  }

  closeWebSocket() {
    this.rejectConnectionReady?.(new Error('桌面连接已关闭'))
    this.rejectConnectionReady = null
    this.connecting = null
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = null
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.ws) {
      const socket = this.ws
      this.ws = null
      this.wsReady = false
      try {
        socket.close(1000, 'Client closed')
      } catch {
        // ignore
      }
      this.ws = null
      this.wsReady = false
    }
  }

  dispose() {
    this.disposed = true
    this.generation++
    this.connecting = null
    this.desktopId = null
    for (const ctrl of this.activeUploadAbortControllers.values()) {
      try {
        ctrl.abort()
      } catch {
        // ignore
      }
    }
    this.activeUploadAbortControllers.clear()
    this.terminalInputSeq.clear()
    this.inputLimits.clear()
    this.unsubscribeDownload?.()
    this.unsubscribeTransport?.()
    this.unsubscribeDownload = null
    this.unsubscribeTransport = null
    this.transport = null
    this.requestContext = null
    this.closeWebSocket()
  }
}

export const sharedDesktopRuntime = new DesktopRuntime()
