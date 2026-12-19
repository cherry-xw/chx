<script setup lang="ts">
import { ElIcon } from 'element-plus'
import 'element-plus/es/components/icon/style/css'
import { CaretLeft } from '@element-plus/icons-vue'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import MobileNavigation from './MobileNavigation.vue'
import { RouterView, useRoute } from 'vue-router'
import { useNavStore } from '@/stores/nav'
import { storeToRefs } from 'pinia'
const { nav } = storeToRefs(useNavStore())

defineOptions({ name: 'BasicLayer' })
const compactQuery = window.matchMedia('(max-width: 1024px), (pointer: coarse) and (hover: none)')
const compact = ref(compactQuery.matches)
const collapseState = ref(false)
const tabsOpen = ref(false)
const tabCount = ref(0)
function updateLayout() {
  compact.value = compactQuery.matches
}
compactQuery.addEventListener('change', updateLayout)
onBeforeUnmount(() => compactQuery.removeEventListener('change', updateLayout))
const route = useRoute()
const chatViewport = ref<{ top: string; height: string }>()
watch(() => route.name === 'chat', (active, _, onCleanup) => {
  const viewport = window.visualViewport
  if (!active || !viewport) return
  function syncViewport() {
    chatViewport.value = viewport?.scale === 1
      ? { top: `${viewport.pageTop}px`, height: `${viewport.height}px` }
      : undefined
  }
  syncViewport()
  viewport.addEventListener('resize', syncViewport)
  viewport.addEventListener('scroll', syncViewport)
  onCleanup(() => {
    viewport.removeEventListener('resize', syncViewport)
    viewport.removeEventListener('scroll', syncViewport)
    chatViewport.value = undefined
  })
}, { immediate: true })
const desktopMode = computed(() => route.meta.desktopMode === true)
watch([compact, desktopMode], () => { tabsOpen.value = false })
</script>

<template>
  <div id="layer" class="flex absolute inset-0" :style="chatViewport" :class="{ compact: compact && !desktopMode }">
    <div
      id="main-navigation"
      v-show="!desktopMode && !compact"
      class="nav flex flex-col h-full overflow-hidden"
      :class="{ collapse: collapseState }"
    >
      <RouterView name="nav" :data="nav" :collapse="collapseState"></RouterView>
    </div>
    <button
      v-show="!desktopMode && !compact"
      type="button"
      class="collpase-btn"
      :class="{ rotate: collapseState }"
      :aria-label="collapseState ? '展开导航' : '收起导航'"
      :aria-expanded="!collapseState"
      aria-controls="main-navigation"
      @click="collapseState = !collapseState"
    >
      <el-icon><CaretLeft /></el-icon>
    </button>
    <div class="main-column flex-1 flex flex-col">
      <div v-show="!desktopMode" class="site-header" :inert="desktopMode">
        <RouterView name="header" :compact="compact" :tab-count="tabCount" :tabs-open="tabsOpen" @open-tabs="tabsOpen = true" />
        <MobileNavigation v-if="compact && !desktopMode" />
      </div>
      <RouterView :compact="compact" v-model:tabs-open="tabsOpen" @tab-count="tabCount = $event" />
    </div>
  </div>
</template>

<style lang="less" scoped>
#layer {
  height: var(--viewport-height);
  &.compact {
    padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
    font-size: 16px;
    --el-font-size-base: 16px;
  }
  .site-header {
    flex: none;
  }
  overflow: hidden;
  background: var(--color-background);
  .main-column {
    min-width: 0;
    min-height: 0;
  }
  .nav {
    width: 154px;
    flex-shrink: 0;
    background: var(--color-surface);
    border-right: 1px solid var(--color-border);
    &.collapse {
      width: 0px;
      border-right: 0;
      visibility: hidden;
    }
  }
  .collpase-btn {
    position: absolute;
    left: 6px;
    bottom: 6px;
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border: 1px solid var(--color-border);
    border-radius: 3px;
    background: var(--color-surface);
    color: var(--color-text-secondary);
    cursor: pointer;
    z-index: 30;
    &.rotate {
      transform: rotate(180deg);
    }
  }
  @media (pointer: coarse) {
    .collpase-btn {
      width: var(--touch-target);
      height: var(--touch-target);
    }
  }
}
</style>
