/**
 * 基于 chery-fetch 洋葱模型的双 Token 无感自动刷新中间件
 */

import { core, Middleware, ServeCreator } from 'chery-fetch'
import { ElNotification } from 'element-plus'
import 'element-plus/es/components/notification/style/css'
import { router } from '@/router'
import { cloudOrigin } from '@/api/cloudOrigin'
import { encode } from '@/utils/common'
import { useUserInfoStore, type UserInfo } from '@/stores/counter'

window.isLoginNotificationShow = false

const ACCESS_TOKEN_KEY = 'accessToken'
const REFRESH_TOKEN_KEY = 'refreshToken'
const USER_INFO_KEY = 'backend-ui'

function safeGetStorage(key: string, fallback: string | null = null): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return fallback
  }
}

function safeSetStorage(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // ignore storage errors
  }
}

function safeRemoveStorage(key: string) {
  try {
    localStorage.removeItem(key)
  } catch {
    // ignore storage errors
  }
}

let aToken = safeGetStorage(ACCESS_TOKEN_KEY)
let rToken = safeGetStorage(REFRESH_TOKEN_KEY)
let authGeneration = 0
let inFlightRefreshPromise: Promise<TokenPairPayload | null> | null = null
const tokenClearedListeners = new Set<() => void>()
const tokenSessionChangedListeners = new Set<() => void>()

export function onTokenSessionChanged(listener: () => void): () => void {
  tokenSessionChangedListeners.add(listener)
  return () => { tokenSessionChangedListeners.delete(listener) }
}
function tokenSessionId(token: string | null, userId?: string): string | null {
  try {
    const payload: unknown = JSON.parse(atob((token || '').split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
    if (!payload || typeof payload !== 'object' || !('sid' in payload) || typeof payload.sid !== 'string') return null
    if (userId !== undefined && (!('id' in payload) || payload.id !== userId)) return null
    return payload.sid
  } catch { return null }
}
function notifySessionReplacement(previous: string | null, next: string | null) {
  const before = tokenSessionId(previous), after = tokenSessionId(next)
  if (!before || !after || before === after) return
  for (const listener of tokenSessionChangedListeners) { try { listener() } catch { /* isolate listeners */ } }
}

export function onTokenCleared(listener: () => void): () => void {
  tokenClearedListeners.add(listener)
  return () => {
    tokenClearedListeners.delete(listener)
  }
}

function notifyTokenCleared() {
  for (const listener of tokenClearedListeners) {
    try {
      listener()
    } catch {
      // ignore listener errors
    }
  }
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event) => {
    if (event.key === ACCESS_TOKEN_KEY || event.key === REFRESH_TOKEN_KEY) {
      const nextAccess = safeGetStorage(ACCESS_TOKEN_KEY)
      const nextRefresh = safeGetStorage(REFRESH_TOKEN_KEY)
      const previousAccess = aToken
      aToken = nextAccess
      rToken = nextRefresh
      notifySessionReplacement(previousAccess, nextAccess)
      if (!nextAccess || !nextRefresh) {
        authGeneration += 1
        useUserInfoStore().clearUserInfo()
        notifyTokenCleared()
      }
    }
  })
}

export interface TokenPairPayload {
  accessToken: string
  refreshToken: string
  siteSessionId?: string
  user?: UserInfo
}

export function resetToken({ accessToken, refreshToken, user }: TokenPairPayload) {
  const previousAccess = aToken
  aToken = accessToken
  rToken = refreshToken
  safeSetStorage(ACCESS_TOKEN_KEY, aToken)
  safeSetStorage(REFRESH_TOKEN_KEY, rToken)
  if (user && user.id && user.name) {
    useUserInfoStore().updateUserInfo(user)
  }
  notifySessionReplacement(previousAccess, accessToken)
}

export function clearToken() {
  authGeneration += 1
  aToken = null
  rToken = null
  safeRemoveStorage(ACCESS_TOKEN_KEY)
  safeRemoveStorage(REFRESH_TOKEN_KEY)
  safeRemoveStorage(USER_INFO_KEY)
  useUserInfoStore().clearUserInfo()
  notifyTokenCleared()
}

export function getAccessToken(): string {
  aToken = safeGetStorage(ACCESS_TOKEN_KEY, aToken)
  return aToken || ''
}

export function getAuthSessionId(userId: string): string | null {
  return tokenSessionId(getAccessToken(), userId)
}

export function getRefreshToken(): string {
  rToken = safeGetStorage(REFRESH_TOKEN_KEY, rToken)
  return rToken || ''
}

export function hasTokenPair(): boolean {
  return Boolean(getAccessToken() && getRefreshToken())
}

const addHeader: API.MiddlewareHandle<API.Context<unknown>> = async function (ctx, next) {
  ctx.request.options.headers = {
    ...ctx.request.options.headers,
    Authorization: getRefreshToken()
  }
  await next()
}

const middleware = new Middleware([addHeader, core])

// token 刷新服务（合并并发重复刷新请求）
const tokenServe = ServeCreator(`${cloudOrigin}/api`, 'POST', { middleware })

function showLoginNotification() {
  if (window.isLoginNotificationShow) return
  window.isLoginNotificationShow = true
  const noti = ElNotification({
    title: '请求失败',
    type: 'error',
    duration: 0,
    onClose() {
      window.isLoginNotificationShow = false
    },
    dangerouslyUseHTMLString: true,
    message: `<div class="login-notification-content">
        <div style="margin-bottom: 8px">当前未登录或登录状态已失效</div>
        <div>
          <button type="button" class="cancel el-button is-plain" onclick="window.isLoginNotificationShow = false">取消</button>
          <button type="button" class="to-login el-button el-button--primary is-plain" onclick="window.isLoginNotificationShow = false">登录</button>
        </div>
      </div>`
  })
  setTimeout(() => {
    document
      .querySelector('.login-notification-content button.cancel')
      ?.addEventListener('click', () => {
        window.isLoginNotificationShow = false
        noti.close()
      })
    document
      .querySelector('.login-notification-content button.to-login')
      ?.addEventListener('click', () => {
        window.isLoginNotificationShow = false
        noti.close()
        const from = encode(router.currentRoute.value.fullPath)
        router.push({ path: '/login', query: { from } })
      })
  }, 200)
}

interface RefreshTokenResponse {
  status: boolean
  msg: string
  data: TokenPairPayload | null
}

async function runLockedRefresh(initialRefresh: string, generationAtStart: number): Promise<TokenPairPayload | null> {
  const executeRefresh = async (): Promise<TokenPairPayload | null> => {
    const latestRefreshBefore = getRefreshToken()
    const latestAccessBefore = getAccessToken()
    if (!latestRefreshBefore || !latestAccessBefore || authGeneration !== generationAtStart) {
      return null
    }
    // 另一标签页已经完成轮换，直接复用最新存储值，避免用旧 jti 竞争导致会话被清
    if (latestRefreshBefore !== initialRefresh) {
      return {
        accessToken: latestAccessBefore,
        refreshToken: latestRefreshBefore
      }
    }

    const res = await tokenServe<RefreshTokenResponse>(
      '/refreshToken',
      {},
      { useMergeIdenticalRequest: true }
    ).promise()

    const latestRefreshAfter = getRefreshToken()
    if (
      authGeneration !== generationAtStart ||
      !hasTokenPair() ||
      (latestRefreshAfter !== initialRefresh && latestRefreshAfter !== res?.data?.refreshToken)
    ) {
      return null
    }

    if (res?.status && res.data?.accessToken && res.data?.refreshToken) {
      resetToken(res.data)
      return res.data
    }
    return null
  }

  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  if (locks && typeof locks.request === 'function') {
    return locks.request('chery-auth-token-refresh', executeRefresh)
  }
  return executeRefresh()
}

export async function refreshSessionToken(): Promise<TokenPairPayload | null> {
  const currentRefresh = getRefreshToken()
  if (!currentRefresh || !getAccessToken()) {
    return null
  }
  if (inFlightRefreshPromise) {
    return inFlightRefreshPromise
  }
  const generationAtStart = authGeneration
  inFlightRefreshPromise = (async () => {
    try {
      return await runLockedRefresh(currentRefresh, generationAtStart)
    } finally {
      inFlightRefreshPromise = null
    }
  })()
  return inFlightRefreshPromise
}

// 记录已重试过的请求上下文，避免刷新后依然 401 时无限递归
const retriedContexts = new WeakSet<object>()

const tokenRefreshMiddleware: API.MiddlewareHandle<API.Context<unknown>> = async function (
  ctx,
  next
) {
  const currentAccess = getAccessToken()
  const currentRefresh = getRefreshToken()

  if (!currentAccess || !currentRefresh) {
    clearToken()
    ctx.response.error = 'token is not exist'
    showLoginNotification()
    return
  }

  if (!ctx.request.options.headers) {
    ctx.request.options.headers = {}
  }
  ctx.request.options.headers['Authorization'] = currentAccess

  await next()

  const errStatus = (ctx.response.error as { status?: number } | undefined)?.status
  if (errStatus === 401) {
    if (retriedContexts.has(ctx)) {
      clearToken()
      ctx.response.error = 'token refresh failed'
      showLoginNotification()
      return
    }

    retriedContexts.add(ctx)
    try {
      delete ctx.response.error
      const refreshed = await refreshSessionToken()

      const latestRefresh = getRefreshToken()
      if (
        !hasTokenPair() ||
        (latestRefresh !== currentRefresh && latestRefresh !== refreshed?.refreshToken)
      ) {
        ctx.response.error = 'token refresh cancelled'
        return
      }

      if (refreshed?.accessToken && refreshed?.refreshToken) {
        // 刷新成功，通过 chery-fetch compose 的 resetIndex 重新执行当前中间件链
        await next(true)
      } else {
        clearToken()
        ctx.response.error = 'token refresh failed'
        showLoginNotification()
      }
    } catch (error) {
      if (getRefreshToken() !== currentRefresh) {
        ctx.response.error = 'token refresh cancelled'
        return
      }
      clearToken()
      ctx.response.error = 'token refresh failed'
      showLoginNotification()
      console.warn(error)
    }
  }
}

export default tokenRefreshMiddleware
