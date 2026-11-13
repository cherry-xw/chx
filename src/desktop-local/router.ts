import { createRouter, createWebHashHistory, type RouterHistory } from 'vue-router'
import NProgress from 'nprogress'
import 'nprogress/nprogress.css'
import { localWebSession } from '@/desktop-local/session'
import { useDesktopStore } from '@/stores/desktop'

export function createLocalDesktopRouter(history: RouterHistory = createWebHashHistory()) {
  const router = createRouter({ history, routes: [
    { path: '/', name: 'desktop', component: () => import('@/desktop-local/pages/HomePage.vue'), meta: { title: '连接配置', desktopDomain: true } },
    { path: '/desktop', name: 'desktop-session', component: () => import('@/pages/desktop/index.vue'), meta: { title: 'SSH 桌面', desktopDomain: true } },
    { path: '/login', name: 'local-login', component: () => import('@/desktop-local/pages/LoginPage.vue'), props: { purpose: 'login' }, meta: { title: '本地账号登录' } },
    { path: '/initialize', name: 'local-initialize', component: () => import('@/desktop-local/pages/LoginPage.vue'), props: { purpose: 'initialize' }, meta: { title: '初始化本地管理员' } },
    { path: '/recover', name: 'local-recover', component: () => import('@/desktop-local/pages/LoginPage.vue'), props: { purpose: 'recover' }, meta: { title: '恢复本地账号' } },
    { path: '/:pathMatch(.*)*', name: 'local-not-found', redirect: { name: 'desktop' } }
  ] })
  router.beforeEach(async (to, from) => {
    NProgress.start()
    const store = useDesktopStore()
    // Leaving the domain is explicit and guarded. Passive revocation updates
    // access immediately, but never redirects away from an in-memory draft.
    if (from.meta.desktopDomain && !to.meta.desktopDomain) {
      if (!await store.confirmBeforeDesktopLeave('route-leave')) return false
    }
    const authenticated = await localWebSession.check()
    if (to.meta.desktopDomain && !authenticated) return { name: 'local-login' }
    if (to.name === 'desktop-session' && !store.canEnterDesktopSession) return { name: 'desktop' }
    return true
  })
  router.afterEach((to, from, failure) => {
    NProgress.done()
    if (failure) return
    document.title = `${String(to.meta.title || 'Desktop')} · Chery 本地`
    if (from.meta.desktopDomain && !to.meta.desktopDomain) void useDesktopStore().shutdownDesktopInstance()
  })
  router.onError(() => NProgress.done())
  return router
}
