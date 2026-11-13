import type { NavigationGuard } from 'vue-router'
import { ElMessage } from 'element-plus'
import 'element-plus/es/components/message/style/css'
import { useUserInfoStore } from '@/stores/counter'

export const servicesSessionGuard: NavigationGuard = async (to, from) => {
  if (to.name !== 'services') return

  const userStore = useUserInfoStore()
  const { clearToken, hasTokenPair } = await import('@/api/middleware/token')
  if (!hasTokenPair()) {
    clearToken()
    return
  }

  try {
    const { requestCurrentUser } = await import('@/api/auth')
    const res = await requestCurrentUser().sync
    // A logout in another tab or during the request must not restore the session.
    if (!hasTokenPair()) {
      clearToken()
      return
    }
    if (res.status && res.data?.id && res.data.name) {
      userStore.updateUserInfo(res.data)
      return
    }
    clearToken()
    return
  } catch {
    if (!hasTokenPair()) {
      clearToken()
      return
    }
    ElMessage.error('暂时无法验证登录状态，请稍后重试')
    return from.matched.length ? false : { name: 'entrance' }
  }
}
