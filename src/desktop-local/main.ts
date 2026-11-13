import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { plugin as Slicksort } from 'vue-slicksort'
import 'element-plus/theme-chalk/base.css'
import 'element-plus/theme-chalk/dark/css-vars.css'
import '@/assets/base.css'
import '@/desktop-local/style.css'
import { useModeStore } from '@/stores/theme'
import { createLocalDesktopRouter } from '@/desktop-local/router'
import App from '@/desktop-local/App.vue'

const app = createApp(App)
app.use(createPinia())
useModeStore()
app.use(Slicksort)
const router = createLocalDesktopRouter()
app.use(router)
router.isReady().then(() => app.mount('#app')).catch(error => {
  const root = document.getElementById('app')
  if (root) root.textContent = `本地页面尚未就绪：${error instanceof Error ? error.message : '请重试'}。请确认本地程序正在运行后刷新。`
})
