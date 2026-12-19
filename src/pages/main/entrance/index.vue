<script setup lang="ts">
import {
  computed,
  nextTick,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  onMounted,
  ref
} from 'vue'
import {
  ChatDotRound,
  Collection,
  Compass,
  Film,
  Search,
  Star,
  VideoPlay,
  Reading,
  Picture,
  Headset,
  Mouse,
  Calendar,
  ArrowRight,
  Close,
  Connection,
  Rank,
  ArrowUp,
  ArrowDown,
  RefreshLeft,
  Setting
} from '@element-plus/icons-vue'
import {
  directory,
  directoryTopics,
  featuredSites,
  type DirectorySite,
  type DirectoryCategory,
  type DirectoryTopicId
} from '@/data/directory'
import { DragHandle, SlickItem, SlickList } from 'vue-slicksort'
import { useDirectoryLayoutStore } from '@/stores/directory-layout'
import { useLinkOpeningStore } from '@/stores/link-opening'
import { useUserInfoStore } from '@/stores/counter'
import SiteCard from './SiteCard.vue'
import SiteSearchDialog from './SiteSearchDialog.vue'
import MotionText from '@/components/motion/MotionText.vue'
import TopicPulse from '@/components/motion/TopicPulse.vue'
import { useAmbientFocus } from '@/composables/useAmbientFocus'
import { usePanelMotion } from '@/composables/usePanelMotion'
import {
  heatScore,
  maxHeat,
  MIN_ACTIVE_SCORE,
  pickTopByHeat,
  readHeat,
  recordHeat,
  SITE_HEAT_KEY,
  writeHeat
} from '@/utils/usage-heat'
import { LAYOUT_CUSTOM_PRESET, layoutPresets } from '@/utils/directory-presets'
import {
  buildSiteSearchItems,
  rankSiteSearchItems,
  type SiteSearchItem
} from '@/utils/site-search'

defineOptions({ name: 'EntranceView' })
const appVersion = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0'
let servicesPrefetch: Promise<unknown> | undefined
let prefetchIdleHandle: number | undefined
function prefetchServices() {
  servicesPrefetch ??= import('@/pages/main/services/index.vue').catch(() => {
    servicesPrefetch = undefined
  })
}
function cancelServicesPrefetch() {
  if (prefetchIdleHandle === undefined) return
  if (typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(prefetchIdleHandle)
  else window.clearTimeout(prefetchIdleHandle)
  prefetchIdleHandle = undefined
}
if (typeof window.requestIdleCallback === 'function') {
  prefetchIdleHandle = window.requestIdleCallback(prefetchServices, { timeout: 3000 })
} else {
  prefetchIdleHandle = window.setTimeout(prefetchServices, 2500)
}
onBeforeUnmount(cancelServicesPrefetch)
const selectedTopic = ref<DirectoryTopicId | 'all'>('all')
const layout = useDirectoryLayoutStore()
const opening = useLinkOpeningStore()
const userStore = useUserInfoStore()
const editingLayout = ref(false)
const sorting = ref(false)
const layoutMessage = ref('')
const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
const reducedMotion = ref(motionQuery.matches)
function syncMotion(event: MediaQueryListEvent) {
  reducedMotion.value = event.matches
}
motionQuery.addEventListener('change', syncMotion)
onBeforeUnmount(() => motionQuery.removeEventListener('change', syncMotion))
const siteQuery = ref('')
const searchDialogOpen = ref(false)
const directorySearchTrigger = ref<HTMLButtonElement>()
const searchShortcutLabel = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ ⇧ K' : 'Ctrl Shift K'
function openSiteSearchDialog() {
  if (sorting.value) return
  cancelCategoryAnimation()
  heatVersion.value++
  searchDialogOpen.value = true
}
function closeSiteSearchDialog() {
  searchDialogOpen.value = false
  void nextTick(() => {
    directorySearchTrigger.value?.focus({ preventScroll: true })
  })
}
function focusDirectorySearch(event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    sorting.value ||
    (document.querySelector('dialog[open]') && !searchDialogOpen.value) ||
    event.altKey ||
    !event.shiftKey ||
    !(event.ctrlKey || event.metaKey) ||
    event.key.toLowerCase() !== 'k'
  ) {
    return
  }
  event.preventDefault()
  openSiteSearchDialog()
}
onMounted(() => window.addEventListener('keydown', focusDirectorySearch))
onActivated(() => window.addEventListener('keydown', focusDirectorySearch))
onDeactivated(() => {
  window.removeEventListener('keydown', focusDirectorySearch)
  searchDialogOpen.value = false
})
onBeforeUnmount(() => window.removeEventListener('keydown', focusDirectorySearch))
const previewCount = 6
const detailDialog = ref<HTMLDialogElement>()
const detailCategory = ref<DirectoryCategory>()
onDeactivated(() => detailDialog.value?.close())
async function showCategoryDetails(category: DirectoryCategory) {
  detailCategory.value = category
  await nextTick()
  detailDialog.value?.showModal()
}
const categoryGrid = ref<HTMLElement>()
const { update: updatePanels, cancel: cancelCategoryAnimation } = usePanelMotion(
  categoryGrid,
  '.category-panel'
)
const siteCount = directory.reduce((count, category) => count + category.sites.length, 0)
const orderedAllCategories = computed(() =>
  layout.orderedCategories.map((category) => ({
    ...category,
    sites: layout.orderSites(category.id, category.sites)
  }))
)
const visibleCategories = computed(() =>
  orderedAllCategories.value
    .filter((category) => selectedTopic.value === 'all' || category.topic === selectedTopic.value)
    .filter((category) => category.sites.length)
)
const visibleSiteCount = computed(() =>
  visibleCategories.value.reduce((count, category) => count + category.sites.length, 0)
)
async function selectTopic(id: DirectoryTopicId | 'all', event: MouseEvent) {
  if (selectedTopic.value === id) return
  await updatePanels(() => {
    selectedTopic.value = id
  }, event)
}
function resetFilters() {
  cancelCategoryAnimation()
  selectedTopic.value = 'all'
  siteQuery.value = ''
}
const topics = directoryTopics.map((topic) => ({
  ...topic,
  count: directory
    .filter((category) => category.topic === topic.id)
    .reduce((sum, category) => sum + category.sites.length, 0)
}))
const activeTopic = computed(() =>
  directoryTopics.find((topic) => topic.id === selectedTopic.value)
)
let dragVisibleIds: string[] = []
function startSorting() {
  cancelCategoryAnimation()
  sorting.value = true
  dragVisibleIds = visibleCategories.value.map((category) => category.id)
}
function finishSorting() {
  sorting.value = false
}
let draggedSite: { categoryId: string; url: string } | undefined
function startSiteDrag(categoryId: string, url: string, event: DragEvent) {
  if (!editingLayout.value || !event.dataTransfer) return
  draggedSite = { categoryId, url }
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/plain', url)
  sorting.value = true
}
function dropSite(category: DirectoryCategory, targetUrl: string, event: DragEvent) {
  event.preventDefault()
  const source = draggedSite
  draggedSite = undefined
  sorting.value = false
  if (!source || source.categoryId !== category.id || source.url === targetUrl) return
  const current = category.sites.map((site) => site.url)
  const sourceIndex = current.indexOf(source.url)
  const targetIndex = current.indexOf(targetUrl)
  if (sourceIndex < 0 || targetIndex < 0) return
  const target = event.currentTarget as HTMLElement
  const rect = target.getBoundingClientRect()
  const insertAfter = event.clientY > rect.top + rect.height / 2
  const next = [...current]
  next.splice(sourceIndex, 1)
  const adjustedTarget = next.indexOf(targetUrl) + (insertAfter ? 1 : 0)
  next.splice(adjustedTarget, 0, source.url)
  layout.reorderSites(category.id, current, next)
  layoutMessage.value = layout.storageAvailable
    ? '区块内站点顺序已保存'
    : '顺序已调整，仅在当前页面生效'
}
function cancelSiteDrag() {
  draggedSite = undefined
  sorting.value = false
}
function moveSite(category: DirectoryCategory, url: string, direction: -1 | 1, event: MouseEvent) {
  const trigger = event.currentTarget as HTMLButtonElement
  layout.moveSite(
    category.id,
    category.sites.map((site) => site.url),
    url,
    direction
  )
  const index = category.sites.findIndex((site) => site.url === url) + direction + 1
  layoutMessage.value = `${category.name}内站点已移至第 ${index} 位`
  if (event.detail === 0) {
    nextTick(() => {
      const row = trigger.closest('.site-row')
      const focusTarget = trigger.disabled
        ? row?.querySelector<HTMLButtonElement>('.site-move-controls button:not(:disabled)')
        : trigger
      focusTarget?.focus()
    })
  }
}
function saveSortedPanels(next: DirectoryCategory[]) {
  const currentIds = visibleCategories.value.map((category) => category.id)
  if (dragVisibleIds.length && dragVisibleIds.join('|') !== currentIds.join('|')) return
  layout.reorderVisible(
    currentIds,
    next.map((category) => category.id)
  )
  layoutMessage.value = layout.storageAvailable
    ? '区块顺序已保存'
    : '顺序已调整，浏览器存储不可用，仅在当前页面生效'
  dragVisibleIds = []
}
async function movePanel(id: string, direction: -1 | 1, event: MouseEvent) {
  const trigger = event.currentTarget as HTMLButtonElement
  await updatePanels(() => {
    layout.moveBlock(
      visibleCategories.value.map((category) => category.id),
      id,
      direction
    )
  }, event)
  await nextTick()
  if (event.detail === 0) {
    const panel = [
      ...(categoryGrid.value?.querySelectorAll<HTMLElement>('.category-panel') ?? [])
    ].find((element) => element.dataset.panelKey === id)
    const focusTarget = trigger.disabled
      ? panel?.querySelector<HTMLButtonElement>('.move-controls button:not(:disabled)')
      : trigger
    focusTarget?.focus({ preventScroll: true })
    panel?.scrollIntoView({ block: 'nearest' })
  }
  const name = directory.find((category) => category.id === id)?.name
  const position = visibleCategories.value.findIndex((category) => category.id === id) + 1
  layoutMessage.value = `${name}已移至当前视图第 ${position} 个位置`
}
async function restoreOrder(event: MouseEvent) {
  await updatePanels(() => layout.resetOrder(), event)
  layoutMessage.value = '已恢复全部区块的默认顺序'
}
function toggleLayout() {
  editingLayout.value = !editingLayout.value
  layoutMessage.value = ''
}
const categoryIcons = {
  community: ChatDotRound,
  anime: Film,
  video: VideoPlay,
  search: Search,
  news: Calendar,
  manga: Reading,
  art: Picture,
  music: Headset,
  game: Mouse,
  directory: Compass
}

// 常用入口：按本地使用热度（时间衰减）跨分类取 Top N；热度不足时回退到静态精选。
const featuredCount = featuredSites.length
const allSites = directory.flatMap((category) => category.sites)
const heatVersion = ref(0)
function computeFeaturedSites(): DirectorySite[] {
  const heat = readHeat(SITE_HEAT_KEY)
  if (maxHeat(heat) < MIN_ACTIVE_SCORE) return featuredSites
  const defaultOrder = new Map(featuredSites.map((site, index) => [site.url, index]))
  return pickTopByHeat(allSites, heat, featuredCount, (site) => site.url, defaultOrder)
}
const personalizedFeatured = ref<DirectorySite[]>(computeFeaturedSites())
// 页面被 KeepAlive 缓存，切回页签时按最新热度刷新；交互过程中不即时跳动。
onActivated(() => {
  heatVersion.value++
  personalizedFeatured.value = computeFeaturedSites()
})
function recordVisit(url: string) {
  writeHeat(SITE_HEAT_KEY, recordHeat(readHeat(SITE_HEAT_KEY), url))
  heatVersion.value++
}
const allSearchItems = computed(() =>
  buildSiteSearchItems({
    categories: orderedAllCategories.value,
    isLoggedIn: userStore.isLoggedIn
  })
)
const rankedSearchResults = computed(() => {
  void heatVersion.value
  const heat = readHeat(SITE_HEAT_KEY)
  const scores: Record<string, number> = {}
  for (const key of Object.keys(heat)) {
    scores[key] = heatScore(heat, key)
  }
  return rankSiteSearchItems(allSearchItems.value, siteQuery.value, scores)
})
function handleSelectSearchItem(item: SiteSearchItem) {
  recordVisit(item.url)
}
const entranceRoot = ref<HTMLElement>()
const { running: pageMotion } = useAmbientFocus(
  entranceRoot,
  () =>
    `${visibleCategories.value.map((category) => category.id).join('|')}/${personalizedFeatured.value.map((site) => site.url).join('|')}`,
  () => editingLayout.value || sorting.value || searchDialogOpen.value
)
</script>

<template>
  <main ref="entranceRoot" class="entrance" :data-motion-active="pageMotion">
    <header class="entrance-overview">
      <h1>站点导航</h1>
      <span class="overview-count"
        >{{ directoryTopics.length }} 专题 / {{ directory.length }} 区块 /
        {{ siteCount }} 站点</span
      >
      <div class="opening-mode" role="group" aria-label="外部站点与搜索打开方式">
        <span>打开方式</span>
        <button
          type="button"
          :aria-pressed="opening.mode === 'same-tab'"
          @click="opening.setMode('same-tab')"
        >
          替换本页
        </button>
        <button
          type="button"
          :aria-pressed="opening.mode === 'new-tab'"
          @click="opening.setMode('new-tab')"
        >
          新页打开
        </button>
      </div>
      <nav class="portal-links" aria-label="应用快捷入口">
        <RouterLink
          to="/main/services"
          @pointerenter="prefetchServices"
          @focus="prefetchServices"
          ><Collection aria-hidden="true" />个人服务<ArrowRight aria-hidden="true"
        /></RouterLink>
        <RouterLink :to="{ name: 'desktop' }">SSH 桌面<ArrowRight aria-hidden="true" /></RouterLink>
        <RouterLink to="/main/mqtt"
          ><Connection aria-hidden="true" />MQTT<ArrowRight aria-hidden="true"
        /></RouterLink>
      </nav>
    </header>
    <section class="featured-section" aria-labelledby="featured-title">
      <div class="section-heading">
        <h2 id="featured-title"><Star class="featured-star" aria-hidden="true" />常用入口</h2>
        <span>按使用热度排序</span>
      </div>
      <div class="featured-grid">
        <SiteCard
          v-for="site in personalizedFeatured"
          :key="site.url"
          :site="site"
          featured
          :motion-paused="editingLayout"
          @click="recordVisit(site.url)"
        />
      </div>
    </section>

    <section class="directory-section" aria-label="分类站点导航">
      <div class="directory-heading">
        <h2>站点目录</h2>
        <div class="layout-switcher" role="group" aria-label="快捷切换布局场景">
          <select
            class="preset-select"
            aria-label="布局场景"
            :value="layout.presetId"
            :disabled="sorting"
            @change="layout.applyPreset(($event.target as HTMLSelectElement).value)"
          >
            <option v-if="layout.presetId === LAYOUT_CUSTOM_PRESET" :value="LAYOUT_CUSTOM_PRESET" disabled>自定义</option>
            <option v-for="preset in layoutPresets" :key="preset.id" :value="preset.id">
              {{ preset.label }}
            </option>
          </select>
          <button
            v-for="preset in layoutPresets"
            :key="preset.id"
            type="button"
            class="layout-toggle preset-toggle"
            :class="{ selected: !editingLayout && layout.presetId === preset.id }"
            :aria-pressed="!editingLayout && layout.presetId === preset.id"
            :disabled="sorting"
            :title="'按' + preset.label + '重排首页区块'"
            @click="layout.applyPreset(preset.id)"
          >
            {{ preset.label }}
          </button>
          <button
            type="button"
            class="layout-toggle"
            :class="{ selected: editingLayout }"
            :aria-pressed="editingLayout"
            :disabled="sorting"
            @click="toggleLayout"
          >
            <Setting aria-hidden="true" />{{ editingLayout ? '完成调整' : '调整布局' }}
          </button>
        </div>
        <button
          ref="directorySearchTrigger"
          type="button"
          class="directory-search directory-search-trigger"
          :disabled="sorting"
          aria-haspopup="dialog"
          :aria-expanded="searchDialogOpen"
          aria-label="打开站点与服务搜索弹窗"
          aria-keyshortcuts="Control+Shift+K Meta+Shift+K"
          @click="openSiteSearchDialog"
        >
          <Search aria-hidden="true" />
          <span class="directory-search-placeholder">
            {{ siteQuery.trim() ? `正在搜索：${siteQuery}` : '查找站点、拼音或服务…' }}
          </span>
          <kbd class="shortcut-key" aria-hidden="true">{{ searchShortcutLabel }}</kbd>
        </button>
      </div>
      <div class="directory-layout">
        <aside class="directory-toolbar">
          <div class="category-filters" role="group" aria-label="筛选站点分类">
            <button
              type="button"
              :class="{ selected: selectedTopic === 'all' }"
              :aria-pressed="selectedTopic === 'all'"
              @click="selectTopic('all', $event)"
              :disabled="sorting"
            >
              <Compass aria-hidden="true" />全部站点 <span>{{ siteCount }}</span>
            </button>
            <button
              v-for="topic in topics"
              :data-topic="topic.id"
              :key="topic.id"
              type="button"
              :class="{ selected: selectedTopic === topic.id }"
              :aria-pressed="selectedTopic === topic.id"
              @click="selectTopic(topic.id, $event)"
              :disabled="sorting"
            >
              <component :is="categoryIcons[topic.icon]" aria-hidden="true" />{{ topic.name
              }}<span>{{ topic.count }}</span>
            </button>
          </div>
          <span class="directory-note" role="status">{{ visibleSiteCount }} 个站点</span>
        </aside>
        <div v-if="editingLayout" class="layout-toolbar">
          <span>拖动区块或站点，也可使用前移 / 后移按钮；调整时显示全部站点，顺序自动保存。</span>
          <button type="button" :disabled="sorting" @click="restoreOrder">
            <RefreshLeft aria-hidden="true" />恢复全部默认顺序
          </button>
        </div>
        <p v-if="!layout.storageAvailable" class="storage-notice" role="status">
          浏览器存储不可用，布局调整仅在当前页面生效。
        </p>
        <p class="sort-announcement" role="status" aria-live="polite">{{ layoutMessage }}</p>
        <div v-if="activeTopic" class="topic-summary">
          <h2>{{ activeTopic.name }}</h2>
          <span>{{ activeTopic.caption }}</span>
          <span class="topic-stats"
            >{{ visibleCategories.length }} 个区块 · {{ visibleSiteCount }} 个站点</span
          >
          <button type="button" :disabled="sorting" @click="selectTopic('all', $event)">
            返回全部
          </button>
        </div>
        <div id="directory-results" ref="categoryGrid" class="directory-results">
          <SlickList
            class="category-grid"
            :class="{ 'is-topic': selectedTopic !== 'all', 'is-editing': editingLayout }"
            :list="visibleCategories"
            :axis="selectedTopic === 'all' ? 'xy' : 'y'"
            :use-drag-handle="true"
            :distance="6"
            :transition-duration="reducedMotion ? 0 : 200"
            :dragged-settling-duration="0"
            append-to="#directory-results"
            helper-class="directory-sort-helper"
            @update:list="saveSortedPanels"
            @sort-start="startSorting"
            @sort-end="finishSorting"
            @sort-cancel="finishSorting"
          >
            <SlickItem
              v-for="(category, index) in visibleCategories"
              :key="category.id"
              :index="index"
              :disabled="!editingLayout"
              tag="section"
              class="category-panel motion-focus-target"
              :data-panel-key="category.id"
              :data-focus-key="category.id"
              data-focus-kind="category"
              :aria-labelledby="'category-' + category.id"
            >
              <div class="category-heading">
                <DragHandle
                  v-if="editingLayout"
                  tag="span"
                  class="drag-handle"
                  title="拖动调整区块位置"
                  aria-hidden="true"
                  ><Rank
                /></DragHandle>
                <span v-else class="category-icon">
                  <TopicPulse
                    :topic="category.topic"
                    :icon="category.icon"
                    :paused="editingLayout"
                  />
                </span>
                <div class="category-title">
                  <h2 :id="'category-' + category.id">
                    <MotionText :text="category.name" :paused="editingLayout" />
                    <span class="category-count">{{ category.sites.length }}</span>
                  </h2>
                </div>
                <span v-if="activeTopic" class="category-divider" aria-hidden="true"></span>
                <div v-if="editingLayout" class="move-controls">
                  <button
                    type="button"
                    :disabled="index === 0 || sorting"
                    :aria-label="'前移' + category.name"
                    @click="movePanel(category.id, -1, $event)"
                  >
                    <ArrowUp />
                  </button>
                  <button
                    type="button"
                    :disabled="index === visibleCategories.length - 1 || sorting"
                    :aria-label="'后移' + category.name"
                    @click="movePanel(category.id, 1, $event)"
                  >
                    <ArrowDown />
                  </button>
                </div>
                <button
                  v-else
                  type="button"
                  class="category-more"
                  :aria-label="'查看' + category.name + '全部站点'"
                  @click="showCategoryDetails(category)"
                >
                  更多<ArrowRight aria-hidden="true" />
                </button>
              </div>
              <p v-if="selectedTopic !== 'all'" class="category-caption">{{ category.caption }}</p>
              <div class="site-grid">
                <div
                  v-for="(site, siteIndex) in editingLayout
                    ? category.sites
                    : category.sites.slice(0, previewCount)"
                  :key="site.url"
                  class="site-row"
                  :class="{ 'is-site-editing': editingLayout }"
                  :draggable="editingLayout"
                  @dragstart.stop="startSiteDrag(category.id, site.url, $event)"
                  @dragend="cancelSiteDrag"
                  @dragover.prevent.stop
                  @drop.stop="dropSite(category, site.url, $event)"
                >
                  <SiteCard
                    :site="site"
                    :detailed="selectedTopic !== 'all'"
                    :motion-paused="editingLayout"
                    @click="recordVisit(site.url)"
                  />
                  <div v-if="editingLayout" class="site-move-controls">
                    <button
                      type="button"
                      :disabled="siteIndex === 0 || sorting"
                      :aria-label="`前移${site.name}`"
                      @click="moveSite(category, site.url, -1, $event)"
                    >
                      <ArrowUp />
                    </button>
                    <button
                      type="button"
                      :disabled="siteIndex === category.sites.length - 1 || sorting"
                      :aria-label="`后移${site.name}`"
                      @click="moveSite(category, site.url, 1, $event)"
                    >
                      <ArrowDown />
                    </button>
                  </div>
                </div>
              </div>
            </SlickItem>
          </SlickList>
          <div v-if="!visibleSiteCount" class="directory-empty" role="status">
            <Search aria-hidden="true" />
            <h3>暂时没有找到匹配的站点</h3>
            <p>试试更短的关键词，或切换到全部分类。</p>
            <button type="button" @click="resetFilters">重置筛选</button>
          </div>
        </div>
      </div>
    </section>
    <dialog
      ref="detailDialog"
      class="category-detail"
      aria-labelledby="category-detail-title"
      @click="
        (event) => {
          if (event.target === detailDialog) detailDialog?.close()
        }
      "
    >
      <template v-if="detailCategory">
        <header class="category-heading">
          <h2 id="category-detail-title">
            {{ detailCategory.name }} · {{ detailCategory.sites.length }} 站点
          </h2>
          <button
            type="button"
            class="category-more"
            aria-keyshortcuts="Escape"
            autofocus
            @click="detailDialog?.close()"
          >
            关闭<kbd class="shortcut-key" aria-hidden="true">Esc</kbd><Close aria-hidden="true" />
          </button>
        </header>
        <p class="category-caption">{{ detailCategory.caption }}</p>
        <div class="detail-sites">
          <SiteCard
            v-for="site in detailCategory.sites"
            :key="site.url"
            :site="site"
            detailed
            @click="recordVisit(site.url)"
          />
        </div>
      </template>
    </dialog>
    <SiteSearchDialog
      v-model="siteQuery"
      :open="searchDialogOpen"
      :items="allSearchItems"
      :results="rankedSearchResults"
      :shortcut-label="searchShortcutLabel"
      @close="closeSiteSearchDialog"
      @select="handleSelectSearchItem"
    />
    <footer class="entrance-footer">
      <span>{{ visibleCategories.length }} 个区块 · {{ visibleSiteCount }} 个站点</span>
      <span class="entrance-footer-meta">
        外部站点{{ opening.description }} ·
        <a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">
          苏ICP备18035382号
        </a>
        <span class="entrance-footer-version"> · v{{ appVersion }}</span>
      </span>
    </footer>
  </main>
</template>

<style scoped>
.entrance {
  width: 100%;
  min-width: 0;
  container: entrance / inline-size;
  padding: 12px;
  color: var(--color-text);
}
.entrance-overview {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 30px;
  margin-bottom: 10px;
}
h1 {
  font-size: 15px;
  line-height: 1.5;
  font-weight: 650;
  color: var(--color-heading);
}
.overview-count {
  font:
    11px ui-monospace,
    monospace;
  color: var(--color-text-muted);
}
.portal-links {
  display: flex;
  gap: 6px;
  margin-left: auto;
}
.opening-mode {
  display: flex;
  align-items: center;
  gap: 3px;
  flex-wrap: wrap;
  font-size: 11px;
}
.opening-mode > span {
  margin-right: 3px;
  color: var(--color-text-muted);
}
.opening-mode button {
  min-height: 28px;
  padding: 3px 7px;
  border: 1px solid var(--color-border);
  border-radius: 2px;
  background: var(--color-surface);
  color: var(--color-text-secondary);
  font: inherit;
  cursor: pointer;
}
.opening-mode button[aria-pressed='true'] {
  border-color: var(--color-border-hover);
  background: var(--color-accent-soft);
  color: var(--color-accent);
}
.portal-links a {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  padding: 3px 8px;
  border: 1px solid var(--color-border);
  border-radius: 3px;
  color: var(--color-text);
  background: var(--color-surface);
  text-decoration: none;
  font-size: 12px;
  transition: transform 100ms var(--ease-out);
}
.portal-links svg {
  width: 13px;
  height: 13px;
}
.portal-links svg:last-child {
  transition: transform 160ms var(--ease-out);
}
.featured-section {
  position: relative;
  border: 1px solid var(--color-border);
  border-radius: 3px;
  background: var(--color-surface);
  margin-bottom: 10px;
}
.section-heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  min-height: 28px;
  padding: 4px 8px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-panel-header);
}
.section-heading h2 {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
}
.section-heading svg {
  width: 12px;
  height: 12px;
}
.section-heading > span {
  color: var(--color-text-muted);
  font-size: 10px;
}
.featured-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 0;
  padding: 3px;
}
.directory-heading {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 6px;
}
.directory-heading h2 {
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}
.directory-search {
  display: flex;
  align-items: center;
  gap: 7px;
  width: min(100%, 360px);
  min-height: 30px;
  margin-left: auto;
  padding: 0 8px;
  border: 1px solid var(--color-border);
  border-radius: 3px;
  background: var(--color-surface);
  color: var(--color-text);
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.directory-search:focus-visible {
  outline: 1px solid var(--color-accent);
  outline-offset: 1px;
}
.directory-search > svg {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  color: var(--color-text-secondary);
}
.directory-search-placeholder {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-muted);
}
.shortcut-key {
  flex: 0 0 auto;
  padding: 0 4px;
  border: 1px solid var(--color-border);
  border-radius: 2px;
  color: var(--color-text-muted);
  font:
    10px/18px ui-monospace,
    monospace;
  white-space: nowrap;
}
.directory-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  margin-bottom: 8px;
}
.category-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
  min-width: 0;
}
.category-filters button {
  position: relative;
  isolation: isolate;
  display: flex;
  align-items: center;
  gap: 5px;
  min-height: 28px;
  padding: 4px 7px;
  border: 1px solid transparent;
  border-radius: 2px;
  background: transparent;
  color: var(--color-text-secondary);
  white-space: nowrap;
  font-size: 11px;
  cursor: pointer;
  transition: transform 100ms var(--ease-out);
}
.category-filters button::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  background: var(--color-accent-soft);
  opacity: 0;
  transition: opacity 125ms ease;
}
.category-filters button svg {
  width: 12px;
  height: 12px;
}
.category-filters button span {
  font:
    10px ui-monospace,
    monospace;
}
.category-filters button.selected {
  border-color: var(--color-border-hover);
  color: var(--color-accent);
}
.category-filters button.selected::before {
  opacity: 1;
}
.category-filters button:focus-visible::before {
  transition: none;
}
.directory-note {
  margin-left: auto;
  white-space: nowrap;
  color: var(--color-text-muted);
  font-size: 10px;
}
.category-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 310px), 1fr));
  gap: 8px;
  align-items: start;
}
.category-grid.is-topic {
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
}
.is-topic .category-panel {
  border: 0;
  border-radius: 0;
  background: transparent;
}
.is-topic .category-heading {
  gap: 10px;
  min-height: 36px;
  padding: 3px 0;
  border-bottom: 0;
  background: transparent;
}
.is-topic .category-title {
  min-width: 0;
}
.is-topic .category-title h2 {
  flex-wrap: wrap;
  font-size: 13px;
}
.category-divider {
  position: relative;
  flex: 1;
  min-width: 16px;
  height: 1px;
  background: var(--color-border);
}
.category-divider::after {
  content: '';
  position: absolute;
  inset: -1px 0 0;
  background: var(--color-accent);
  opacity: 0;
  transform: scaleX(0.04);
  transform-origin: left center;
  transition:
    transform 200ms var(--ease-out),
    opacity 200ms var(--ease-out);
}
.is-topic .category-panel:has(:focus-visible) .category-divider::after {
  opacity: 1;
  transform: scaleX(1);
  transition: none;
}
.is-topic .category-caption {
  padding: 0 0 6px;
  border-bottom: 0;
}
.is-topic .site-grid {
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 280px), 1fr));
  gap: 4px 12px;
  padding: 0;
}
.category-panel {
  position: relative;
  isolation: isolate;
  min-width: 0;
  border: 1px solid var(--color-border);
  border-radius: 3px;
}
.category-heading {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 3px 8px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-panel-header);
}
.category-icon {
  display: flex;
  align-items: center;
  color: var(--color-accent);
}
.category-icon svg {
  width: 14px;
  height: 14px;
}
.category-title h2 {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  font-weight: 650;
  color: var(--color-heading);
}
.category-title {
  min-width: 0;
}
.category-title :deep(.motion-text) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.category-panel::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  border-radius: inherit;
  background: var(--color-accent-soft);
  opacity: 0;
  transition: opacity 200ms var(--ease-out);
}
.category-panel[data-ambient='true']::before {
  opacity: 0.45;
}
.category-panel[data-ambient='true'] .category-heading {
  background: var(--color-accent-soft);
}
.category-panel[data-ambient='true'] .category-title h2 {
  color: var(--color-accent);
}
.is-topic .category-panel[data-ambient='true'] .category-heading {
  background: transparent;
}
.is-topic .category-panel[data-ambient='true'] .category-divider::after {
  opacity: 0.65;
  transform: scaleX(1);
}
.entrance[data-motion-active='true'] .featured-star {
  animation: featured-breath 5s linear infinite;
}
@keyframes featured-breath {
  0%,
  100% {
    opacity: 0.6;
    transform: rotate(-8deg);
  }
  50% {
    opacity: 1;
    transform: rotate(8deg);
  }
}
.category-count {
  font:
    10px ui-monospace,
    monospace;
  color: var(--color-text-muted);
}
.category-more {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-height: 24px;
  padding: 2px 4px;
  margin-left: auto;
  border: 0;
  border-radius: 2px;
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 10px;
  cursor: pointer;
}
.category-more svg {
  width: 11px;
  height: 11px;
  transition: transform 160ms var(--ease-out);
}
.site-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 4px;
  padding: 4px;
}
.site-row {
  display: flex;
  align-items: center;
  min-width: 0;
}
.site-row > :deep(.site-card) {
  flex: 1;
  border: 1px solid var(--color-border);
  background: var(--color-surface);
}
.site-row.is-site-editing {
  cursor: grab;
}
.site-row.is-site-editing:active {
  cursor: grabbing;
}
.site-move-controls {
  display: flex;
  flex: 0 0 auto;
}
.site-move-controls button {
  display: grid;
  place-items: center;
  width: 22px;
  height: 24px;
  padding: 0;
  border: 1px solid transparent;
  background: transparent;
  color: var(--color-text-secondary);
  cursor: pointer;
}
.site-move-controls svg {
  width: 12px;
  height: 12px;
}
.site-move-controls button:focus-visible {
  outline-offset: -1px;
}

.directory-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 24px 12px;
  border: 1px dashed var(--color-border);
}
.directory-empty > svg {
  width: 20px;
  height: 20px;
}
.directory-empty h3 {
  font-size: 14px;
  font-weight: 600;
}
.directory-empty p {
  font-size: 12px;
  color: var(--color-text-secondary);
}
.directory-empty button {
  padding: 5px 10px;
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  color: var(--color-text);
  cursor: pointer;
}
.entrance-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
  margin-top: 10px;
  padding-top: 6px;
  border-top: 1px solid var(--color-border);
  font-size: 12px;
  line-height: 18px;
  color: var(--color-text-muted);
}
.entrance-footer-meta {
  white-space: nowrap;
}
.entrance-footer a {
  color: var(--color-text-secondary);
  text-decoration: underline;
  text-underline-offset: 2px;
}
.portal-links a:active:not(:focus-visible),
.category-filters button:active:not(:focus-visible) {
  transform: scale(0.97);
}
@media (hover: hover) and (pointer: fine) {
  .is-topic .category-panel:hover .category-divider::after {
    opacity: 1;
    transform: scaleX(1);
  }
  .portal-links a:hover,
  .category-more:hover {
    color: var(--color-accent);
    background: var(--color-accent-soft);
  }
  .portal-links a:hover svg:last-child,
  .category-more:hover svg {
    transform: translateX(2px);
  }
  .category-filters button:hover::before {
    opacity: 0.6;
  }
  .category-filters button.selected:hover::before {
    opacity: 1;
  }
}
@container entrance (max-width: 700px) {
  .entrance-overview {
    flex-wrap: wrap;
    gap: 6px 10px;
  }
  .portal-links {
    gap: 4px;
    width: 100%;
    flex-wrap: wrap;
  }
  .portal-links a {
    flex: 1 0 auto;
    justify-content: center;
  }
  .portal-links svg:last-child {
    display: none;
  }
  .entrance-footer-meta {
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .directory-note {
    display: none;
  }
  .category-filters {
    flex-wrap: nowrap;
    overflow-x: auto;
    padding: 2px 1px 5px;
  }
  .category-filters button {
    flex-shrink: 0;
    min-height: 32px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .category-divider::after {
    transform: none;
    transition: none;
  }
  .portal-links a,
  .portal-links svg,
  .category-more svg,
  .category-filters button {
    transform: none !important;
    transition: none;
  }
}

.preset-select,
.layout-toggle,
.layout-toolbar button,
.topic-summary button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 28px;
  padding: 3px 7px;
  border: 1px solid var(--color-border);
  border-radius: 2px;
  background: var(--color-surface);
  color: var(--color-text);
  font-size: 11px;
  cursor: pointer;
}
.layout-toggle svg,
.layout-toolbar svg {
  width: 12px;
  height: 12px;
}
.layout-toggle.selected {
  border-color: var(--color-accent);
  background: var(--color-accent);
  color: var(--color-on-accent);
}
.layout-switcher {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}
.layout-switcher .preset-toggle:not(.selected) {
  color: var(--color-text-secondary);
}
.layout-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
  padding: 6px 8px;
  margin-bottom: 8px;
  border: 1px dashed var(--color-border-hover);
  background: var(--color-accent-soft);
  color: var(--color-text-secondary);
  font-size: 11px;
}
.storage-notice {
  padding: 4px 0 8px;
  font-size: 11px;
  color: var(--color-accent);
}
.sort-announcement {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.topic-summary {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
  padding: 8px;
  margin-bottom: 8px;
  border: 1px solid var(--color-border);
  background: var(--color-surface);
}
.topic-summary h2 {
  font-size: 13px;
  font-weight: 650;
}
.topic-summary > span {
  color: var(--color-text-secondary);
  font-size: 11px;
}
.topic-summary .topic-stats {
  margin-left: auto;
}
.category-caption {
  padding: 6px 8px;
  border-bottom: 1px solid var(--color-border);
  font-size: 11px;
  line-height: 1.6;
  color: var(--color-text-secondary);
}
.drag-handle {
  user-select: none;
  -webkit-user-select: none;
  display: grid;
  place-items: center;
  width: 22px;
  height: 24px;
  flex-shrink: 0;
  cursor: grab;
  touch-action: none;
  color: var(--color-accent);
}
.drag-handle svg {
  width: 15px;
  height: 15px;
}
.drag-handle:active {
  cursor: grabbing;
}
.move-controls {
  display: flex;
  gap: 2px;
  margin-left: auto;
}
.move-controls button {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 2px;
  background: transparent;
  color: var(--color-text);
  cursor: pointer;
}
.move-controls svg {
  width: 13px;
  height: 13px;
}
button:disabled {
  cursor: default;
  opacity: 0.45;
}
.is-editing {
  user-select: none;
  -webkit-user-select: none;
}
.category-detail {
  width: min(760px, calc(100vw - 32px));
  max-height: calc(100dvh - 48px);
  margin: auto;
  padding: 0;
  overflow: auto;
  border: 1px solid var(--color-border);
  border-radius: 3px;
  color: var(--color-text);
  background: var(--color-surface);
}
.category-detail::backdrop {
  background: #0008;
}
.category-detail h2 {
  font-size: 14px;
}
.category-detail .category-heading {
  position: sticky;
  top: 0;
  z-index: 1;
}
.detail-sites {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr));
  padding: 6px;
}
.is-editing .category-heading {
  border-bottom-style: dashed;
}
.category-filters button:focus-visible,
.move-controls button:focus-visible {
  outline-offset: -1px;
}
@media (hover: hover) and (pointer: fine) {
  .move-controls button:hover:not(:disabled),
  .layout-toggle:hover,
  .topic-summary button:hover {
    background: var(--color-accent-soft);
    border-color: var(--color-border-hover);
  }
  /* 选中态按钮 hover 保持选中背景与可读文字色，避免 hover 只覆盖背景导致文字与背景同色不可见 */
  .layout-toggle.selected:hover {
    background: var(--color-accent);
    color: var(--color-on-accent);
    border-color: var(--color-accent);
  }
}
.preset-select {
  display: none;
}
@container entrance (max-width: 850px) {
  .preset-toggle {
    display: none;
  }
  .preset-select {
    display: block;
    min-width: 0;
    max-width: 100%;
  }
  .layout-switcher {
    flex-wrap: nowrap;
    min-width: 0;
  }
  .layout-toggle {
    flex-shrink: 0;
  }
}
@container entrance (max-width: 700px) {
  .directory-heading {
    flex-wrap: wrap;
    gap: 6px;
  }
  .directory-search {
    width: 100%;
    font-size: 14px;
  }
  .layout-switcher {
    margin-left: auto;
    max-width: 100%;
  }
  .topic-summary .topic-stats {
    margin-left: 0;
  }
  .category-more {
    flex-shrink: 0;
    font-size: 12px;
  }
  .category-detail {
    width: calc(100% - 16px);
    max-height: calc(var(--viewport-height) - 16px);
    overscroll-behavior: contain;
  }
  .move-controls {
    flex-shrink: 0;
  }
  .is-editing .category-divider {
    display: none;
  }
}
@container entrance (max-width: 280px) {
  .featured-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .layout-switcher {
    flex-wrap: wrap;
  }
}
@media (max-width: 1024px), (pointer: coarse) {
  .entrance-overview, .portal-links, .section-heading, .directory-heading, .layout-switcher {
    flex-wrap: wrap;
  }
  h1, .category-detail h2 { font-size: 18px; }
  .overview-count, .opening-mode, .section-heading > span, .directory-note,
  .category-count, .category-filters button span, .category-caption, .topic-summary > span, .layout-toolbar,
  .storage-notice, .entrance-footer, .directory-empty p {
    font-size: 14px;
    line-height: 1.5;
  }
  .section-heading h2, .directory-heading h2, .category-title h2,
  .is-topic .category-title h2, .topic-summary h2 {
    font-size: 16px;
  }
  .opening-mode button,
  .portal-links a,
  .directory-search,
  .category-filters button,
  .category-more,
  .layout-toggle,
  .layout-toolbar button,
  .topic-summary button,
  .directory-empty button,
  .preset-select {
    min-height: var(--touch-target);
    font-size: 16px;
  }
  .shortcut-key {
    display: none;
  }
  .move-controls button,
  .site-move-controls button,
  .drag-handle {
    width: var(--touch-target);
    height: var(--touch-target);
  }
  .move-controls svg,
  .site-move-controls svg {
    width: 16px;
    height: 16px;
  }
}
</style>
<style>
.directory-sort-helper {
  rotate: none;
  animation: none !important;
  writing-mode: horizontal-tb;
  user-select: none;
  -webkit-user-select: none;
  pointer-events: none;
  z-index: 2500;
  outline: 2px solid var(--color-accent);
  box-shadow: 0 8px 24px #00000026;
  cursor: grabbing;
}
</style>
