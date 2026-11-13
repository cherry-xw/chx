import { Middleware, ServeCreator } from 'chery-fetch'
import { DesktopBridgeError } from '@/api/desktopBridge'
import type { TransportRequest, TransportResponse } from '@/features/desktop/transport/types'

export interface LocalDirectAddress { origin: string; lan: boolean }
export interface LocalDirectInfo { directProtocolVersion: 1; desktopProtocolVersion: 1; instanceId: string; bootId: string; mappingId: string; generation: number }
export interface LocalDirectMapping { id: string; generation: number; keyVersion: number; name: string; target: { protocol: 'ssh'; host: string; port: number }; browserProtocol: 'http-ws' }
export interface LocalDirectSession { sessionId: string; token: string; ownerScope: string; expiresAt: number; absoluteExpiresAt: number; instanceId: string; bootId: string; mapping: LocalDirectMapping }
export type LocalDirectSummary = Omit<LocalDirectSession, 'token'>
export const directFailure = (code: string, message: string) => new DesktopBridgeError(code, message)

/** Validate the original spelling BEFORE URL's permissive IPv4 normalization. */
export function parseLocalDirectAddress(value: string): LocalDirectAddress {
  const match = /^http:\/\/(localhost|(?:\d{1,3}\.){3}\d{1,3}):([1-9]\d{3,4})\/?$/.exec(value.trim())
  if (!match) throw directFailure('LOCAL_DIRECT_INVALID_ADDRESS', '本地服务地址须为 http://localhost:端口 或回环/局域网 IPv4:端口，不含路径；暂不支持 HTTPS')
  const host = match[1]!, port = Number(match[2])
  if (port < 1024 || port > 65535) throw directFailure('LOCAL_DIRECT_INVALID_ADDRESS', '本地服务端口须为 1024–65535')
  let lan = false
  if (host !== 'localhost') {
    const parts = host.split('.'), ip = parts.map(Number)
    if (parts.some((part, i) => String(ip[i]) !== part || ip[i]! > 255)) throw directFailure('LOCAL_DIRECT_INVALID_ADDRESS', '请使用标准十进制 IPv4 地址')
    const loopback = ip[0] === 127
    lan = ip[0] === 10 || (ip[0] === 172 && ip[1]! >= 16 && ip[1]! <= 31) || (ip[0] === 192 && ip[1] === 168)
    if (!loopback && !lan) throw directFailure('LOCAL_DIRECT_INVALID_ADDRESS', '仅允许回环或 RFC1918 局域网服务地址')
  }
  return { origin: `http://${host}:${port}`, lan }
}

export function validateDirectPath(path: string) {
  if (!/^\/api\/(?:local-direct\/v1\/(?:info|sessions(?:\/[^/?]+(?:\/renew)?)?)|desktop\/(?:desktops|host-trust|connection-attempts|connections|operations|uploads|downloads)(?:\/[^?]*)?)(?:\?[^#]*)?$/.test(path) || /[\\#\x00-\x20\x7f]/.test(path)) throw directFailure('LOCAL_DIRECT_INVALID_PATH', '不允许的本地业务路径')
  try {
    for (const part of path.split('?')[0]!.split('/').slice(1)) {
      const decoded = decodeURIComponent(part)
      if (!decoded || decoded === '.' || decoded === '..' || /[\x00-\x1f\x7f/\\?#%]/.test(decoded)) throw new Error()
    }
  } catch { throw directFailure('LOCAL_DIRECT_INVALID_PATH', '不允许的本地业务路径') }
}

// A separate serve creator: no website token middleware, cookies, cache or retry.
// Custom raw middleware keeps large downloads as streams instead of core's blob parser.
const serve = ServeCreator<Response>('', 'GET', { middleware: new Middleware<API.Context<Response>>([async ctx => {
  const options = ctx.request.options
  const url = new URL(options.url)
  const local = parseLocalDirectAddress(url.origin)
  validateDirectPath(url.pathname + url.search)
  const init: RequestInit & { targetAddressSpace: 'local' | 'loopback' } = {
    method: options.method, headers: options.headers, body: options.body,
    signal: options.signal ? AbortSignal.any([options.signal, ctx.request.controller.signal]) : ctx.request.controller.signal, credentials: 'omit', mode: 'cors', cache: 'no-store', redirect: 'error',
    keepalive: options.keepalive, targetAddressSpace: local.lan ? 'local' : 'loopback'
  }
  ctx.response.result = ctx.response.data = await fetch(url.href, init)
}]) })

export async function localDirectRaw(origin: string, path: string, options: { method: TransportRequest['method']; headers?: Record<string, string>; body?: BodyInit; signal?: AbortSignal; keepalive?: boolean }): Promise<Response> {
  if (parseLocalDirectAddress(origin).origin !== origin) throw directFailure('LOCAL_DIRECT_INVALID_ADDRESS', '服务地址必须已经规范化')
  validateDirectPath(path)
  options.signal?.throwIfAborted()
  const request = serve<Record<string, never>, Response>(origin + path, options.method, undefined, { ...options, useLocalCache: false, useMergeIdenticalRequest: false })
  const abort = () => request.abort()
  options.signal?.addEventListener('abort', abort, { once: true })
  try { return (await request.promise()) as Response }
  catch (error) {
    if (options.signal?.aborted) throw directFailure('REQUEST_ABORTED', '请求已取消；已发生的操作请另行核对')
    if (error instanceof DesktopBridgeError) throw error
    throw directFailure('LOCAL_DIRECT_UNREACHABLE', '无法访问本地服务；请核对映射已启用、端口、浏览器本地网络权限及网站来源许可')
  } finally { options.signal?.removeEventListener('abort', abort) }
}

export async function readDirectBody(response: Response, limit: number): Promise<Uint8Array> {
  const reader = response.body?.getReader()
  if (!reader) return new Uint8Array()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) throw directFailure('LOCAL_DIRECT_RESPONSE_TOO_LARGE', '本地响应超过允许大小')
      chunks.push(value)
    }
  } catch (error) { await reader.cancel().catch(() => {}); throw error }
  finally { reader.releaseLock() }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return bytes
}

export async function localDirectHttp(origin: string, path: string, options: TransportRequest): Promise<TransportResponse> {
  const headers = { ...options.headers }
  const body = options.formData || (options.body === undefined ? undefined : JSON.stringify(options.body))
  if (!options.formData && options.body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await localDirectRaw(origin, path, { ...options, headers, body })
  const json = options.responseKind === 'json' || !response.ok || /json/i.test(response.headers.get('content-type') || '')
  const bytes = await readDirectBody(response, json ? 8 * 1024 * 1024 : 20 * 1024 * 1024)
  let parsed: unknown
  if (json) {
    try { parsed = bytes.length ? JSON.parse(new TextDecoder().decode(bytes)) : null }
    catch { throw directFailure('LOCAL_DIRECT_INVALID_RESPONSE', '本地服务未返回有效的 JSON 接口响应，请检查端口和版本') }
  } else parsed = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: response.headers.get('content-type') || 'application/octet-stream' })
  return { status: response.status, headers: response.headers, bodyKind: json ? 'json' : 'binary', body: parsed }
}

export async function requestLocalDirect<T>(origin: string, path: string, options: { method?: TransportRequest['method']; body?: unknown; token?: string; signal?: AbortSignal } = {}): Promise<T> {
  const result = await localDirectHttp(origin, `/api/local-direct/v1${path}`, {
    method: options.method || 'GET', body: options.body, signal: options.signal,
    headers: options.token ? { Authorization: `LocalDirect ${options.token}` } : {}, responseKind: 'json'
  })
  const value = result.body as { status?: boolean; data?: T & { code?: string }; msg?: string } | null
  if (result.status >= 400 || value?.status !== true) throw directFailure(value?.data?.code || `HTTP_${result.status}`, result.status === 401 ? '映射访问凭据无效或已失效，请重新填写访问密钥' : result.status === 429 ? '本地服务请求过于频繁，请稍后重试' : '本地接口未就绪或请求被拒绝，请核对映射与程序版本')
  return value.data as T
}

export function directRecord(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value) }
export function directId(value: unknown): value is string { return typeof value === 'string' && /^[A-Za-z0-9:_-]{1,128}$/.test(value) }
export function validateDirectInfo(value: unknown): asserts value is LocalDirectInfo {
  if (!directRecord(value) || value.directProtocolVersion !== 1 || value.desktopProtocolVersion !== 1 || !directId(value.instanceId) || !directId(value.bootId) || !directId(value.mappingId) || !Number.isSafeInteger(value.generation) || Number(value.generation) < 1) throw directFailure('LOCAL_DIRECT_INCOMPATIBLE', '本地映射协议不兼容，请更新本地程序')
}
export function validateDirectSession(value: unknown, info: LocalDirectInfo): asserts value is LocalDirectSession {
  if (!directRecord(value)) throw directFailure('LOCAL_DIRECT_INVALID_RESPONSE', '无效的映射准入响应')
  const m = value.mapping, now = Date.now()
  if (!directId(value.sessionId) || typeof value.token !== 'string' || !/^[A-Za-z0-9_-]{32,512}$/.test(value.token) || value.ownerScope !== `local-direct:${info.mappingId}` || value.instanceId !== info.instanceId || value.bootId !== info.bootId || !Number.isSafeInteger(value.expiresAt) || Number(value.expiresAt) <= now || !Number.isSafeInteger(value.absoluteExpiresAt) || Number(value.absoluteExpiresAt) < Number(value.expiresAt) || Number(value.absoluteExpiresAt) > now + 12 * 60 * 60 * 1000 || !directRecord(m) || m.id !== info.mappingId || m.generation !== info.generation || !Number.isSafeInteger(m.keyVersion) || Number(m.keyVersion) < 1 || typeof m.name !== 'string' || m.name.length > 80 || m.browserProtocol !== 'http-ws' || !directRecord(m.target) || m.target.protocol !== 'ssh' || typeof m.target.host !== 'string' || !m.target.host || m.target.host.length > 253 || /[\s/@?#\\\x00-\x1f]/.test(m.target.host) || !Number.isInteger(m.target.port) || Number(m.target.port) < 1 || Number(m.target.port) > 65535) throw directFailure('LOCAL_DIRECT_INVALID_RESPONSE', '本地准入绑定或固定 SSH 目标无效，请重新连接并核对程序版本')
}
