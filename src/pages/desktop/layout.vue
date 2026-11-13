<script setup lang="ts">
import { onActivated, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { onBeforeRouteUpdate, useRoute, useRouter, type RouteLocationNormalized } from 'vue-router'
import { ElConfigProvider } from 'element-plus'
import { onTokenCleared } from '@/api/middleware/token'
import { useDesktopStore } from '@/stores/desktop'
import DesktopOverlayHost from '@/features/desktop/shell/DesktopOverlayHost.vue'
import { registerTabLifecycle } from '@/components/layer/tabLifecycle'
import { useDesktopFileSessions } from '@/features/desktop/useDesktopFileSessions'

defineOptions({ name: 'DesktopDomain' })

const store = useDesktopStore()
const route = useRoute()
const router = useRouter()
const error = ref('')
let stopTokenListener: (() => void) | undefined
let stopRouteGuard: (() => void) | undefined
let stopAfterNavigation: (() => void) | undefined
let unregisterTab: (() => void) | undefined
useDesktopFileSessions()

async function prepareClose() {
  error.value = ''
  try {
    await store.cancelPendingConnectionAttempt()
    return await store.confirmBeforeDesktopLeave('route-leave')
  } catch (err) { error.value = err instanceof Error ? err.message : '无法结束连接，请重试'; throw err }
}
async function release() { await store.shutdownDesktopInstance({ requireServerConfirmation: true }) }
function inSiteFramework(to: RouteLocationNormalized) {
  return to.meta.siteFramework || to.name === 'desktop' || to.name === 'desktop-session'
}
function checkSession() {
  if (route.name === 'desktop-session' && !store.canEnterDesktopSession) void router.replace({ name: 'desktop' })
}
onActivated(checkSession)

function beforeUnload(event: BeforeUnloadEvent) {
  if (store.collectCloseGuards().length) event.preventDefault()
}
onMounted(() => {
  window.addEventListener('beforeunload', beforeUnload)
  stopTokenListener = onTokenCleared(() => {
    if (route.name === 'desktop-session' && store.authMode !== 'guest') void router.replace({ name: 'desktop' })
  })
  checkSession()
  unregisterTab = registerTabLifecycle('desktop', { prepare: prepareClose, release })
  // This guard also owns a cached, inactive domain when the entire site is left.
  stopRouteGuard = router.beforeResolve(async to => {
    if (inSiteFramework(to)) return true
    try {
      return await prepareClose()
    } catch (err) { error.value = err instanceof Error ? err.message : '无法结束连接，请重试'; return false }
  })
  stopAfterNavigation = router.afterEach((to, _from, failure) => {
    // A later guard can still reject or redirect after our preparation.
    if (!failure && !inSiteFramework(to)) void store.shutdownDesktopInstance()
  })
})
onBeforeUnmount(() => {
  stopTokenListener?.()
  stopRouteGuard?.()
  stopAfterNavigation?.()
  unregisterTab?.()
  window.removeEventListener('beforeunload', beforeUnload)
})
onBeforeRouteUpdate(async (to) => {
  error.value = ''
  if (to.name === 'desktop-session') return store.canEnterDesktopSession
  try { await store.cancelPendingConnectionAttempt(); return true }
  catch (err) { error.value = err instanceof Error ? err.message : '无法取消连接，请重试'; return false }
})
</script>

<template>
  <ElConfigProvider :z-index="20000">
    <div
      class="desktop-domain"
      :style="{
        '--desktop-top': `${store.viewport?.topReserved ?? 0}px`,
        '--desktop-bottom': `${store.viewport?.bottomReserved ?? 56}px`,
        '--desktop-viewport-width': store.viewport?.width ? `${store.viewport.width}px` : '100vw',
        '--desktop-viewport-height': store.viewport?.height ? `${store.viewport.height}px` : '100dvh'
      }"
    >
      <p v-if="error" class="route-error" role="alert">{{ error }}</p>
      <RouterView v-slot="{ Component }"><KeepAlive :max="2"><component :is="Component" /></KeepAlive></RouterView>
      <DesktopOverlayHost />
    </div>
  </ElConfigProvider>
</template>

<style scoped>
.desktop-domain {
  --desktop-surface: var(--color-surface);
  --desktop-text-primary: var(--color-text);
  --desktop-border: var(--color-border);
  --desktop-accent: var(--color-accent);
  --desktop-titlebar-bg: var(--color-panel-header);
  --desktop-titlebar-active-bg: var(--color-accent-soft);
  --desktop-chrome: var(--color-surface);
  color: var(--color-text);
}
.route-error { position:fixed; z-index:29000; top:16px; left:50%; transform:translateX(-50%); max-width:calc(100vw - 32px); padding:12px 16px; border:1px solid var(--color-border-hover); border-radius:8px; background:var(--color-surface); color:var(--color-text); }
:global(.chery-desktop-message-modal) { z-index:30000 !important; }
</style>
