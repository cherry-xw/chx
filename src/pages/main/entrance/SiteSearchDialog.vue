<script setup lang="ts">
import { computed, nextTick, ref, watch, type Component } from 'vue'
import {
  Bottom,
  Close,
  Collection,
  Connection,
  Cpu,
  Download,
  Film,
  Headset,
  HomeFilled,
  Key,
  Lock,
  Monitor,
  Platform,
  Printer,
  Search,
  Switch
} from '@element-plus/icons-vue'
import type { SiteSearchItem } from '@/utils/site-search'
import { useLinkOpeningStore } from '@/stores/link-opening'

defineOptions({ name: 'SiteSearchDialog' })

const props = defineProps<{
  open: boolean
  items: ReadonlyArray<SiteSearchItem>
  results: ReadonlyArray<SiteSearchItem>
  shortcutLabel: string
}>()

const query = defineModel<string>({ default: '' })

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'select', item: SiteSearchItem): void
}>()

const opening = useLinkOpeningStore()
const dialogEl = ref<HTMLDialogElement>()
const inputEl = ref<HTMLInputElement>()
const gridEl = ref<HTMLElement>()
const activeIndex = ref(0)
const visibleHeight = ref<number>()
const visibleTop = ref(0)

const serviceIcons: Readonly<Record<string, Component>> = {
  Lock,
  Key,
  Collection,
  HomeFilled,
  Switch,
  Film,
  Headset,
  Download,
  Bottom,
  Monitor,
  Cpu,
  Connection,
  Platform,
  Printer
}

const displayedItems = computed(() => props.results)

watch(
  () => props.results,
  () => {
    activeIndex.value = 0
    if (gridEl.value) gridEl.value.scrollTop = 0
  }
)

watch(
  () => props.open,
  async (isOpen, _, onCleanup) => {
    const dialog = dialogEl.value
    if (!dialog) return
    if (isOpen) {
      const viewport = window.visualViewport
      if (viewport) {
        const updateViewport = () => {
          visibleHeight.value = viewport.scale === 1 ? viewport.height : undefined
          visibleTop.value = viewport.scale === 1 ? viewport.offsetTop : 0
        }
        updateViewport()
        viewport.addEventListener('resize', updateViewport)
        viewport.addEventListener('scroll', updateViewport)
        onCleanup(() => {
          viewport.removeEventListener('resize', updateViewport)
          viewport.removeEventListener('scroll', updateViewport)
        })
      }
      if (!dialog.open) {
        dialog.showModal()
      }
      activeIndex.value = 0
      await nextTick()
      if (!dialog.open) return
      if (gridEl.value) gridEl.value.scrollTop = 0
      inputEl.value?.focus()
      inputEl.value?.select()
    } else if (dialog.open) {
      dialog.close()
    }
  }
)

function handleNativeClose() {
  if (props.open) {
    emit('close')
  }
}

function handleBackdropClick(event: MouseEvent) {
  if (event.target === dialogEl.value) {
    emit('close')
  }
}

function clearQuery() {
  query.value = ''
  activeIndex.value = 0
  inputEl.value?.focus()
}

function getColumnCount(): number {
  const grid = gridEl.value
  if (!grid) return 1
  const tiles = grid.querySelectorAll<HTMLElement>('.desktop-icon-tile')
  if (tiles.length < 2) return 1
  const firstTop = tiles[0].offsetTop
  let cols = 1
  for (let i = 1; i < tiles.length; i++) {
    if (Math.abs(tiles[i].offsetTop - firstTop) <= 4) {
      cols++
    } else {
      break
    }
  }
  return Math.max(1, cols)
}

function scrollActiveIntoView() {
  void nextTick(() => {
    const grid = gridEl.value
    if (!grid) return
    const activeTile = grid.querySelector<HTMLElement>(`[data-index="${activeIndex.value}"]`)
    activeTile?.scrollIntoView({ block: 'nearest' })
  })
}

function handleKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return

  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    if (query.value) {
      clearQuery()
    } else {
      emit('close')
    }
    return
  }

  const total = displayedItems.value.length
  if (!total) return

  if (event.key === 'ArrowRight') {
    event.preventDefault()
    activeIndex.value = (activeIndex.value + 1) % total
    scrollActiveIntoView()
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault()
    activeIndex.value = (activeIndex.value - 1 + total) % total
    scrollActiveIntoView()
  } else if (event.key === 'ArrowDown') {
    event.preventDefault()
    const cols = getColumnCount()
    const next = activeIndex.value + cols
    activeIndex.value = next < total ? next : total - 1
    scrollActiveIntoView()
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    const cols = getColumnCount()
    const prev = activeIndex.value - cols
    activeIndex.value = prev >= 0 ? prev : 0
    scrollActiveIntoView()
  } else if (event.key === 'Enter') {
    event.preventDefault()
    const current = displayedItems.value[activeIndex.value]
    if (current) {
      triggerSelect(current, true)
    }
  }
}

function triggerSelect(item: SiteSearchItem, openViaStore = false) {
  emit('select', item)
  if (openViaStore) {
    opening.openURL(item.url)
  }
  emit('close')
}
</script>

<template>
  <dialog
    ref="dialogEl"
    class="site-search-dialog"
    :style="{
      '--search-height': visibleHeight === undefined ? undefined : `${visibleHeight}px`,
      '--search-top': `${visibleTop}px`
    }"
    aria-labelledby="site-search-dialog-title"
    @close="handleNativeClose"
    @click="handleBackdropClick"
    @keydown="handleKeydown"
  >
    <div class="site-search-modal">
      <header class="search-modal-header">
        <div class="search-input-bar">
          <Search class="search-bar-icon" aria-hidden="true" />
          <input
            ref="inputEl"
            v-model="query"
            type="search"
            role="combobox"
            aria-expanded="true"
            aria-controls="site-search-results-grid"
            :aria-activedescendant="
              displayedItems[activeIndex] ? `site-search-opt-${activeIndex}` : undefined
            "
            aria-label="筛选站点与个人服务（支持名称、拼音、缩写或域名）"
            aria-keyshortcuts="Control+Shift+K Meta+Shift+K Escape Enter"
            placeholder="输入站点名称、拼音首字母（如 bb / bl）或域名…"
            autocomplete="off"
          />
          <button
            v-if="query"
            type="button"
            class="search-clear"
            aria-label="清空搜索关键词（Esc）"
            @click="clearQuery"
          >
            <Close aria-hidden="true" /><kbd class="shortcut-key" aria-hidden="true">Esc</kbd>
          </button>
          <kbd class="shortcut-key" aria-hidden="true">{{ shortcutLabel }}</kbd>
          <button
            type="button"
            class="search-close"
            aria-label="关闭搜索弹窗"
            @click="emit('close')"
          >
            关闭<Close aria-hidden="true" />
          </button>
        </div>
        <div class="search-modal-meta">
          <span id="site-search-dialog-title" class="search-meta-title" role="status">
            {{
              query.trim()
                ? `匹配到 ${displayedItems.length} 个结果`
                : `全部入口 (${displayedItems.length})`
            }}
          </span>
          <span class="search-meta-hint">
            方向键选择 · Enter {{ opening.description }} · Esc {{ query ? '清空' : '关闭' }}
          </span>
        </div>
      </header>

      <div
        id="site-search-results-grid"
        ref="gridEl"
        class="search-dropdown-body"
        role="listbox"
        aria-label="匹配的站点与服务图标列表"
      >
        <div v-if="displayedItems.length" class="desktop-icon-grid">
          <a
            v-for="(item, index) in displayedItems"
            :id="`site-search-opt-${index}`"
            :key="item.id"
            :data-index="index"
            role="option"
            :aria-selected="index === activeIndex"
            class="desktop-icon-tile"
            :class="{ 'is-active': index === activeIndex, 'is-service': item.kind === 'service' }"
            :href="item.url"
            :target="opening.target"
            rel="noopener noreferrer"
            :title="`${item.name} · ${item.groupName}\n${item.description}\n${item.url}`"
            @pointerenter="activeIndex = index"
            @click="triggerSelect(item, false)"
          >
            <span
              class="desktop-tile-icon"
              :class="{
                'is-single': item.mark.length === 1,
                'is-long': item.mark.length > 2
              }"
              :style="{ '--site-color': item.color }"
              aria-hidden="true"
            >
              <component
                :is="serviceIcons[item.icon]"
                v-if="item.kind === 'service' && item.icon && serviceIcons[item.icon]"
                class="service-svg-icon"
              />
              <template v-else>{{ item.mark }}</template>
            </span>
            <span class="desktop-tile-name">{{ item.name }}</span>
            <span class="desktop-tile-group">{{ item.groupName }}</span>
          </a>
        </div>
        <div v-else class="search-modal-empty" role="status">
          <Search aria-hidden="true" />
          <h3>没有找到匹配的站点或服务</h3>
          <p>支持输入名称、全拼或拼音首字母（例如 bb 匹配 bilibili / BBC，bl 匹配 bilibili）。</p>
          <button type="button" @click="clearQuery">清空关键词</button>
        </div>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
.site-search-dialog {
  width: min(720px, calc(100vw - 24px));
  max-height: calc(100dvh - 64px);
  margin: min(10dvh, 72px) auto auto;
  padding: 0;
  border: 1px solid var(--color-border-hover);
  border-radius: 4px;
  color: var(--color-text);
  background: var(--color-surface);
  box-shadow: 0 16px 40px #0000004d;
  overflow: hidden;
}
.site-search-dialog::backdrop {
  background: #0009;
  backdrop-filter: blur(2px);
}
.site-search-modal {
  display: flex;
  flex-direction: column;
  max-height: calc(100dvh - 64px);
}
.search-modal-header {
  display: flex;
  flex-direction: column;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-panel-header);
}
.search-input-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
}
.search-input-bar:focus-within {
  box-shadow: inset 0 -2px 0 var(--color-accent);
}
.search-bar-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  color: var(--color-accent);
}
.search-input-bar input {
  flex: 1;
  min-width: 0;
  height: 30px;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: 13px;
}
.search-input-bar input::placeholder {
  color: var(--color-text-muted);
}
.shortcut-key {
  flex: 0 0 auto;
  padding: 0 5px;
  border: 1px solid var(--color-border);
  border-radius: 2px;
  color: var(--color-text-muted);
  font:
    10px/18px ui-monospace,
    monospace;
  white-space: nowrap;
}
.search-clear,
.search-close {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-height: 24px;
  padding: 2px 6px;
  border: 1px solid var(--color-border);
  border-radius: 2px;
  background: var(--color-background-soft);
  color: var(--color-text-secondary);
  font-size: 11px;
  cursor: pointer;
}
.search-clear svg,
.search-close svg {
  width: 12px;
  height: 12px;
}
.search-modal-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 12px;
  padding: 5px 10px;
  font-size: 11px;
  color: var(--color-text-muted);
}
.search-meta-title {
  font-weight: 600;
  color: var(--color-text-secondary);
}
.search-dropdown-body {
  overflow-y: auto;
  padding: 10px;
  max-height: min(460px, calc(100dvh - 160px));
}
.desktop-icon-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(92px, 1fr));
  gap: 8px 6px;
  align-items: start;
}
.desktop-icon-tile {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  min-width: 0;
  padding: 8px 6px 6px;
  border: 1px solid transparent;
  border-radius: 3px;
  color: var(--color-text);
  text-decoration: none;
  text-align: center;
  transition: transform 100ms var(--ease-out);
}
.desktop-icon-tile.is-active,
.desktop-icon-tile:focus-visible {
  border-color: var(--color-border-hover);
  background: var(--color-accent-soft);
  outline: none;
}
.desktop-icon-tile.is-active .desktop-tile-name,
.desktop-icon-tile:focus-visible .desktop-tile-name {
  color: var(--color-accent);
}
.desktop-tile-icon {
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: color-mix(in srgb, var(--site-color) 18%, var(--color-surface));
  color: var(--color-text);
  font:
    650 15px Arial,
    sans-serif;
  transition: transform 160ms var(--ease-out);
}
.desktop-tile-icon.is-single {
  font-size: 18px;
}
.desktop-tile-icon.is-long {
  font-size: 11px;
}
.service-svg-icon {
  width: 20px;
  height: 20px;
  color: var(--color-accent);
}
.desktop-tile-name {
  width: 100%;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
  font-size: 11px;
  font-weight: 550;
  line-height: 1.35;
  color: var(--color-text);
}
.desktop-tile-group {
  width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10px;
  line-height: 1.2;
  color: var(--color-text-muted);
}
.search-modal-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 28px 12px;
  border: 1px dashed var(--color-border);
  text-align: center;
}
.search-modal-empty > svg {
  width: 22px;
  height: 22px;
  color: var(--color-text-muted);
}
.search-modal-empty h3 {
  font-size: 13px;
  font-weight: 600;
}
.search-modal-empty p {
  font-size: 12px;
  color: var(--color-text-secondary);
}
.search-modal-empty button {
  padding: 4px 10px;
  border: 1px solid var(--color-border);
  border-radius: 2px;
  background: var(--color-surface);
  color: var(--color-text);
  font-size: 12px;
  cursor: pointer;
}
@media (hover: hover) and (pointer: fine) {
  .desktop-icon-tile:hover {
    border-color: var(--color-border-hover);
    background: var(--color-accent-soft);
  }
  .desktop-icon-tile:hover .desktop-tile-icon {
    transform: scale(1.06);
  }
  .desktop-icon-tile:hover .desktop-tile-name {
    color: var(--color-accent);
  }
  .search-clear:hover,
  .search-close:hover {
    border-color: var(--color-border-hover);
    color: var(--color-accent);
  }
}
@media (pointer: coarse), (max-width: 1024px) {
  .search-modal-meta, .desktop-tile-group, .search-modal-empty p { font-size: 14px; }
  .desktop-tile-name, .search-clear, .search-close, .search-modal-empty h3,
  .search-modal-empty button { font-size: 16px; }
  .site-search-dialog {
    --available-height: calc(var(--search-height, var(--viewport-height)) - 16px);
    margin-top: calc(var(--search-top) + 8px);
    max-height: var(--available-height);
  }
  .site-search-modal {
    max-height: calc(var(--available-height) - 2px);
  }
  .search-dropdown-body {
    min-height: 0;
    max-height: none;
    overscroll-behavior: contain;
  }
  .search-input-bar {
    gap: 4px;
    padding: 4px 6px;
  }
  .search-input-bar input {
    font-size: 16px;
    height: var(--touch-target);
  }
  .search-clear,
  .search-close,
  .search-modal-empty button {
    min-height: var(--touch-target);
    min-width: var(--touch-target);
    justify-content: center;
  }
}
@media (pointer: coarse), (max-width: 600px) {
  .shortcut-key,
  .search-meta-hint {
    display: none;
  }
}
@media (max-width: 600px) {
  .desktop-icon-grid {
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 112px), 1fr));
  }
}
@media (prefers-reduced-motion: reduce) {
  .desktop-icon-tile,
  .desktop-tile-icon {
    transform: none !important;
    transition: none;
  }
}
</style>
