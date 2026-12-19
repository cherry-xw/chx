import type { ChatContextEstimate, ChatStep, ChatTurn, ChatTurnState } from '@/features/chat/conversation'
import { tServe } from './index'
import { cloudOrigin } from '@/api/cloudOrigin'
import type { ApiResponse } from './auth'
import { clearToken, getAccessToken, getAuthSessionId, refreshSessionToken } from './middleware/token'
import { useUserInfoStore } from '@/stores/counter'

export interface ChatCapabilityModel {
  id: string
  label: string
  defaultThinkingId: string | null
  thinking: { id: string; label: string }[]
  search: boolean
  searchThinkingIds?: string[]
  image?: boolean
}

export interface ChatImage {
  id: string
  name: string
}

export interface ChatImageLimits {
  maxCount: number
  maxBytes: number
  types: string[]
}

export interface ChatCapabilities {
  version: string
  defaultModelId: string | null
  models: ChatCapabilityModel[]
  maxLength: number
  images?: ChatImageLimits
}

export interface ChatSubmission {
  requestId: string
  modelId: string
  capabilityVersion: string
  thinkingId: string | null
  search: boolean
}

export interface ChatReceipt {
  conversationId: string
  turnId: string
  attemptId: string
  state: ChatTurnState
  version?: number
}

export type ChatRequestStatus = ChatReceipt | { state: 'rejected' | 'stopped'; code: string }
export interface ChatAttempt {
  attemptId: string
  version: number
  answer: string
  thinking?: string
  contextEstimate?: ChatContextEstimate | null
  steps: ChatStep[]
  state: ChatTurnState
  modelLabel: string
  errorCode: string | null
  omittedTurns: number
  requestId: string
}
export type SavedChatTurn = ChatTurn & ChatAttempt

export interface ChatConversationSummary {
  id: string
  title: string
  updatedAt: number
  active: 0 | 1
  cleared?: boolean
}

export type ChatConversation = ChatConversationSummary & { turns: SavedChatTurn[] }
export type ChatStreamEvent =
  | { type: 'snapshot'; snapshot: ChatAttempt }
  | { type: 'start'; version: number; omittedTurns: number }
  | { type: 'text'; version: number; text: string }
  | { type: 'thinking'; version: number; text: string }
  | { type: 'step'; version: number; step: ChatStep }
  | { type: 'terminal'; version: number; state: ChatTurnState; steps: ChatStep[]; errorCode: string | null; contextEstimate?: ChatContextEstimate | null }

export class ChatApiError extends Error {
  constructor(readonly status: number, readonly code: string | undefined, message: string) {
    super(message)
  }
}

async function responseError(response: Response) {
  let body: ApiResponse<{ code: string } | null> | undefined
  try { body = await response.json() } catch { /* A proxy error may not use JSON. */ }
  return new ChatApiError(response.status, body?.data?.code, body?.msg ?? `Chat 请求失败（${response.status}）`)
}

async function requestChat<T>(path: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', signal: AbortSignal, body?: object) {
  signal.throwIfAborted()
  const request = tServe<ApiResponse<T>>(`/chat${path}`, method, body, { cache: 'no-store', timeout: 15_000 })
  const abort = () => request.abort(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  try {
    const result = await request.sync
    signal.throwIfAborted()
    if (!result.status) throw new ChatApiError(0, undefined, result.msg)
    return result.data
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof Response) throw await responseError(error)
    throw error
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

export const chatApi = {
  capabilities: (signal: AbortSignal) => requestChat<ChatCapabilities>('/capabilities', 'GET', signal),
  list: (signal: AbortSignal, cursor?: string) => requestChat<{ items: ChatConversationSummary[]; nextCursor: string | null }>(
    `/conversations${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, 'GET', signal
  ),
  conversation: (id: string, signal: AbortSignal) => requestChat<ChatConversation>(`/conversations/${encodeURIComponent(id)}`, 'GET', signal),
  rename: (id: string, title: string, signal: AbortSignal) => requestChat<ChatConversationSummary>(`/conversations/${encodeURIComponent(id)}`, 'PATCH', signal, { title }),
  remove: (id: string, signal: AbortSignal) => requestChat<null>(`/conversations/${encodeURIComponent(id)}`, 'DELETE', signal),
  send: (input: ChatSubmission & { conversationId: string | null; parentId: string | null; text: string; imageIds?: string[] }, signal: AbortSignal) =>
    requestChat<ChatReceipt>('/turns', 'POST', signal, input),
  retry: (id: string, input: ChatSubmission & { conversationId: string }, signal: AbortSignal) =>
    requestChat<ChatReceipt>(`/turns/${encodeURIComponent(id)}/retry`, 'POST', signal, input),
  status: (id: string, signal: AbortSignal) => requestChat<ChatRequestStatus>(`/requests/${encodeURIComponent(id)}`, 'GET', signal),
  stop: (id: string, signal: AbortSignal) => requestChat<ChatRequestStatus>(`/requests/${encodeURIComponent(id)}/stop`, 'POST', signal),
  discardImage: (id: string, signal: AbortSignal) => requestChat<null>(`/images/${encodeURIComponent(id)}`, 'DELETE', signal),
  async uploadImage(file: File, signal: AbortSignal, onProgress: (percent: number) => void): Promise<ChatImage> {
    const response = await authenticatedChatFetch('/api/chat/images', {
      signal,
      headers: { 'Content-Type': 'application/octet-stream', 'X-Image-Name': encodeURIComponent(file.name || '图片') }
    }, (path, headers) => uploadWithProgress(path, file, headers, signal, onProgress))
    const result: ApiResponse<ChatImage> = await response.json()
    return result.data
  },
  async image(conversationId: string, id: string, signal: AbortSignal) {
    const response = await authenticatedChatFetch(`/api/chat/conversations/${encodeURIComponent(conversationId)}/images/${encodeURIComponent(id)}`, { signal })
    return response.blob()
  }
}

function uploadWithProgress(path: string, file: File, headers: Headers, signal: AbortSignal, onProgress: (percent: number) => void) {
  return new Promise<Response>((resolve, reject) => {
    signal.throwIfAborted()
    const request = new XMLHttpRequest()
    const abort = () => request.abort()
    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(Math.floor(event.loaded * 100 / event.total))
    }
    request.upload.onload = () => onProgress(100)
    request.onload = () => resolve(new Response(request.responseText || null, { status: request.status }))
    request.onerror = () => reject(new Error('图片上传连接失败'))
    request.onabort = () => reject(signal.reason)
    request.onloadend = () => signal.removeEventListener('abort', abort)
    request.open('POST', path)
    headers.forEach((value, name) => request.setRequestHeader(name, value))
    signal.addEventListener('abort', abort, { once: true })
    onProgress(0)
    request.send(file)
  })
}

async function authenticatedChatFetch(
  path: string,
  { signal, headers, ...options }: RequestInit & { signal: AbortSignal },
  transport?: (path: string, headers: Headers) => Promise<Response>
) {
  const user = useUserInfoStore()
  const owner = user.userInfo?.id
  const session = owner ? getAuthSessionId(owner) : null
  const stillCurrent = () => Boolean(owner && session && user.userInfo?.id === owner && getAuthSessionId(owner) === session)
  const connect = () => {
    signal.throwIfAborted()
    if (!stillCurrent()) throw new ChatApiError(401, undefined, '登录会话已切换')
    const requestHeaders = new Headers(headers)
    requestHeaders.set('Authorization', getAccessToken())
    const url = cloudOrigin + path
    return transport ? transport(url, requestHeaders) : fetch(url, { ...options, headers: requestHeaders, signal, cache: 'no-store' })
  }
  let response = await connect()
  if (response.status === 401) {
    await response.body?.cancel()
    if (!stillCurrent()) throw new ChatApiError(401, undefined, '登录会话已切换')
    const current = getAccessToken()
    const refreshed = await refreshSessionToken()
    signal.throwIfAborted()
    if (!refreshed && getAccessToken() === current) clearToken()
    if (!refreshed) throw new ChatApiError(401, undefined, '登录会话已失效')
    response = await connect()
  }
  if (!stillCurrent()) {
    await response.body?.cancel()
    throw new ChatApiError(401, undefined, '登录会话已切换')
  }
  if (!response.ok) throw await responseError(response)
  return response
}

export async function* subscribeChat(attemptId: string, conversationId: string, signal: AbortSignal): AsyncGenerator<ChatStreamEvent> {
  const path = `/api/chat/attempts/${encodeURIComponent(attemptId)}/stream?conversationId=${encodeURIComponent(conversationId)}`
  const response = await authenticatedChatFetch(path, { headers: { Accept: 'text/event-stream' }, signal })
  if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
    await response.body?.cancel()
    throw new Error('无效的 Chat 订阅响应')
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      buffer += decoder.decode(value, { stream: true })
      let boundary = buffer.indexOf('\n\n')
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        if (frame.startsWith('data: ')) yield JSON.parse(frame.slice(6)) as ChatStreamEvent
        boundary = buffer.indexOf('\n\n')
      }
      if (buffer.length > 2 * 1024 * 1024) throw new Error('Chat 订阅事件过大')
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}
