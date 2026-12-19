import serve, { tServe } from '@/api'
import { cloudOrigin, cloudSocketHost } from '@/api/cloudOrigin'
import type { ControlHandlers, DesktopTransport, DownloadStart, TransportRequest, TransportResponse } from './types'

export class CloudDesktopTransport implements DesktopTransport {
  readonly kind = 'cloud' as const
  readonly ownsHeartbeat = false
  async prepare() { return {} }
  async release() {}
  async request(path: string, options: TransportRequest): Promise<TransportResponse> {
    options.signal?.throwIfAborted()
    const creator = options.publicRequest ? serve : tServe
    const request = creator<Record<string, unknown>>(`/desktop${path}`, options.method, options.formData || options.body as Record<string, unknown> | undefined, {
      cache: 'no-store', useLocalCache: false, useMergeIdenticalRequest: false,
      responseType: options.responseKind === 'binary' ? 'blob' : 'json', headers: options.headers, timeout: 90000
    })
    const abort = () => request.abort(options.signal?.reason)
    if (options.signal?.aborted) abort()
    else options.signal?.addEventListener('abort', abort, { once: true })
    let headers = new Headers()
    try {
      const body: unknown = await request.promise((ctx) => { if (ctx.response.result) headers = ctx.response.result.headers })
      return { status: 200, headers, bodyKind: options.responseKind === 'binary' ? 'binary' : 'json', body }
    } catch (error) {
      if (error instanceof Response) return { status: error.status, headers: error.headers, bodyKind: 'json', body: await error.json().catch(() => null) }
      throw error instanceof Error ? error : new Error('桌面请求失败')
    } finally { options.signal?.removeEventListener('abort', abort) }
  }
  openControl(input: { desktopId: string; ticket: string; wsPath?: string }, handlers: ControlHandlers) {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const socket = new WebSocket(`${protocol}//${cloudSocketHost(window.location.host)}${input.wsPath || '/api/desktop/ws'}`)
    socket.addEventListener('open', () => socket.send(JSON.stringify({ v: 1, type: 'authenticate', ticket: input.ticket })))
    socket.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') return
      try {
        const frame: unknown = JSON.parse(event.data)
        if (!frame || typeof frame !== 'object' || !('v' in frame) || frame.v !== 1 || !('type' in frame) || typeof frame.type !== 'string' || !('payload' in frame) || !frame.payload || typeof frame.payload !== 'object') return
        handlers.onFrame(frame as Parameters<ControlHandlers['onFrame']>[0])
      } catch { /* Ignore malformed cloud frames, preserving existing behavior. */ }
    })
    socket.addEventListener('error', () => handlers.onError(new Error('桌面 WebSocket 连接失败')))
    socket.addEventListener('close', (event) => handlers.onClose(event.code, event.reason))
    return {
      get state() { return socket.readyState === 1 ? 'open' as const : socket.readyState >= 2 ? 'closed' as const : 'connecting' as const },
      get bufferedAmount() { return socket.bufferedAmount },
      send: (frame: string) => socket.send(frame), close: (code?: number, reason?: string) => socket.close(code, reason)
    }
  }
  async startDownload(input: DownloadStart) {
    if (typeof document === 'undefined') return
    let iframe = document.getElementById('chery-desktop-dl-frame') as HTMLIFrameElement | null
    if (!iframe) {
      iframe = document.createElement('iframe')
      iframe.id = 'chery-desktop-dl-frame'; iframe.name = iframe.id; iframe.style.display = 'none'
      document.body.appendChild(iframe)
    }
    const form = document.createElement('form')
    form.method = 'POST'; form.action = `${cloudOrigin}/api/desktop/downloads/${encodeURIComponent(input.operationId)}/content`
    form.target = iframe.name; form.style.display = 'none'
    const ticket = document.createElement('input')
    ticket.type = 'hidden'; ticket.name = 'ticket'; ticket.value = input.ticket
    form.appendChild(ticket); document.body.appendChild(form)
    try { form.submit() } finally { setTimeout(() => { ticket.value = ''; form.remove() }, 1000) }
  }
}
