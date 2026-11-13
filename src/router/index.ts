import { createRouter, createWebHashHistory, type Router } from 'vue-router'
import Layer from '@/components/layer/container.vue'
import Nav from '@/components/layer/nav.vue'
import TabManage from '@/components/layer/TabManage.vue'
import { useNavStore } from '@/stores/nav'
import { npClose, npStart } from '@/components/layer/progress'
import main from './main'
import practice from './practice'
import { ElMessage } from 'element-plus'
import 'element-plus/es/components/message/style/css'
import { servicesSessionGuard } from './services-session'

export let router: Router
function createRouterIns() {
  const { name2Nav } = useNavStore()
  router = createRouter({
    history: createWebHashHistory(),
    routes: [
      {
        path: '/',
        name: 'home',
        redirect: '/main/entrance'
      },
      {
        path: '/login',
        name: 'login',
        meta: { hideProgress: true },
        component: () => import('@/pages/login/index.vue')
      },
      {
        path: '/layer',
        name: 'site-layer',
        meta: { siteFramework: true },
        component: Layer,
        children: [
          {
            path: 'blank',
            name: 'site-tabs',
            components: {
              default: TabManage,
              nav: Nav,
              header: () => import('@/components/layer/Header.vue')
            },
            children: [main, practice]
          }
        ]
      }
    ]
  })
  router.beforeEach((to, from) => {
    if (!to.meta?.hideProgress && from.name !== 'login') {
      try {
        npStart()
      } catch (error) {
        console.error(error)
      }
    }
    if (typeof to.name === 'string') {
      if (to.name === 'desktop-session') document.title = 'SSH 桌面 - 無良小萬'
      const nav = name2Nav[to.name]
      if (nav) {
        document.title = `${nav.label} - 無良小萬`
      }
    }
    return
  })
  router.beforeEach(servicesSessionGuard)

  router.afterEach(() => {
    npClose()
  })
  router.onError((error) => {
    npClose()
    console.error('页面加载失败', error)
    ElMessage.error('页面加载失败，请刷新页面后重试')
  })
  return router
}

export default createRouterIns
