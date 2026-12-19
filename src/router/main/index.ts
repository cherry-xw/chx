import type { RouteRecordRaw } from 'vue-router'

const mainRouterConfig: Readonly<RouteRecordRaw> = {
  path: '/main',
  name: 'main',
  component: () => import('@/components/layer/keepAliveRouteView.vue'),
  redirect: '/main/entrance',
  children: [
    {
      path: '/desktop',
      name: 'desktop-root',
      meta: { tabName: 'desktop' },
      component: () => import('@/pages/desktop/layout.vue'),
      children: [
        { path: '', name: 'desktop', component: () => import('@/pages/desktop/connections.vue') },
        { path: 'session', name: 'desktop-session', meta: { desktopMode: true }, component: () => import('@/pages/desktop/index.vue') }
      ]
    },
    {
      path: 'services',
      name: 'services',
      component: () => import('@/pages/main/services/index.vue')
    },
    {
      path: 'services/chat',
      name: 'chat',
      component: () => import('@/pages/main/services/ChatPage.vue')
    },
    {
      path: 'transfer',
      name: 'transfer',
      component: () => import('@/pages/main/transfer/index.vue')
    },
    {
      path: 'entrance',
      name: 'entrance',
      component: () => import('@/pages/main/entrance/index.vue')
    },
    {
      path: 'blog',
      name: 'blog',
      component: () => import('@/pages/main/blog/index.vue')
    },
    {
      path: 'mqtt',
      name: 'mqtt',
      component: () => import('@/pages/main/mqtt/index.vue')
    },
    {
      path: 'workflow',
      name: 'workflow',
      component: () => import('@/pages/main/workflow/index.vue')
    },
    {
      path: 'admin',
      name: 'admin',
      component: () => import('@/pages/main/admin/index.vue')
    }
  ]
}

export default mainRouterConfig
