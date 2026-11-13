import type { ControlHandlers, ControlSocket, DownloadStart } from './types'

export function openNativeControl(input: { ticket: string; wsPath?: string; origin?: string }, handlers: ControlHandlers): ControlSocket {
  if (input.wsPath && input.wsPath !== '/api/desktop/ws') throw new Error('无效的桌面控制路径')
  const origin = input.origin ? new URL(input.origin) : window.location
  const protocol = origin.protocol === 'https:' ? 'wss:' : 'ws:'
  const socket = new WebSocket(`${protocol}//${origin.host}/api/desktop/ws`)
  socket.addEventListener('open', () => socket.send(JSON.stringify({ v: 1, type: 'authenticate', ticket: input.ticket })))
  socket.addEventListener('message', event => {
    if (typeof event.data !== 'string') return
    try {
      const frame: unknown = JSON.parse(event.data)
      if (!frame || typeof frame !== 'object' || !('v' in frame) || frame.v !== 1 || !('type' in frame) || typeof frame.type !== 'string' || !('payload' in frame) || !frame.payload || typeof frame.payload !== 'object') return
      handlers.onFrame(frame as Parameters<ControlHandlers['onFrame']>[0])
    } catch { /* Ignore malformed frames; the authentication timeout still applies. */ }
  })
  socket.addEventListener('error', () => handlers.onError(new Error('桌面 WebSocket 连接失败')))
  socket.addEventListener('close', event => handlers.onClose(event.code, event.reason))
  return {
    get state() { return socket.readyState === 1 ? 'open' as const : socket.readyState >= 2 ? 'closed' as const : 'connecting' as const },
    get bufferedAmount() { return socket.bufferedAmount },
    send: frame => socket.send(frame), close: (code, reason) => socket.close(code, reason)
  }
}
export async function startNativeDownload(input: DownloadStart) {
  if (typeof document === 'undefined') return
  let iframe = document.getElementById('chery-desktop-dl-frame') as HTMLIFrameElement | null
  if (!iframe) {
    iframe = document.createElement('iframe')
    iframe.id = 'chery-desktop-dl-frame'; iframe.name = iframe.id; iframe.style.display = 'none'; iframe.title = '文件下载'
    document.body.appendChild(iframe)
  }
  const form = document.createElement('form')
  form.method = 'POST'; form.action = `/api/desktop/downloads/${encodeURIComponent(input.operationId)}/content`
  form.target = iframe.name; form.style.display = 'none'
  const ticket = document.createElement('input')
  ticket.type = 'hidden'; ticket.name = 'ticket'; ticket.value = input.ticket
  form.appendChild(ticket); document.body.appendChild(form)
  try { form.submit() } finally { setTimeout(() => { ticket.value = ''; form.remove() }, 1000) }
}
