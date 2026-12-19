import { tServe } from './index'
import { cloudOrigin } from './cloudOrigin'
import { requestCurrentUser, type ApiResponse } from './auth'
import { getAccessToken } from './middleware/token'

export interface TransferMessage {
  id: number
  created: number
  name: string
  text: string | null
  filename: string | null
}
export interface Peer { id: string; name: string }
export interface Signal {
  type: 'signal'
  from: string
  call: string
  kind: 'offer' | 'answer' | 'close'
  sdp?: string
}
type TransferEvent = Signal
  | { type: 'ready'; id: string; items: TransferMessage[] }
  | { type: 'peers'; items: Peer[] }
  | { type: 'message'; item: TransferMessage }
  | { type: 'remove'; id: number | null }
  | { type: 'tick'; cutoff: number }

async function request<T>(path: string, method: 'POST' | 'DELETE' | 'GET', body?: object) {
  const result = await tServe<ApiResponse<T>>('/transfer' + path, method, body, { cache: 'no-store', timeout: 15000 }).sync
  if (!result.status) throw new Error(result.msg)
  return result.data
}

export const transferApi = {
  older: (before: number) => request<TransferMessage[]>(`/messages?before=${before}`, 'GET'),
  remove: (id?: number) => request(id ? `/messages/${id}` : '/messages', 'DELETE'),
  save: (from: string, key: string, content: { text: string } | { filename: string }) =>
    request<{ id: number }>('/messages', 'POST', { from, key, ...content }),
  signal: (from: string, to: string, call: string, type: Signal['kind'], sdp?: string) =>
    request('/signal', 'POST', { from, to, call, type, sdp })
}

export async function subscribeTransfer(name: string, signal: AbortSignal, receive: (event: TransferEvent) => void) {
  const connect = () => fetch(`${cloudOrigin}/api/transfer/events?name=${encodeURIComponent(name)}`, {
    headers: { Authorization: getAccessToken(), Accept: 'text/event-stream' }, signal, cache: 'no-store'
  })
  let response = await connect()
  if (response.status === 401) {
    await response.body?.cancel()
    await requestCurrentUser().sync
    signal.throwIfAborted()
    response = await connect()
  }
  if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
    throw new Error('同步连接失败')
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read()
      if (done) throw new Error('同步连接中断')
      buffer += value
      const frames = buffer.split('\n\n')
      buffer = frames.pop() ?? ''
      for (const frame of frames) {
        signal.throwIfAborted()
        if (frame.startsWith('data: ')) receive(JSON.parse(frame.slice(6)))
      }
    }
  } finally {
    await reader.cancel()
  }
}
