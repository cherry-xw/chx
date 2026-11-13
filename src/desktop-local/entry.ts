import { computed } from 'vue'
import { localWebSession } from '@/desktop-local/session'
import type { DesktopTransport } from '@/features/desktop/transport/types'
export const entryKind: 'website' | 'local-web' = 'local-web'
// An unauthenticated default cannot issue a request or fall back to the website.
export const defaultDesktopTransport: DesktopTransport = {
  kind: 'local-web', ownsHeartbeat: false,
  prepare: async () => { throw new Error('请先登录本地账号') }, request: async () => { throw new Error('请先登录本地账号') },
  openControl: () => { throw new Error('请先登录本地账号') }, startDownload: async () => { throw new Error('请先登录本地账号') }, release: async () => {}
}
export function getAccountDesktopTransport(): DesktopTransport { return localWebSession.transport() }
export function createLocalDesktopTransport(): DesktopTransport { return localWebSession.transport() }
export function hasTokenPair() { return Boolean(localWebSession.login.value) }
export function clearToken() { localWebSession.invalidate('本地登录已失效；草稿可先复制，再重新登录。') }
export const onTokenCleared = localWebSession.onChanged
export function onTokenSessionChanged(_listener: () => void) { return () => {} }
export async function refreshSessionToken(): Promise<string | null> { throw new Error('独立版不使用网站会话') }
export function useDesktopAccount() {
  return {
    profileScope: computed(() => localWebSession.info.value && localWebSession.login.value ?
      `local-web:${localWebSession.info.value.instanceId}:${localWebSession.login.value.user.id}` : 'local-web:signed-out'),
    canSaveAccountProfiles: computed(() => Boolean(localWebSession.login.value))
  }
}
