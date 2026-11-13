<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElConfigProvider } from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import { useDesktopStore } from '@/stores/desktop'
import { useModeStore, colorPalettes, type ColorPalette, type ThemePreference } from '@/stores/theme'
import DesktopOverlayHost from '@/features/desktop/shell/DesktopOverlayHost.vue'
import { useDesktopFileSessions } from '@/features/desktop/useDesktopFileSessions'
import { localWebSession } from '@/desktop-local/session'

const route = useRoute()
const router = useRouter()
const store = useDesktopStore()
const theme = useModeStore()
const error = ref('')
const busy = ref(false)
useDesktopFileSessions()
let stop = () => {}
function beforeUnload(event: BeforeUnloadEvent) { if (store.collectCloseGuards().length) event.preventDefault() }
function pagehide() { void localWebSession.closeDocument() }
onMounted(() => { stop = localWebSession.start(); window.addEventListener('beforeunload', beforeUnload); window.addEventListener('pagehide', pagehide) })
onBeforeUnmount(() => { stop(); window.removeEventListener('beforeunload', beforeUnload); window.removeEventListener('pagehide', pagehide) })
async function logout() {
  if (busy.value) return
  busy.value = true; error.value = ''
  const csrf = localWebSession.login.value?.csrfToken
  try {
    if (!await store.confirmBeforeDesktopLeave('route-leave')) return
    if (csrf !== localWebSession.login.value?.csrfToken) throw new Error('登录身份已变化，未退出新账号。')
    await localWebSession.logout()
    await store.shutdownDesktopInstance({ notifyServer: false })
    await router.replace({ name: 'local-login' })
  } catch (err) { error.value = err instanceof Error ? err.message : '无法确认退出，原页面保留' }
  finally { busy.value = false }
}
</script>
<template>
  <ElConfigProvider :locale="zhCn" :z-index="20000">
    <div class="local-desktop-app desktop-domain" :style="{
      '--desktop-top': `${store.viewport.topReserved || 0}px`, '--desktop-bottom': `${store.viewport.bottomReserved || 56}px`,
      '--desktop-viewport-width': `${store.viewport.width}px`, '--desktop-viewport-height': `${store.viewport.height}px`
    }">
      <header v-if="route.name !== 'desktop-session'" class="local-header local-controls">
        <RouterLink :to="{ name: 'desktop' }">Chery 本地 Desktop</RouterLink>
        <label>配色<select :value="theme.palette" @change="theme.setPalette(($event.target as HTMLSelectElement).value as ColorPalette)"><option v-for="palette in colorPalettes" :key="palette.value" :value="palette.value">{{ palette.label }}</option></select></label>
        <label>模式<select :value="theme.preference" @change="theme.setPreference(($event.target as HTMLSelectElement).value as ThemePreference)"><option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option></select></label>
        <span v-if="localWebSession.login.value">{{ localWebSession.login.value.user.username }} · 本地账号</span><button v-if="localWebSession.login.value" type="button" :disabled="busy" @click="logout">退出账号</button>
      </header>
      <p v-if="error" class="feedback danger" role="alert">{{ error }}</p>
      <RouterView v-slot="{ Component }"><KeepAlive :max="2"><component :is="Component" v-if="route.meta.desktopDomain" :key="route.name" /></KeepAlive><component :is="Component" v-if="!route.meta.desktopDomain" :key="route.name" /></RouterView>
      <DesktopOverlayHost />
    </div>
  </ElConfigProvider>
</template>
<style scoped>
.local-header { display:flex; align-items:center; flex-wrap:wrap; gap:12px; padding:8px 12px; border-bottom:1px solid var(--color-border); background:var(--color-panel-header); font-size:12px; }.local-header>a { margin-right:auto; font-size:14px; font-weight:600; }.local-header label { display:flex; align-items:center; gap:8px; }
</style>
