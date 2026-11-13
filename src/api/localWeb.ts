import { Middleware, ServeCreator, core } from 'chery-fetch'
import type { TransportRequest, TransportResponse } from '@/features/desktop/transport/types'

export interface LocalWebUser { id: string; username: string; isAdmin: boolean; enabled: boolean }
export interface LocalWebLogin { user: LocalWebUser; csrfToken: string; expiresAt: number }
export interface LocalWebInfo {
  product: string; state: string; mode: 'web' | 'combined'; instanceId: string; bootId: string
  desktopProtocolVersion: number; localWebProtocolVersion: number; bootstrapRequired: boolean; insecureHttp: boolean
}
export interface LocalWebPage { sessionId: string; token: string; ownerScope: string; expiresAt: number }
export interface LocalWebResponse<T> { status: boolean; msg: string; data: T }
export class LocalWebError extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; this.name = 'LocalWebError' }
}

// No website middleware, refresh token, request merging or persistent cache.
const serve = ServeCreator('/api', 'POST', { middleware: new Middleware([core]) })
export async function localWebHttp(path: string, options: TransportRequest & { keepalive?: boolean }): Promise<TransportResponse> {
  if (!/^\/(?:local-web\/v1|desktop)\//.test(path) || /[#\\]/.test(path)) throw new Error('无效的本地请求路径')
  try {
    for (const part of path.split('?')[0].split('/').slice(1)) {
      const decoded = decodeURIComponent(part)
      if (!decoded || decoded === '.' || decoded === '..' || /[\x00-\x1f\x7f/\\?#%]/.test(decoded)) throw new Error()
    }
  } catch { throw new Error('无效的本地请求路径') }
  options.signal?.throwIfAborted()
  const request = serve<Record<string, unknown>>(path, options.method, options.formData || options.body as Record<string, unknown> | undefined, {
    cache: 'no-store', useLocalCache: false, useMergeIdenticalRequest: false, credentials: 'same-origin', redirect: 'error',
    responseType: options.responseKind === 'binary' ? 'blob' : 'json', headers: options.headers, timeout: 90000, keepalive: options.keepalive
  })
  const abort = () => request.abort(options.signal?.reason)
  options.signal?.addEventListener('abort', abort, { once: true })
  let headers = new Headers()
  let status = 200
  try {
    const body: unknown = await request.promise(ctx => { if (ctx.response.result) { headers = ctx.response.result.headers; status = ctx.response.result.status } })
    return { status, headers, bodyKind: options.responseKind === 'binary' ? 'binary' : 'json', body }
  } catch (error) {
    if (error instanceof Response) return { status: error.status, headers: error.headers, bodyKind: 'json', body: await error.json().catch(() => null) }
    throw error
  } finally { options.signal?.removeEventListener('abort', abort) }
}
export async function requestLocalWeb<T>(path: string, options: { method?: TransportRequest['method']; body?: unknown; csrf?: string; signal?: AbortSignal; keepalive?: boolean } = {}): Promise<T> {
  const response = await localWebHttp(`/local-web/v1${path}`, { method: options.method || 'GET', body: options.body,
    headers: options.csrf ? { 'X-Chery-Web-CSRF': options.csrf } : {}, signal: options.signal, responseKind: 'json', keepalive: options.keepalive })
  const value = response.body as LocalWebResponse<T> | null
  if (response.status >= 400 || value?.status !== true) {
    const error = value?.data as { code?: string } | undefined
    throw new LocalWebError(response.status, error?.code || 'INVALID_RESPONSE', value?.msg || '本地服务响应无效')
  }
  return value.data
}
