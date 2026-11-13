import { computed, onScopeDispose, ref } from 'vue'
import { defineStore } from 'pinia'
export { useModeStore, colorPalettes, isColorPalette, type ThemePreference, type ColorPalette } from './theme.ts'

export interface UserInfo {
  id: string
  name: string
  userName: string
  username?: string
  email?: string
  authProvider?: 'local' | 'pocket-id' | string
  isAdmin?: boolean
  state?: number
  createTime?: string
  updateTime?: string
}

export const useUserInfoStore = defineStore('userInfo', () => {
  const storageKey = 'backend-ui'
  function readUserInfo(): UserInfo | undefined {
    try {
      if (!localStorage.getItem('accessToken') || !localStorage.getItem('refreshToken')) {
        return undefined
      }
      const str = localStorage.getItem(storageKey)
      if (!str) return undefined
      const parsed = JSON.parse(str) as Partial<UserInfo> | null
      if (!parsed || typeof parsed !== 'object' || !parsed.id || !parsed.name) {
        return undefined
      }
      const resolvedUsername = String(parsed.username || parsed.userName || parsed.name)
      const isAdmin =
        typeof parsed.isAdmin === 'boolean'
          ? parsed.isAdmin
          : resolvedUsername.trim().toLowerCase() === 'chery'
      return {
        id: String(parsed.id),
        name: String(parsed.name),
        userName: String(parsed.userName || parsed.username || parsed.name),
        username: resolvedUsername,
        email: parsed.email ? String(parsed.email) : undefined,
        authProvider: parsed.authProvider ? String(parsed.authProvider) : 'local',
        isAdmin,
        state: typeof parsed.state === 'number' ? parsed.state : 1,
        createTime: parsed.createTime ? String(parsed.createTime) : undefined,
        updateTime: parsed.updateTime ? String(parsed.updateTime) : undefined
      }
    } catch {
      return undefined
    }
  }
  const userInfo = ref<UserInfo | undefined>(readUserInfo())
  const isLoggedIn = computed(() => Boolean(userInfo.value?.id && userInfo.value?.name))
  function updateUserInfo(info?: UserInfo) {
    const normalized = info && info.id && info.name ? info : undefined
    userInfo.value = normalized
    try {
      if (normalized) {
        localStorage.setItem(storageKey, JSON.stringify(normalized))
      } else {
        localStorage.removeItem(storageKey)
      }
    } catch {
      // Storage unavailable
    }
  }
  function clearUserInfo() {
    updateUserInfo(undefined)
  }
  function syncStorage(event: StorageEvent) {
    if (
      event.key === storageKey ||
      event.key === 'accessToken' ||
      event.key === 'refreshToken' ||
      event.key === null
    ) {
      userInfo.value = readUserInfo()
    }
  }
  window.addEventListener('storage', syncStorage)
  onScopeDispose(() => {
    window.removeEventListener('storage', syncStorage)
  })
  return { userInfo, isLoggedIn, updateUserInfo, clearUserInfo }
})
