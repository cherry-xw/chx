<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import interact from 'interactjs'
import { useDesktopStore, type DesktopWindowInstance } from '@/stores/desktop'
import { DESKTOP_APP_REGISTRY } from '@/features/desktop/shell/AppRegistry'
import type { WindowRect } from '../windows/WindowController'
import DesktopIcon from './DesktopIcon.vue'
import { openDesktopContextMenu } from './contextMenu'

const props = defineProps<{
  windowItem: DesktopWindowInstance
  focused: boolean
  topOffset: number
  bottomOffset: number
}>()

const emit = defineEmits<{
  focus: [windowId: string]
  minimize: [windowId: string]
  toggleMaximize: [windowId: string]
  close: [windowId: string]
  updateRect: [
    windowId: string,
    rect: { x: number; y: number; width: number; height: number }
  ]
}>()

const frameEl = ref<HTMLElement | null>(null)
const store = useDesktopStore()
const menuOpen = ref(false)
const windowMenuButton = ref<HTMLButtonElement | null>(null)
const terminalSidebarOpen = ref(false)
const geometryMode = ref<'move' | 'resize' | null>(null)
let geometryStart: WindowRect | null = null
let lastFocused: HTMLElement | null = null
let pointerActivation = false
const headerEl = ref<HTMLElement | null>(null)
let interactable: ReturnType<typeof interact> | null = null

const appDef = computed(() => DESKTOP_APP_REGISTRY[props.windowItem.appId])
function closeWindowMenu() {
  menuOpen.value = false
  windowMenuButton.value?.focus({ preventScroll: true })
}
function setTerminalSidebarOpen(open: boolean) {
  if (props.windowItem.appId !== 'terminal' || terminalSidebarOpen.value === open) return
  terminalSidebarOpen.value = open
  if (open) menuOpen.value = false
  else closeWindowMenu()
}
function activatePointer() {
  pointerActivation = true
  emit('focus', props.windowItem.windowId)
  void nextTick(() => { pointerActivation = false })
}
function rememberFocus(event: FocusEvent) {
  if (event.target instanceof HTMLElement) lastFocused = event.target
  emit('focus', props.windowItem.windowId)
}
watch(() => props.focused, async (focused) => {
  if (!focused) { menuOpen.value = false; return }
  await nextTick()
  if (pointerActivation || frameEl.value?.contains(document.activeElement)) return
  const target = lastFocused?.isConnected && lastFocused.getClientRects().length ? lastFocused : frameEl.value
  target?.focus({ preventScroll: true })
}, { flush: 'post', immediate: true })
function startGeometry(mode: 'move' | 'resize') {
  if (props.windowItem.state !== 'normal') return
  geometryStart = { ...props.windowItem.rect }
  geometryMode.value = mode
  menuOpen.value = false
  frameEl.value?.focus()
}
function geometryKey(event: KeyboardEvent) {
  if (!geometryMode.value || event.isComposing || event.defaultPrevented) return
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', 'Escape'].includes(event.key)) return
  event.preventDefault(); event.stopPropagation()
  if (event.key === 'Enter' || event.key === 'Escape') {
    if (event.key === 'Escape' && geometryStart) emit('updateRect', props.windowItem.windowId, geometryStart)
    else store.commitWindowRect(props.windowItem.windowId)
    geometryMode.value = null
    return
  }
  const step = event.shiftKey ? 1 : 10
  const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
  const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
  const rect = props.windowItem.rect
  emit('updateRect', props.windowItem.windowId, geometryMode.value === 'move' ? { ...rect, x: rect.x + dx, y: rect.y + dy } : { ...rect, width: rect.width + dx, height: rect.height + dy })
}

function openTitlebarContextMenu(event: MouseEvent) {
  event.preventDefault()
  event.stopPropagation()
  openDesktopContextMenu({
    x: event.clientX,
    y: event.clientY,
    title: props.windowItem.title,
    items: [
      {
        id: 'win-minimize',
        label: '最小化',
        icon: 'minimize',
        action: () => emit('minimize', props.windowItem.windowId)
      },
      {
        id: 'win-maximize',
        label: props.windowItem.state === 'maximized' ? '还原' : '最大化',
        icon: props.windowItem.state === 'maximized' ? 'restore' : 'maximize',
        dividerAfter: true,
        action: () => emit('toggleMaximize', props.windowItem.windowId)
      },
      {
        id: 'win-snap-left',
        label: '左半屏并排',
        disabled: store.viewport.width <= 768 || store.viewport.width < appDef.value.minWidth * 2,
        disabledReason: '画布宽度不足以并排显示',
        action: () => {
          store.snapWindow(props.windowItem.windowId, 'left')
        }
      },
      {
        id: 'win-snap-right',
        label: '右半屏并排',
        disabled: store.viewport.width <= 768 || store.viewport.width < appDef.value.minWidth * 2,
        disabledReason: '画布宽度不足以并排显示',
        dividerAfter: true,
        action: () => {
          store.snapWindow(props.windowItem.windowId, 'right')
        }
      },
      {
        id: 'win-move',
        label: '键盘移动',
        disabled: props.windowItem.state !== 'normal' || store.viewport.width <= 768,
        action: () => startGeometry('move')
      },
      {
        id: 'win-resize',
        label: '键盘缩放',
        disabled: props.windowItem.state !== 'normal' || store.viewport.width <= 768,
        action: () => startGeometry('resize')
      },
      {
        id: 'win-reset',
        label: '重置窗口布局',
        dividerAfter: true,
        action: () => store.resetWindowRect(props.windowItem.windowId)
      },
      {
        id: 'win-close',
        label: '关闭窗口',
        icon: 'close',
        action: () => emit('close', props.windowItem.windowId)
      }
    ],
    returnFocusEl: frameEl.value
  })
}

const windowStyle = computed(() => {
  if (props.windowItem.state === 'maximized' || store.viewport.width <= 768) {
    return {
      left: '0px',
      top: `${props.topOffset}px`,
      width: '100%',
      height: `calc(100% - ${props.topOffset + props.bottomOffset}px)`,
      zIndex: props.windowItem.zIndex
    }
  }
  const { x, y, width, height } = props.windowItem.rect
  return {
    left: `${x}px`,
    top: `${y}px`,
    width: `${width}px`,
    height: `${height}px`,
    zIndex: props.windowItem.zIndex
  }
})

onMounted(() => {
  if (!frameEl.value || !headerEl.value) return
  interactable = interact(frameEl.value)
    .draggable({
      allowFrom: headerEl.value,
      ignoreFrom: '.window-controls',
      listeners: {
        start: () => {
          emit('focus', props.windowItem.windowId)
        },
        move: (event) => {
          if (props.windowItem.state !== 'normal' || store.viewport.width <= 768) return
          emit('updateRect', props.windowItem.windowId, {
            x: props.windowItem.rect.x + event.dx,
            y: props.windowItem.rect.y + event.dy,
            width: props.windowItem.rect.width,
            height: props.windowItem.rect.height
          })
        },
        end: () => store.commitWindowRect(props.windowItem.windowId)
      }
    })
    .resizable({
      edges: { left: true, right: true, bottom: true, top: false },
      listeners: {
        start: () => {
          emit('focus', props.windowItem.windowId)
        },
        move: (event) => {
          if (props.windowItem.state !== 'normal' || store.viewport.width <= 768) return
          const nextWidth = Math.max(appDef.value.minWidth, event.rect.width)
          const nextHeight = Math.max(appDef.value.minHeight, event.rect.height)
          const nextX = props.windowItem.rect.x + event.deltaRect.left
          const nextY = props.windowItem.rect.y + event.deltaRect.top
          emit('updateRect', props.windowItem.windowId, {
            x: nextX,
            y: nextY,
            width: nextWidth,
            height: nextHeight
          })
        },
        end: () => store.commitWindowRect(props.windowItem.windowId)
      }
    })
})

onBeforeUnmount(() => {
  if (interactable) {
    interactable.unset()
    interactable = null
  }
})
</script>

<template>
  <section
    v-show="windowItem.state !== 'minimized'"
    ref="frameEl"
    class="desktop-window-frame"
    :class="{
      'is-focused': focused,
      'is-maximized': windowItem.state === 'maximized'
    }"
    :style="windowStyle"
    role="dialog"
    tabindex="-1"
    :aria-label="windowItem.title"
    @pointerdown="activatePointer"
    @focusin="rememberFocus"
    @keydown="geometryKey"
    @contextmenu.stop
  >
    <header
      ref="headerEl"
      class="desktop-window-titlebar"
      @dblclick.self="emit('toggleMaximize', windowItem.windowId)"
      @contextmenu="openTitlebarContextMenu"
    >
      <div class="window-title-meta">
        <DesktopIcon class="window-app-icon" :name="windowItem.icon" :size="18" />
        <span class="window-title-text">{{ windowItem.title }}</span>
        <span v-if="windowItem.dirty && windowItem.appId !== 'editor'" class="window-dirty-badge" title="存在未保存修改">
          未保存
        </span>
      </div>
      <div class="window-controls" @keydown.esc="menuOpen && closeWindowMenu()">
        <button ref="windowMenuButton" type="button" class="window-control-btn" :aria-expanded="menuOpen" aria-label="窗口菜单" @click.stop="menuOpen = !menuOpen"><DesktopIcon name="more" :size="16" /></button>
        <div v-if="menuOpen" class="window-menu" aria-label="窗口操作">
          <button v-if="windowItem.appId === 'terminal'" type="button" :aria-pressed="terminalSidebarOpen" @click="setTerminalSidebarOpen(!terminalSidebarOpen)">目录</button>
          <template v-if="store.viewport.width > 768">
          <button type="button" @click="emit('toggleMaximize', windowItem.windowId); menuOpen = false">最大化 / 还原</button>
          <button type="button" :disabled="store.viewport.width < appDef.minWidth * 2" @click="store.snapWindow(windowItem.windowId, 'left'); menuOpen = false">左半屏</button>
          <button type="button" :disabled="store.viewport.width < appDef.minWidth * 2" @click="store.snapWindow(windowItem.windowId, 'right'); menuOpen = false">右半屏</button>
          <button type="button" :disabled="windowItem.state !== 'normal' || store.viewport.width < 768" @click="startGeometry('move')">键盘移动</button>
          <button type="button" :disabled="windowItem.state !== 'normal' || store.viewport.width < 768" @click="startGeometry('resize')">键盘缩放</button>
          <button type="button" @click="store.resetWindowRect(windowItem.windowId); menuOpen = false">重置布局</button>
          </template>
          <button v-else type="button" @click="store.showHome(); menuOpen = false">显示桌面</button>
        </div>
        <button
          type="button"
          class="window-control-btn is-minimize"
          title="最小化"
          aria-label="最小化窗口"
          @click.stop="emit('minimize', windowItem.windowId)"
        >
          <DesktopIcon name="minimize" :size="16" />
        </button>
        <button
          type="button"
          class="window-control-btn is-maximize"
          :title="windowItem.state === 'maximized' ? '还原窗口' : '最大化窗口'"
          :aria-label="windowItem.state === 'maximized' ? '还原窗口' : '最大化窗口'"
          @click.stop="emit('toggleMaximize', windowItem.windowId)"
        >
          <DesktopIcon :name="windowItem.state === 'maximized' ? 'restore' : 'maximize'" :size="14" />
        </button>
        <button
          type="button"
          class="window-control-btn is-close"
          title="关闭窗口"
          aria-label="关闭窗口"
          @click.stop="emit('close', windowItem.windowId)"
        >
          <DesktopIcon name="close" :size="16" />
        </button>
      </div>
    </header>
    <p v-if="geometryMode" role="status">方向键{{ geometryMode === 'move' ? '移动' : '缩放' }} 10px；Shift 为 1px；Enter 确认，Escape 取消。</p>
    <div class="desktop-window-body">
      <slot :terminal-sidebar-open="terminalSidebarOpen" :set-terminal-sidebar-open="setTerminalSidebarOpen" />
    </div>
  </section>
</template>

<style scoped>
.desktop-window-frame {
  position: absolute;
  display: flex;
  flex-direction: column;
  background: var(--desktop-surface);
  color: var(--desktop-text-primary);
  border: 1px solid var(--desktop-border);
  border-radius: 8px;
  box-shadow: var(--color-card-shadow);
  overflow: hidden;
}
.window-menu { position:absolute; right:8px; top:40px; z-index:2; display:flex; flex-direction:column; gap:3px; padding:6px; max-width:calc(100% - 16px); max-height:calc(100% - 48px); overflow:auto; overscroll-behavior:contain; background:var(--desktop-surface); color:var(--desktop-text-primary); border:1px solid var(--desktop-border); border-radius:8px; box-shadow:var(--color-card-shadow); }
.window-menu button { flex-shrink:0; min-height:36px; padding:6px 12px; border:0; border-radius:4px; background:transparent; color:var(--desktop-text-primary); text-align:left; cursor:pointer; }.window-menu button:hover:not(:disabled) { background:var(--color-accent-soft); }.window-menu button:disabled { cursor:not-allowed; color:var(--color-text-muted); }
.window-menu button:focus-visible { outline:2px solid var(--color-border-hover); outline-offset:-2px; background:var(--color-accent-soft); }
@media (pointer: coarse) { .window-menu button { min-height:44px; } }

.desktop-window-frame.is-focused {
  border-color: var(--color-border-hover);
  box-shadow: var(--color-card-shadow);
}

.desktop-window-frame.is-maximized {
  border-radius: 0;
}

@media (max-width: 768px) {
  .desktop-window-frame { border-radius:0; }
  .desktop-window-frame:not(.is-focused) { visibility:hidden; pointer-events:none; }
  .window-controls .is-maximize { display:none; }
}

.desktop-window-titlebar {
  height: 40px;
  padding: 0 0 0 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: var(--desktop-titlebar-bg);
  border-bottom: 1px solid var(--desktop-border);
  cursor: move;
  flex-shrink: 0;
  user-select: none;
  touch-action: none;
}

.desktop-window-frame.is-focused .desktop-window-titlebar {
  background: var(--desktop-chrome);
}

.window-title-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  overflow: hidden;
}

.window-app-icon {
  font-size: 16px;
  flex-shrink: 0;
}

.window-title-text {
  font-size: 13px;
  font-weight: 600;
  color: var(--desktop-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.window-dirty-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--color-accent-soft);
  color: var(--color-text);
  border: 1px solid var(--color-border-hover);
  flex-shrink: 0;
}

.window-controls {
  display: flex;
  align-items: center;
  gap: 0;
  flex-shrink: 0;
}

.window-control-btn {
  width: 42px;
  height: 39px;
  border-radius: 0;
  border: 1px solid transparent;
  background: transparent;
  color: var(--desktop-text-primary);
  font-size: 12px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.window-control-btn:hover {
  background: var(--color-accent-soft);
}

.window-control-btn.is-close:hover {
  background: var(--color-accent);
  color: var(--color-on-accent);
}

.desktop-window-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--desktop-surface);
  user-select: text;
}
@media (pointer:coarse) {
  .desktop-window-titlebar { height:44px; }
  .window-control-btn { width:44px; height:44px; }
  .window-menu { top:44px; }
}
</style>
