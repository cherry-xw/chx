<!-- 打开的页签管理 -->
<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { ElDialog, ElIcon } from 'element-plus'
import 'element-plus/es/components/dialog/style/css'
import 'element-plus/es/components/icon/style/css'
import { Close, HomeFilled } from '@element-plus/icons-vue'
import { navIcons } from './nav-icons'
import SecondConfirmation from './SecondConfirmation.vue'
import { useNavStore, type NavTreeSingleNode } from '@/stores/nav'
import { SlickItem, SlickList } from 'vue-slicksort'
import { nanoid } from 'nanoid'
import { removePageCahce } from './keepAliveRouteView.vue'
import config from './progress'
import CrtOverlay from '@/components/motion/CrtOverlay.vue'
import { RouterView, useRoute, useRouter } from 'vue-router'
import { getTabLifecycle } from './tabLifecycle'

defineOptions({ name: 'TabManageView' })
defineProps<{ compact: boolean }>()
const emit = defineEmits<{ tabCount: [count: number] }>()
const tabsOpen = defineModel<boolean>('tabsOpen', { required: true })
const editing = ref(false)
watch(tabsOpen, () => { editing.value = false })
type Tab = {
  key: string
  label: string
  name: string
  active: boolean
  scrollTop?: number
  nav: NavTreeSingleNode
}
// ---------------------------- config -------------------------------
const route = useRoute()
const router = useRouter()
// const particlesOptions = reactive({
//   fullScreen: { enable: false },
//   background: { color: 'transparent' },
//   fpsLimit: 60,
//   interactivity: {
//     events: {
//       onHover: { enable: false, mode: 'repulse' },
//       onClick: { enable: false, mode: 'push' }
//     }
//   },
//   particles: {
//     color: { value: '#ffffff' },
//     links: { enable: true, color: '#ffffff', distance: 100, width: 0.5, opacity: 0.4 },
//     move: { enable: true, speed: 0.5 },
//     number: { value: 75 },
//     opacity: { value: 0.5 },
//     shape: { type: 'circle' },
//     size: { value: 1 }
//   },
//   detectRetina: true
// })
// ---------------------------- data --------------------------------
const lastActive = ref('')
const list = ref<Tab[]>([])
const content = ref<HTMLElement>()
const closing = ref<string[]>([])
const closeError = ref('')
const desktopMode = computed(() => route.meta.desktopMode === true)
const { name2Nav } = useNavStore()
const homeNav = name2Nav.entrance
list.value = [
  { key: nanoid(), label: homeNav.label, name: homeNav.name, active: false, nav: homeNav }
]
// 首页在排序容器之外，其余页签只能在首页之后排序。
const sortableTabs = computed({
  get: () => list.value.slice(1),
  set: (tabs: Tab[]) => {
    list.value = [list.value[0], ...tabs]
  }
})
// --------------------------- methods ------------------------------
watch(() => list.value.length, count => emit('tabCount', count), { immediate: true })
function moveTab(index: number, direction: -1 | 1) {
  const target = index + direction
  if (index < 1 || target < 1 || target >= list.value.length || closing.value.length) return
  const tabs = sortableTabs.value
  const [item] = tabs.splice(index - 1, 1)
  tabs.splice(target - 1, 0, item)
  sortableTabs.value = tabs
}
async function closeTabHandler(key: string, state: boolean) {
  const closePage = list.value.find(tab => tab.key === key)
  if (!state || !closePage || closePage.name === 'entrance' || closing.value.includes(key)) return
  closing.value.push(key)
  closeError.value = ''
  const stopReentry = router.beforeEach(to => String(to.meta.tabName || to.name) === closePage.name ? false : undefined)
  try {
    const lifecycle = getTabLifecycle(closePage.name)
    if (lifecycle && !await lifecycle.prepare()) return
    if (closePage.active) {
      const others = list.value.filter(tab => tab.key !== key)
      const previous = others.find(tab => tab.key === lastActive.value) || others[Math.max(0, list.value.indexOf(closePage) - 1)] || others[0]
      if (!previous || await router.push({ name: previous.name }) || String(route.meta.tabName || route.name) === closePage.name) { closeError.value = '未能关闭页签，请重试。'; return }
      await nextTick()
    }
    await lifecycle?.release()
    list.value = list.value.filter(tab => tab.key !== key)
    if (lastActive.value === key) lastActive.value = ''
    removePageCahce(closePage.name)
  } catch (err) { closeError.value = err instanceof Error ? err.message : '页签关闭失败，请重试。' }
  finally { stopReentry(); closing.value = closing.value.filter(item => item !== key) }
}
function changeTab(idx: number) {
  if (!closing.value.length) tabsOpen.value = false
  if (!closing.value.length && !list.value[idx].active) {
    router.push({ name: list.value[idx].name })
    // console.log('changeTab')
  }
}
// ---------------------------- watch -------------------------------
watch(
  () => route.meta.tabName || route.name,
  () => {
    if (typeof route.name === 'string') {
      // console.log('watch')
      const nav = name2Nav[String(route.meta.tabName || route.name)]
      // 判断跳转的页面路径是新的还是旧的(新的：添加，旧的：定位并修改active)
      if (nav) {
        const navInListIndex = list.value.findIndex((item) => item.name === nav.name)
        // 对于新增来说肯定是找不到的，但是得吧已有的全部去高亮
        list.value.forEach((ele) => {
          if (ele.active) {
            ele.scrollTop = content.value?.scrollTop
            lastActive.value = ele.key
          }
          ele.active = false
        })
        if (navInListIndex !== -1) {
          list.value[navInListIndex].active = true
        } else {
          list.value.push({
            key: nanoid(),
            label: nav.label,
            name: nav.name,
            active: true,
            nav
          })
        }
      }
    }
  },
  { immediate: true }
)
watch(
  () => list.value.find(tab => tab.active),
  tab => {
    if (content.value) content.value.scrollTop = tab?.scrollTop ?? 0
  },
  { flush: 'post' }
)
function isDisabled(index: number) {
  if (list.value.length > 1) {
    const dis = list.value[index].nav.secondConfirmation
    if (dis) return typeof dis === 'boolean' ? dis : dis()
    return false
  }
  return false
}
// -------------------------- computed ------------------------------
const crtPage = computed(() => route.name === 'entrance' || route.name === 'services')
// ---------------------------- life --------------------------------
onMounted(() => {
  config('#conteintBox')
})
</script>

<template>
  <div id="conteintBox" class="tab-manage-container flex flex-col">
    <ElDialog v-if="compact && !desktopMode" v-model="tabsOpen" :title="`站内页签（${list.length}）`"
      width="min(360px, calc(100% - 16px - env(safe-area-inset-left) - env(safe-area-inset-right)))"
      modal-class="tab-dropdown-overlay" top="calc(49px + env(safe-area-inset-top))"
      style="margin-left: calc(8px + env(safe-area-inset-left)); margin-bottom: 8px" append-to-body>
      <div class="mobile-tabs">
        <button v-if="list.length > 2" type="button" class="edit-tabs" :aria-pressed="editing" @click="editing = !editing">
          {{ editing ? '完成排序' : '调整顺序' }}
        </button>
        <div v-for="(item, index) in list" :key="item.key" class="mobile-tab">
          <button type="button" :aria-label="`切换到${item.label}`" :disabled="editing || !!closing.length" :aria-current="item.active ? 'page' : undefined" @click="changeTab(index)">
            <component :is="navIcons[item.nav.icon]" v-if="item.nav.icon" aria-hidden="true" />
            {{ item.label }}
          </button>
          <span v-if="!index">固定</span>
          <template v-else-if="editing">
            <button type="button" :disabled="index === 1" :aria-label="`上移${item.label}`" @click="moveTab(index, -1)">↑</button>
            <button type="button" :disabled="index === list.length - 1" :aria-label="`下移${item.label}`" @click="moveTab(index, 1)">↓</button>
          </template>
          <SecondConfirmation v-else :disabled="() => isDisabled(index)" @done="closeTabHandler(item.key, true)">
            <template #default="{ next }">
              <button type="button" :disabled="!!closing.length" :aria-label="`关闭${item.label}`" @click="next"><Close aria-hidden="true" /></button>
            </template>
          </SecondConfirmation>
        </div>
        <p v-if="closeError" class="tab-close-error" role="alert">{{ closeError }}</p>
      </div>
    </ElDialog>
    <div v-if="!compact" v-show="!desktopMode" class="tab-button-list-wrapper" :inert="desktopMode">
      <button
        type="button"
        class="tab-single-btn home-tab"
        :class="{ active: list[0].active }"
        :aria-current="list[0].active ? 'page' : undefined"
        @click="changeTab(0)"
      >
        <el-icon aria-hidden="true"><HomeFilled /></el-icon>
        <span>{{ list[0].label }}</span>
      </button>
      <SlickList
        class="sortable-tabs"
        axis="x"
        lockAxis="x"
        v-model:list="sortableTabs"
        :distance="5"
        :lockToContainerEdges="true"
        :lockOffset="['0%', '0%']"
      >
        <template v-for="(item, idx) in sortableTabs" :key="item?.key || idx">
          <SlickItem
            class="tab-single-btn"
            v-if="item"
            :index="idx"
            :class="{ active: item.active }"
            :title="item.label"
          >
            <button
              type="button"
              class="tab-select-btn"
              :aria-current="item.active ? 'page' : undefined"
              @click="changeTab(idx + 1)"
            >
              <el-icon v-if="item.nav.icon" aria-hidden="true"
                ><component :is="navIcons[item.nav.icon]"
              /></el-icon>
              <span>{{ item.label }}</span>
            </button>
            <SecondConfirmation
              :disabled="() => isDisabled(idx + 1)"
              @done="() => closeTabHandler(item.key, true)"
            >
              <template #default="{ next }">
                <button
                  type="button"
                  class="tab-close-btn-box"
                  :aria-label="'关闭' + item.label"
                  :disabled="closing.includes(item.key)"
                  @mousedown.stop
                  @touchstart.stop
                  @click.stop="next"
                >
                  <el-icon class="tab-close-btn" aria-hidden="true"><Close /></el-icon>
                </button>
              </template>
            </SecondConfirmation>
          </SlickItem>
        </template>
      </SlickList>
    </div>
    <p v-if="closeError && !tabsOpen" class="tab-close-error" role="alert">{{ closeError }}</p>
    <div class="content flex-1">
      <!-- <vue-particles id="tsparticles" :options="particlesOptions" /> -->
      <div ref="content" class="fill-content">
        <RouterView />
        <div v-if="!desktopMode && route.name !== 'chat'" class="h12"></div>
      </div>
      <CrtOverlay v-if="crtPage" />
    </div>
  </div>
</template>

<style lang="less" scoped>
:global(.el-overlay.tab-dropdown-overlay) {
  background: transparent;
}
.mobile-tabs {
  font-size: 16px;
  max-height: calc(var(--viewport-height) - 140px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
  overflow-y: auto;
  overscroll-behavior: contain;
}
.mobile-tab {
  display: flex;
  align-items: center;
  border-top: 1px solid var(--color-border);
  gap: 4px;
}
.mobile-tabs button {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: var(--touch-target);
  min-width: var(--touch-target);
  color: var(--color-text);
  cursor: pointer;
}
.mobile-tab button:first-child {
  flex: 1;
  justify-content: flex-start;
  padding: 0 8px;
  overflow-wrap: anywhere;
}
.mobile-tabs button[aria-current], .mobile-tabs .edit-tabs {
  color: var(--color-accent);
  font-weight: 600;
}
.mobile-tabs button[aria-current] { background: var(--color-accent-soft); }
.mobile-tabs button:disabled:not(:first-child) { opacity: 0.45; }
.mobile-tabs svg { width: 18px; height: 18px; flex: none; }
.tab-manage-container {
  padding: 0;
  flex: 1;
  min-height: 0;
  .content {
    position: relative;
    overflow: hidden;
    #tsparticles {
      position: absolute;
      inset: 0;
      z-index: 0;
    }
    .fill-content {
      position: absolute;
      overflow: auto;
      inset: 0;
      .h12 {
        height: 12px;
      }
    }
  }
  .tab-button-list-wrapper {
    height: 30px;
    flex-shrink: 0;
    display: flex;
    padding-left: 4px;
    background: var(--color-surface);
    border-bottom: 1px solid var(--el-border-color);
    overflow-x: auto;
  }
  .sortable-tabs {
    display: flex;
    flex: 1;
    min-width: 0;
  }
}
.tab-close-error { margin:0; padding:8px 12px; color:var(--color-state-danger-fg); background:var(--color-state-danger-bg); }
</style>

<style lang="less">
.tab-single-btn {
  min-width: 80px;
  max-width: 160px;
  display: flex;
  align-items: center;
  gap: 8px;
  position: relative;
  flex: 0 0 auto;
  padding: 0 10px;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--color-text-secondary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
  user-select: none;
  &.active {
    color: var(--color-accent);
    background: var(--color-accent-soft);
    &::after {
      content: '';
      position: absolute;
      bottom: 0;
      left: 14px;
      right: 14px;
      height: 2px;
      background: var(--color-accent);
      border-radius: 2px;
    }
  }
  .tab-close-btn-box {
    display: grid;
    place-items: center;
    flex-shrink: 0;
    width: 24px;
    height: 24px;
    padding: 0;
    border: 0;
    border-radius: 2px;
    background: transparent;
    color: inherit;
    cursor: pointer;
  }
}
.tab-select-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.tab-select-btn span {
  overflow: hidden;
  text-overflow: ellipsis;
}
@media (hover: hover) and (pointer: fine) {
  .tab-single-btn:hover {
    background: var(--color-accent-soft);
  }
  .tab-single-btn .tab-close-btn-box:hover {
    background: var(--color-background-mute);
  }
}
</style>
