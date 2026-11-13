import { readonly, shallowRef } from 'vue'
import { requestLocalWeb, LocalWebError, type LocalWebInfo, type LocalWebLogin, type LocalWebPage } from '@/api/localWeb'
import { desktopRandomId } from '@/features/desktop/randomId'
import { LocalWebDesktopTransport } from '@/features/desktop/transport/localWeb'

interface LoginLease {
  login: LocalWebLogin; info: LocalWebInfo; transport: LocalWebDesktopTransport
  page: LocalWebPage | null; creating: Promise<LocalWebPage> | null; renewing: Promise<void> | null
  requestId: string; listeners: Set<(error: Error) => void>; timer: ReturnType<typeof setTimeout> | null; ended: boolean
}
const stale = () => new LocalWebError(401, 'LOCAL_WEB_SESSION_EXPIRED', '原本地登录已结束，请重新登录；不会认领旧连接。')

export function createLocalWebSession() {
  const info = shallowRef<LocalWebInfo | null>(null)
  const login = shallowRef<LocalWebLogin | null>(null)
  const notice = shallowRef('')
  let current: LoginLease | null = null
  let generation = 0
  let checking: Promise<boolean> | null = null
  let channel: BroadcastChannel | null = null
  const changes = new Set<() => void>()
  // Never persist or reuse a document identity across reloads or duplicate tabs.
  let documentId = ''
  const clientInstanceId = () => documentId ||= desktopRandomId()
  function assertCurrent(lease: LoginLease) {
    if (current !== lease || lease.ended) throw stale()
    if (lease.login.expiresAt <= Date.now()) { expire(lease, '本地登录已到期；草稿可先复制，再重新登录。'); throw stale() }
  }
  function stop(lease: LoginLease, message: string) {
    if (lease.ended) return
    lease.ended = true
    if (lease.timer) clearTimeout(lease.timer)
    lease.timer = null
    for (const listener of lease.listeners) listener(new Error(message))
    lease.listeners.clear()
    lease.page = null
  }
  function expire(lease: LoginLease, message: string) {
    if (current !== lease) return
    stop(lease, message); current = null; generation++
    notice.value = message; login.value = null
    for (const listener of changes) listener()
  }
  async function closePage(lease: LoginLease, page: LocalWebPage) {
    await requestLocalWeb(`/sessions/${encodeURIComponent(page.sessionId)}`, { method: 'DELETE', body: {}, csrf: lease.login.csrfToken }).catch(() => {})
  }
  function schedule(lease: LoginLease) {
    if (lease.timer) clearTimeout(lease.timer)
    if (!lease.page || lease.ended) return
    lease.timer = setTimeout(() => { void renew(lease).catch(() => {}) }, Math.max(1000, lease.page.expiresAt - Date.now() - 60000))
  }
  async function renew(lease: LoginLease): Promise<void> {
    assertCurrent(lease)
    if (lease.renewing) return lease.renewing
    const work = (async () => {
      const page = await getPage(lease, false)
      if (page.expiresAt <= Date.now()) throw stale()
      const result = await requestLocalWeb<{ sessionId: string; expiresAt: number }>(`/sessions/${encodeURIComponent(page.sessionId)}/renew`, {
        method: 'POST', body: {}, csrf: lease.login.csrfToken
      })
      assertCurrent(lease)
      if (result.sessionId !== page.sessionId || !Number.isFinite(result.expiresAt) || result.expiresAt <= Date.now()) throw stale()
      page.expiresAt = result.expiresAt; schedule(lease)
    })().catch(error => {
      // Never recreate an expired page or silently retry an operation. A network
      // failure can be retried only while the original credential is still valid.
      if (error instanceof LocalWebError && [401, 403, 404, 410].includes(error.status) || (lease.page && lease.page.expiresAt <= Date.now())) expire(lease, '本地页面会话已结束；草稿可先复制，再重新登录。')
      else if (!lease.ended) { lease.timer = setTimeout(() => { void renew(lease).catch(() => {}) }, 10000) }
      throw error
    }).finally(() => { if (lease.renewing === work) lease.renewing = null })
    lease.renewing = work
    return work
  }
  async function getPage(lease: LoginLease, renewNearExpiry = true): Promise<LocalWebPage> {
    assertCurrent(lease)
    if (lease.page) {
      if (lease.page.expiresAt <= Date.now()) { expire(lease, '本地页面会话已到期；请重新登录。'); throw stale() }
      if (renewNearExpiry && lease.page.expiresAt - Date.now() < 60000) await renew(lease)
      assertCurrent(lease)
      return lease.page!
    }
    if (lease.creating) return lease.creating
    const work = requestLocalWeb<LocalWebPage>('/sessions', { method: 'POST', csrf: lease.login.csrfToken,
      body: { clientInstanceId: clientInstanceId(), requestId: lease.requestId } }).then(async page => {
      if (!/^[A-Za-z0-9_-]{43}$/.test(page.token) || !/^[A-Za-z0-9_-]{1,128}$/.test(page.sessionId) || page.ownerScope !== `local-web:${lease.login.user.id}` || !Number.isFinite(page.expiresAt) || page.expiresAt <= Date.now() || page.expiresAt > lease.login.expiresAt) throw new Error('本地页面会话响应无效')
      if (current !== lease || lease.ended) { await closePage(lease, page); throw stale() }
      lease.page = page; schedule(lease); return page
    }).catch(error => {
      if (error instanceof LocalWebError && [401, 403, 410].includes(error.status)) expire(lease, error.message)
      throw error
    }).finally(() => { if (lease.creating === work) lease.creating = null })
    lease.creating = work
    return work
  }
  function accept(data: LocalWebLogin, runtime: LocalWebInfo) {
    if (!data?.user?.id || !/^[A-Za-z0-9_-]{43}$/.test(data.csrfToken) || !Number.isFinite(data.expiresAt) || data.expiresAt <= Date.now()) throw new Error('本地登录响应无效')
    info.value = runtime
    const old = current
    if (old && !old.ended && old.login.csrfToken === data.csrfToken && old.login.user.id === data.user.id && old.info.instanceId === runtime.instanceId && old.info.bootId === runtime.bootId) {
      old.login = data; login.value = data; return
    }
    if (old) stop(old, '本地登录已变化，原连接已结束；草稿可先复制。')
    const lease = { login: data, info: runtime, page: null, creating: null, renewing: null, requestId: desktopRandomId(),
      listeners: new Set<(error: Error) => void>(), timer: null, ended: false } as LoginLease
    lease.transport = new LocalWebDesktopTransport({ assertCurrent: () => assertCurrent(lease), page: () => getPage(lease), renew: () => renew(lease),
      invalidate: message => expire(lease, message), subscribe: listener => { lease.listeners.add(listener); return () => lease.listeners.delete(listener) } })
    current = lease; login.value = data; notice.value = ''; generation++
    for (const listener of changes) listener()
  }
  async function loadInfo(signal?: AbortSignal) {
    const runtime = await requestLocalWeb<LocalWebInfo>('/info', { signal })
    if (runtime.state !== 'ready' || runtime.desktopProtocolVersion !== 1 || runtime.localWebProtocolVersion !== 1 || !runtime.instanceId || !runtime.bootId) throw new Error('本地程序版本不兼容或尚未就绪')
    return runtime
  }
  async function check(): Promise<boolean> {
    if (checking) return checking
    const epoch = generation
    const work = (async () => {
      const runtime = await loadInfo()
      if (epoch !== generation) return Boolean(current)
      if (current && (current.info.instanceId !== runtime.instanceId || current.info.bootId !== runtime.bootId)) {
        expire(current, '本地程序已重启或实例已变化；旧连接已关闭，草稿可先复制。')
        info.value = runtime
        return false
      }
      info.value = runtime
      try {
        const data = await requestLocalWeb<LocalWebLogin>('/session')
        if (epoch !== generation) return Boolean(current)
        accept(data, runtime); return true
      } catch (error) {
        if (!(error instanceof LocalWebError) || error.status !== 401) throw error
        if (epoch === generation && current) expire(current, '本地登录已过期或在其他页面退出；草稿可先复制。')
        return false
      }
    })().finally(() => { if (checking === work) checking = null })
    checking = work; return work
  }
  function broadcast() { channel?.postMessage({ type: 'identity-changed' }) }
  async function authenticate(username: string, password: string, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const epoch = ++generation
    const runtime = await loadInfo(signal)
    signal?.throwIfAborted()
    if (epoch !== generation) throw stale()
    const data = await requestLocalWeb<LocalWebLogin>('/login', { method: 'POST', body: { username, password }, signal })
    if (signal?.aborted) { broadcast(); signal.throwIfAborted() }
    if (epoch !== generation) { broadcast(); throw stale() }
    accept(data, runtime); broadcast()
  }
  async function logout() {
    const lease = current
    if (!lease) return
    assertCurrent(lease)
    await requestLocalWeb('/logout', { method: 'POST', body: {}, csrf: lease.login.csrfToken })
    expire(lease, '已退出本地账号。'); broadcast()
  }
  function captureAccountRequest() {
    const lease = current
    if (!lease) throw stale()
    assertCurrent(lease)
    return async <T>(path: string, method: 'GET' | 'POST' | 'PATCH', body?: unknown) => {
      assertCurrent(lease)
      try {
        const result = await requestLocalWeb<T>(path, { method, body, csrf: lease.login.csrfToken })
        assertCurrent(lease); return result
      } catch (error) { if (error instanceof LocalWebError && error.status === 401) expire(lease, error.message); throw error }
    }
  }
  async function accountRequest<T>(path: string, method: 'GET' | 'POST' | 'PATCH', body?: unknown) {
    return captureAccountRequest()<T>(path, method, body)
  }
  let started = false
  function start() {
    if (started) return () => {}
    started = true
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel('chery-local-web-identity:v1')
      channel.onmessage = event => { if (event.data?.type === 'identity-changed') void check().catch(() => {}) }
    }
    const focus = () => { void check().catch(() => {}) }
    window.addEventListener('focus', focus)
    window.addEventListener('pageshow', focus)
    return () => { started = false; window.removeEventListener('focus', focus); window.removeEventListener('pageshow', focus); channel?.close(); channel = null }
  }
  async function closeDocument() {
    const lease = current; const page = lease?.page
    if (!lease) return
    const closing = page ? requestLocalWeb(`/sessions/${encodeURIComponent(page.sessionId)}`, { method: 'DELETE', body: {}, csrf: lease.login.csrfToken, keepalive: true }).catch(() => {}) : Promise.resolve()
    expire(lease, '页面已挂起，旧连接已结束；返回后请重新准备连接。')
    await closing
  }
  return {
    info: readonly(info), login: readonly(login), notice: readonly(notice), clientInstanceId, check, authenticate, logout, accountRequest, captureAccountRequest, broadcast, start, closeDocument,
    transport: () => { if (!current) throw stale(); assertCurrent(current); return current.transport },
    onChanged: (listener: () => void) => { changes.add(listener); return () => changes.delete(listener) },
    invalidate: (message: string) => { if (current) expire(current, message) }
  }
}
export const localWebSession = createLocalWebSession()
