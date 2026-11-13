/** Website entry adapter. The standalone build explicitly replaces this module. */
import { computed } from 'vue'
import { useUserInfoStore } from '@/stores/counter'
import { cloudDesktopTransport, createLocalDesktopTransport } from '@/features/desktop/transport/index'
import type { DesktopTransport } from '@/features/desktop/transport/types'
export { clearToken, hasTokenPair, onTokenCleared, onTokenSessionChanged, refreshSessionToken } from '@/api/middleware/token'
export { createLocalDesktopTransport }
export const entryKind: 'website' | 'local-web' = 'website'
export const defaultDesktopTransport = cloudDesktopTransport
export function getAccountDesktopTransport(): DesktopTransport { return cloudDesktopTransport }
export function useDesktopAccount() {
  const user = useUserInfoStore()
  return {
    profileScope: computed(() => user.isLoggedIn && user.userInfo?.id ? `account:${user.userInfo.id}` : 'guest'),
    canSaveAccountProfiles: computed(() => user.isLoggedIn)
  }
}
