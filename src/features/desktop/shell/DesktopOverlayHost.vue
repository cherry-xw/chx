<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElDialog } from 'element-plus'
import { desktopMessageBox as ElMessageBox, desktopModalActive } from './desktopDialogs'
import 'element-plus/es/components/message-box/style/css'
import 'element-plus/es/components/dialog/style/css'
import { useDesktopStore } from '@/stores/desktop'
import { captureDesktopRequestContext, isDesktopRequestContextCurrent } from '@/api/desktop'
import { SlickItem, SlickList } from 'vue-slicksort'
import { type DesktopAppId } from './AppRegistry'
import { isResizableTileId, type DesktopTile, type TileId, type TileSize } from './desktopPreferences'
import { systemGuidance } from './systemGuidance'
import {
  useDesktopContextMenu,
  openDesktopContextMenu,
  closeDesktopContextMenu,
  type DesktopContextMenuItem
} from './contextMenu'
import DesktopSystemControls from './DesktopSystemControls.vue'
import { registerCloseConfirmationHandler } from './requestClose'
import DesktopIcon from './DesktopIcon.vue'
import DesktopUploadPanel from './DesktopUploadPanel.vue'

const store = useDesktopStore()
const router = useRouter()
const center = ref<HTMLElement | null>(null)
const menuEl = ref<HTMLElement | null>(null)
const quickActionsEl = ref<HTMLElement | null>(null)
const movingTileId = ref<TileId | null>(null)
const expandedUnavailableTile = ref<TileId | null>(null)
const sortableTiles = computed({
  get: () => store.tileLayout,
  set: (next: DesktopTile[]) => store.setTileLayoutOrder(next)
})
const contextMenu = useDesktopContextMenu()
const activeSubmenuId = ref<string | null>(null)
const submenuAlignLeft = ref(false)
const submenuAlignDown = ref(false)
const menuStyle = ref({ left: '8px', top: '8px', minWidth: '', maxWidth: '', maxHeight: '' })
let menuObserver: ResizeObserver | null = null

let trigger: HTMLElement | null = null
watch(
  () => store.launcherVisible,
  async (visible) => {
    if (visible) {
      trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
      await nextTick()
      center.value?.querySelector<HTMLButtonElement>('button')?.focus()
    } else {
      movingTileId.value = null
      expandedUnavailableTile.value = null
      const restore = center.value?.contains(document.activeElement)
      await nextTick()
      if (restore && trigger?.isConnected) trigger.focus({ preventScroll: true })
    }
  }
)

async function positionMenu() {
  if (!contextMenu.value.visible) return
  const visible = window.visualViewport
  const leftEdge = (visible?.offsetLeft || 0) + 8
  const topEdge = (visible?.offsetTop || 0) + 8
  const width = visible?.width || store.viewport.width || window.innerWidth || 1280
  const height = visible?.height || store.viewport.height || window.innerHeight || 800
  const availableWidth = Math.max(0, width - 16)
  const rawX = Number.isFinite(contextMenu.value.x) ? contextMenu.value.x : leftEdge
  const rawY = Number.isFinite(contextMenu.value.y) ? contextMenu.value.y : topEdge
  menuStyle.value = {
    ...menuStyle.value,
    left: `${Math.max(leftEdge, rawX)}px`,
    top: `${Math.max(topEdge, rawY)}px`,
    minWidth: `${Math.min(200, availableWidth)}px`,
    maxWidth: `${Math.min(280, availableWidth)}px`,
    maxHeight: `${Math.max(0, height - 16)}px`
  }
  await nextTick()
  if (!contextMenu.value.visible || !menuEl.value) return
  const bounds = menuEl.value.getBoundingClientRect()
  const clampedLeft = Math.max(leftEdge, Math.min(rawX, leftEdge + width - bounds.width - 16))
  const clampedTop = Math.max(topEdge, Math.min(rawY, topEdge + height - bounds.height - 16))
  submenuAlignLeft.value = clampedLeft + bounds.width + 200 > leftEdge + width - 8
  submenuAlignDown.value = clampedTop < topEdge + 180
  menuStyle.value = {
    ...menuStyle.value,
    left: `${clampedLeft}px`,
    top: `${clampedTop}px`
  }
}

watch(
  contextMenu,
  async ({ visible }) => {
    activeSubmenuId.value = null
    if (!visible) return
    if (desktopModalActive.value || store.activeChallenge) {
      closeDesktopContextMenu()
      return
    }
    await nextTick()
    await positionMenu()
    menuEl.value?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
  },
  { immediate: true }
)
watch(() => [store.viewport.width, store.viewport.height], positionMenu)
watch(menuEl, (element) => {
  menuObserver?.disconnect()
  if (element) {
    menuObserver = new ResizeObserver(positionMenu)
    menuObserver.observe(element)
  }
})
watch(() => desktopModalActive.value || !!store.activeChallenge, (active) => {
  if (active) closeDesktopContextMenu()
})

function handleMenuKeydown(event: KeyboardEvent) {
  if (!contextMenu.value.visible || event.isComposing) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeDesktopContextMenu(true)
    return
  }
  const buttons = Array.from(menuEl.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') || [])
  if (!buttons.length) return
  const current = document.activeElement as HTMLButtonElement
  const quickActions = buttons.filter(button => quickActionsEl.value?.contains(button))
  const quickIndex = quickActions.indexOf(current)
  if (quickIndex !== -1 && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
    event.preventDefault()
    const step = event.key === 'ArrowLeft' ? -1 : 1
    quickActions[(quickIndex + step + quickActions.length) % quickActions.length]?.focus()
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    // Treat the icon strip as one row when moving vertically.
    const rows = buttons.filter(button => button === quickActions[0] || !quickActions.includes(button))
    const currentIdx = quickIndex === -1 ? rows.indexOf(current) : 0
    const next = event.key === 'ArrowDown' ? (currentIdx + 1) % rows.length : (currentIdx <= 0 ? rows.length - 1 : currentIdx - 1)
    rows[next]?.focus()
  }
}

async function runMenuItem(item: DesktopContextMenuItem) {
  if (item.disabled) return
  if (item.children?.length) {
    activeSubmenuId.value = activeSubmenuId.value === item.id ? null : item.id
    return
  }
  closeDesktopContextMenu(false)
  await item.action?.()
}

function outside(event: PointerEvent) {
  const target = event.target
  if (contextMenu.value.visible && target instanceof Element && !menuEl.value?.contains(target)) {
    closeDesktopContextMenu(false)
  }
  if (
    store.launcherVisible &&
    target instanceof Element &&
    !center.value?.contains(target) &&
    !menuEl.value?.contains(target) &&
    !target.closest('[aria-controls="desktop-control-center"]')
  ) {
    store.toggleLauncher(false)
  }
}

function handleTileKeydown(event: KeyboardEvent, tileId: TileId, index: number) {
  if (movingTileId.value !== tileId) return
  if (['ArrowLeft', 'ArrowUp'].includes(event.key)) {
    event.preventDefault()
    if (index > 0) store.moveTile(tileId, index - 1)
  } else if (['ArrowRight', 'ArrowDown'].includes(event.key)) {
    event.preventDefault()
    if (index < store.tileLayout.length - 1) store.moveTile(tileId, index + 1)
  } else if (event.key === 'Enter' || event.key === 'Escape') {
    event.preventDefault()
    movingTileId.value = null
  }
}

const labels: Record<TileId, string> = {
  resources: '系统资源',
  audio: '音量',
  wifi: '网络',
  bluetooth: '蓝牙',
  terminal: '终端',
  files: '文件管理器',
  editor: '文本编辑器',
  settings: '系统设置',
  tasks: '任务中心'
}

function isTileUnavailable(id: TileId): boolean {
  if (id === 'settings') return false
  if (!store.isConnected) return true
  if (id === 'wifi') {
    const cap = store.getCapability('network.interfaces')
    return !!cap && cap.state !== 'available' && cap.state !== 'probing'
  }
  if (id === 'bluetooth') {
    const cap = store.getCapability('bluetooth')
    return !!cap && cap.state !== 'available' && cap.state !== 'probing'
  }
  if (id === 'audio') {
    const cap = store.getCapability('audio')
    return !!cap && cap.state !== 'available' && cap.state !== 'probing'
  }
  if (id === 'files' || id === 'editor') {
    const cap = store.getCapability('sftp')
    return !!cap && cap.state !== 'available' && cap.state !== 'probing'
  }
  return false
}

function getTileUnavailableReason(id: TileId): string {
  if (!store.isConnected) return '当前尚未连接 SSH 服务器，连接后可使用此功能。'
  if (id === 'files' || id === 'editor') return '目标机 SFTP 子系统不可用，请检查环境诊断。'
  if (id === 'wifi') return '基础网络信息读取受限，可在环境诊断中查看分项原因；不表示没有网卡。'
  if (id === 'bluetooth' || id === 'audio') {
    const sectionKey = id
    const cap = store.getCapability(sectionKey)
    if (cap) {
      const g = systemGuidance(sectionKey, cap.reasonCode)
      return `${g.title}：${g.steps[0] || cap.reasonCode || '能力受限'}`
    }
  }
  return '目标机对应系统服务或硬件不可用，可打开环境诊断查看详情。'
}

interface TileControlHandle {
  refresh: (manual?: boolean) => Promise<void>
}
const tileControls = ref(new Map<TileId, TileControlHandle>())
function registerTileControl(id: TileId, el: unknown) {
  if (el && typeof el === 'object' && 'refresh' in el) tileControls.value.set(id, el as TileControlHandle)
  else tileControls.value.delete(id)
}

function openTile(id: TileId) {  if (id === 'settings') {
    store.toggleLauncher(false)
    store.openAppWindow('settings')
    return
  }
  if (!store.isConnected || store.closePending || isTileUnavailable(id)) {
    expandedUnavailableTile.value = expandedUnavailableTile.value === id ? null : id
    return
  }
  if (['terminal', 'files', 'editor', 'tasks'].includes(id)) {
    store.toggleLauncher(false)
    store.openAppWindow(id as DesktopAppId)
  }
}

function openTileMenu(event: MouseEvent, tileId: TileId, currentSize: TileSize) {
  event.preventDefault()
  event.stopPropagation()
  const resizable = isResizableTileId(tileId)
  const sizeOptions: { size: TileSize; label: string }[] = [
    { size: '1x1', label: '尺寸：小 (1×1)' },
    { size: '2x1', label: '尺寸：宽 (2×1)' },
    { size: '2x2', label: '尺寸：大 (2×2)' }
  ]
  const sectionActions: DesktopContextMenuItem[] = []
  const openSettingsTab = (tab: string) => {
    store.toggleLauncher(false)
    store.openAppWindow('settings', { initialTab: tab })
  }
  if (tileId === 'resources') {
    sectionActions.push({
      id: `tile-diagnostics-${tileId}`,
      label: '查看诊断',
      disabled: !store.isConnected,
      disabledReason: '未连接 SSH 服务器',
      action: () => {
        store.toggleLauncher(false)
        store.openAppWindow('diagnostics')
      }
    })
  }
  if (tileId === 'audio') {
    sectionActions.push({ id: 'tile-audio-settings', label: '声音设置', action: () => openSettingsTab('audio') })
  }
  if (tileId === 'wifi') {
    sectionActions.push(
      {
        id: 'tile-network-refresh',
        label: '刷新网络信息',
        disabled: !store.isConnected,
        disabledReason: '未连接 SSH 服务器',
        action: () => { void tileControls.value.get(tileId)?.refresh(true) }
      },
      { id: 'tile-network-settings', label: '打开网络设置', action: () => openSettingsTab('network') }
    )
  }
  if (tileId === 'bluetooth') {
    sectionActions.push({ id: 'tile-bluetooth-settings', label: '打开蓝牙设置', action: () => openSettingsTab('bluetooth') })
  }
  const items: DesktopContextMenuItem[] = [
    {
      id: 'open-tile',
      label: resizable ? '查看详情设置' : `打开${labels[tileId]}`,
      disabled: tileId !== 'settings' && !store.isConnected,
      disabledReason: '未连接 SSH 服务器',
      dividerAfter: true,
      action: () => {
        if (['audio', 'wifi', 'bluetooth'].includes(tileId)) {
          store.toggleLauncher(false)
          store.openAppWindow('settings', { initialTab: tileId === 'wifi' ? 'network' : tileId })
        } else if (tileId === 'resources') {
          store.toggleLauncher(false)
          store.openAppWindow('diagnostics')
        } else {
          openTile(tileId)
        }
      }
    },
    ...(resizable
      ? sizeOptions.map((opt, idx) => ({
          id: `resize-${opt.size}`,
          label: opt.label,
          checked: currentSize === opt.size,
          dividerAfter: idx === sizeOptions.length - 1 && sectionActions.length > 0,
          action: () => store.resizeTile(tileId, opt.size)
        }))
      : []),
    ...sectionActions,
    {
      id: 'move-tile',
      label: movingTileId.value === tileId ? '完成键盘移动' : '键盘移动位置',
      action: () => {
        movingTileId.value = movingTileId.value === tileId ? null : tileId
      }
    }
  ]
  const anchor = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  const bounds = event.type === 'click' ? anchor?.getBoundingClientRect() : null
  openDesktopContextMenu({
    x: bounds?.left ?? event.clientX,
    y: bounds?.bottom ?? event.clientY,
    title: labels[tileId],
    items,
    returnFocusEl: event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  })
}

async function handleDisconnect() {
  store.toggleLauncher(false)
  const ok = await store.disconnectCurrentTarget()
  if (ok) await router.push({ name: 'desktop' })
}

const challenge = computed(() => store.activeChallenge)
const challengeValue = ref('')
const challengeError = ref('')
const challengePending = ref(false)
let challengeGeneration = 0
let disposed = false
const challengeInput = computed(() =>
  challenge.value?.kind === 'request-pin-code'
    ? 'pin'
    : challenge.value?.kind === 'request-passkey'
      ? 'passkey'
      : null
)
const challengeCanAccept = computed(() => {
  if (!challenge.value) return false
  if (challengeInput.value === 'pin') return /^[\x20-\x7e]{1,16}$/.test(challengeValue.value)
  if (challengeInput.value === 'passkey') return /^\d{1,6}$/.test(challengeValue.value)
  return [
    'confirm-passkey',
    'request-authorization',
    'authorize-service',
    'display-pin-code',
    'display-passkey'
  ].includes(challenge.value.kind)
})
watch(
  () => [challenge.value, store.configurationIdentity, store.desktopId, store.activeConnection?.connectionId, store.isConnected],
  () => {
    challengeGeneration++
    challengeValue.value = ''
    challengeError.value = ''
    challengePending.value = false
  },
  { flush: 'sync' }
)
async function answerChallenge(decision: 'accept' | 'reject') {
  if (!challenge.value || !store.isConnected || store.closePending || challengePending.value || (decision === 'accept' && !challengeCanAccept.value)) return
  const currentChallenge = challenge.value, generation = challengeGeneration, context = captureDesktopRequestContext()
  const current = () => !disposed && generation === challengeGeneration && challenge.value === currentChallenge && isDesktopRequestContextCurrent(context)
  const value = decision === 'accept' && challengeInput.value ? challengeValue.value : undefined
  challengeValue.value = ''
  challengePending.value = true
  challengeError.value = ''
  try {
    await store.respondToActiveChallenge(decision, value)
  } catch (err) {
    if (current()) challengeError.value = err instanceof Error ? err.message : '无法响应配对请求'
  } finally {
    if (current()) challengePending.value = false
  }
}

onMounted(() => {
  document.addEventListener('pointerdown', outside)
  window.visualViewport?.addEventListener('resize', positionMenu)
  window.visualViewport?.addEventListener('scroll', positionMenu)
  registerCloseConfirmationHandler(async ({ items }) => {
    const context = captureDesktopRequestContext(), identity = store.configurationIdentity, desktopId = store.desktopId
    const current = () => !disposed && identity === store.configurationIdentity && desktopId === store.desktopId && isDesktopRequestContextCurrent(context)
    if (items.some((item) => item.kind === 'active-transfer' || item.kind === 'active-system' || item.kind === 'active-file-write')) {
      await ElMessageBox.alert(
        '存在进行中的传输、文件创建或系统变更。请先等待、取消或在任务中心核对；文件创建提交后不可撤销。',
        '无法关闭',
        { confirmButtonText: '知道了' }
      )
      return { allowed: false, action: 'cancelled' }
    }
    const dirty = items.filter((item) => item.kind === 'dirty-editor')
    const message = items.map((item) => `${item.title}：${item.detail}`).join('\n')
    try {
      await ElMessageBox.confirm(message, '关闭确认', {
        confirmButtonText: dirty.length ? '保存并继续' : '结束并继续',
        cancelButtonText: dirty.length ? '放弃修改并继续' : '取消',
        distinguishCancelAndClose: true,
        showClose: true,
        closeOnClickModal: false
      })
      if (!current()) return { allowed: false, action: 'cancelled' }
      for (const item of dirty) {
        if (!current() || !item.onSaveAndContinue || !(await item.onSaveAndContinue()) || !current())
          return { allowed: false, action: 'cancelled' }
      }
      return { allowed: true, action: dirty.length ? 'saved-and-proceed' : 'proceed' }
    } catch (reason) {
      if (current() && reason === 'cancel' && dirty.length) return { allowed: true, action: 'proceed' }
      return { allowed: false, action: 'cancelled' }
    }
  })
})
onBeforeUnmount(() => {
  disposed = true; challengeGeneration++; challengeValue.value = ''
  menuObserver?.disconnect()
  closeDesktopContextMenu()
  window.visualViewport?.removeEventListener('resize', positionMenu)
  window.visualViewport?.removeEventListener('scroll', positionMenu)
  registerCloseConfirmationHandler(null)
  document.removeEventListener('pointerdown', outside)
})
</script>

<template>
  <DesktopUploadPanel />
  <aside v-if="store.pairingDisplay" class="pairing-display" role="status" aria-live="polite">
    <strong>蓝牙配对：{{ store.pairingDisplay.deviceId }}</strong>
    <p>请在蓝牙设备上输入此代码：<strong>{{ store.pairingDisplay.displayValue }}</strong></p>
    <p v-if="store.pairingDisplay.entered != null">已输入 {{ store.pairingDisplay.entered }} 位</p>
  </aside>

  <ElDialog
    :model-value="!!challenge && !desktopModalActive"
    title="蓝牙配对请求"
    :show-close="false"
    :close-on-click-modal="false"
    :close-on-press-escape="false"
    append-to-body
    :z-index="25000"
  >
    <template v-if="challenge">
      <p>设备：{{ challenge.deviceId }}</p>
      <p v-if="challenge.displayValue">
        请核对设备上显示的代码：<strong>{{ challenge.displayValue }}</strong>
      </p>
      <p v-if="challenge.serviceUuid">请求访问服务：{{ challenge.serviceUuid }}</p>
      <label v-if="challengeInput">
        {{ challengeInput === 'pin' ? '输入 PIN（1–16 个字符）' : '输入数字配对码（最多 6 位）' }}
        <input
          v-model="challengeValue"
          :inputmode="challengeInput === 'passkey' ? 'numeric' : 'text'"
          :maxlength="challengeInput === 'pin' ? 16 : 6"
          autocomplete="off"
        />
      </label>
      <p v-if="!challengeInput && !challengeCanAccept" role="alert">
        不支持此配对请求类型，不能接受。
      </p>
      <p v-if="challengeError" role="alert">{{ challengeError }}</p>
      <p>确认前请核对设备身份；请求会在超时后失效。</p>
    </template>
    <template #footer>
      <button type="button" :disabled="challengePending" @click="answerChallenge('reject')">拒绝</button>
      <button
        type="button"
        :disabled="challengePending || !challengeCanAccept"
        @click="answerChallenge('accept')"
      >
        确认
      </button>
    </template>
  </ElDialog>

  <section
    v-if="store.launcherVisible"
    id="desktop-control-center"
    ref="center"
    class="control-center"
    :inert="desktopModalActive || !!challenge"
    aria-label="开始菜单"
    @keydown.esc="movingTileId = null; store.toggleLauncher(false)"
    @contextmenu.prevent
  >
    <header class="session-header">
      <div class="session-meta">
        <span class="center-brand">
          <DesktopIcon name="start" :size="20" />
          <h2>SSH 桌面</h2>
        </span>
        <p class="center-target">
          <DesktopIcon name="monitor" :size="14" />
          <span>
            {{
              store.activeConnection
                ? `${store.activeConnection.target.username}@${store.activeConnection.target.host}:${store.activeConnection.target.port}`
                : '尚未连接服务器'
            }}
          </span>
          <span class="session-badge">{{ store.authMode === 'account' ? '账号会话' : '访客会话' }}</span>
        </p>
      </div>
      <div class="session-actions">
        <button
          v-if="store.isConnected"
          type="button"
          class="disconnect-btn"
          :disabled="store.closePending"
          @click="handleDisconnect"
        >
          断开连接
        </button>
        <button
          v-else
          type="button"
          @click="store.toggleLauncher(false); router.push({ name: 'desktop' })"
        >
          连接服务器
        </button>
      </div>
    </header>

    <p v-if="movingTileId" class="move-hint" role="status">
      正在移动「{{ labels[movingTileId] }}」：使用方向键调整顺序，Enter 或 Escape 完成。
    </p>

    <SlickList
      v-model:list="sortableTiles"
      tag="div"
      class="tiles"
      axis="xy"
      :distance="6"
      append-to="#desktop-control-center"
      helper-class="desktop-tile-sort-helper"
    >
      <SlickItem
        v-for="(tile, index) in sortableTiles"
        :key="tile.id"
        :index="index"
        tag="article"
        class="tile"
        :class="[
          `size-${isResizableTileId(tile.id) ? tile.size : '1x1'}`,
          {
            'is-app-tile': !isResizableTileId(tile.id),
            'is-unavailable': isTileUnavailable(tile.id),
            'is-moving': movingTileId === tile.id
          }
        ]"
        tabindex="0"
        @contextmenu="openTileMenu($event, tile.id, tile.size)"
        @keydown="handleTileKeydown($event, tile.id, index)"
      >
        <template v-if="isResizableTileId(tile.id)">
          <div class="tile-header">
            <h3 :title="isTileUnavailable(tile.id) ? getTileUnavailableReason(tile.id) : undefined">
              <DesktopIcon :name="tile.id" :size="16" />
              <span>{{ labels[tile.id] }}</span>
              <span
                v-if="isTileUnavailable(tile.id)"
                class="tile-status-dot"
                :class="{ 'is-offline': !store.isConnected }"
                role="button"
                tabindex="0"
                :title="getTileUnavailableReason(tile.id)"
                :aria-label="`${labels[tile.id]}状态：${getTileUnavailableReason(tile.id)}`"
                @click.stop="expandedUnavailableTile = expandedUnavailableTile === tile.id ? null : tile.id"
                @keydown.enter.stop.prevent="expandedUnavailableTile = expandedUnavailableTile === tile.id ? null : tile.id"
              />
            </h3>
            <button
              type="button"
              class="tile-more-btn"
              :aria-label="`${labels[tile.id]}更多选项`"
              title="调整磁贴尺寸或位置"
              @click.stop="openTileMenu($event, tile.id, tile.size)"
            >
              <DesktopIcon name="more" :size="14" />
            </button>
          </div>

          <DesktopSystemControls
            :ref="(el) => registerTileControl(tile.id, el)"
            :section="tile.id"
            :size="tile.size"
            tile
          />

          <p v-if="expandedUnavailableTile === tile.id && isTileUnavailable(tile.id)" class="tile-reason-pop" role="status">
            {{ getTileUnavailableReason(tile.id) }}
          </p>
        </template>

        <template v-else>
          <button
            class="tile-app-open"
            type="button"
            :title="isTileUnavailable(tile.id) ? getTileUnavailableReason(tile.id) : labels[tile.id]"
            @click="openTile(tile.id)"
          >
            <span class="tile-app-icon">
              <DesktopIcon :name="tile.id" :size="28" />
            </span>
            <span class="tile-app-label-row">
              <span class="tile-app-label">{{ labels[tile.id] }}</span>
              <span
                v-if="isTileUnavailable(tile.id)"
                class="tile-status-dot"
                :class="{ 'is-offline': !store.isConnected }"
                :title="getTileUnavailableReason(tile.id)"
                aria-hidden="true"
              />
            </span>
          </button>
          <p v-if="expandedUnavailableTile === tile.id && isTileUnavailable(tile.id)" class="tile-reason-pop" role="status">
            {{ getTileUnavailableReason(tile.id) }}
          </p>
        </template>
      </SlickItem>
    </SlickList>
  </section>

  <div
    v-if="contextMenu.visible"
    ref="menuEl"
    class="desktop-context-menu"
    :class="{ 'has-open-submenu': !!activeSubmenuId }"
    :style="menuStyle"
    role="menu"
    :aria-label="contextMenu.title || '上下文菜单'"
    @keydown="handleMenuKeydown"
    @contextmenu.prevent
  >
    <div v-if="contextMenu.title" class="context-menu-title">{{ contextMenu.title }}</div>
    <template v-if="contextMenu.quickActions?.length">
      <div
        ref="quickActionsEl"
        class="context-menu-quick-actions"
        role="group"
        aria-label="常用文件操作"
        @mouseenter="activeSubmenuId = null"
      >
        <button
          v-for="item in contextMenu.quickActions"
          :key="item.id"
          type="button"
          role="menuitem"
          class="context-menu-item context-menu-quick-action"
          :class="{ 'is-danger': item.danger }"
          :disabled="item.disabled"
          :aria-label="item.label"
          :aria-description="item.disabled ? item.disabledReason : undefined"
          :title="item.disabled && item.disabledReason ? `${item.label}：${item.disabledReason}` : item.label"
          @click="runMenuItem(item)"
        ><DesktopIcon :name="item.icon" :size="18" /></button>
      </div>
      <div v-if="contextMenu.items.length" class="context-menu-divider" role="separator" />
    </template>
    <template v-for="item in contextMenu.items" :key="item.id">
      <div
        class="context-menu-item-wrap"
        @mouseenter="activeSubmenuId = item.children?.length ? item.id : null"
      >
        <button
          type="button"
          role="menuitem"
          class="context-menu-item"
          :class="{ 'is-danger': item.danger, 'is-checked': item.checked, 'has-submenu': !!item.children?.length }"
          :disabled="item.disabled"
          :aria-haspopup="item.children?.length ? 'menu' : undefined"
          :aria-expanded="item.children?.length ? activeSubmenuId === item.id : undefined"
          :title="item.disabled ? item.disabledReason : undefined"
          @click="runMenuItem(item)"
        >
          <span class="menu-check">
            <DesktopIcon v-if="item.checked" name="check" :size="14" />
            <DesktopIcon v-else-if="item.icon" :name="item.icon" :size="14" />
          </span>
          <span class="menu-label">{{ item.label }}</span>
          <span v-if="item.children?.length" class="menu-submenu-arrow" aria-hidden="true">
            <DesktopIcon name="chevron" :size="14" />
          </span>
          <span v-else-if="item.shortcut" class="menu-shortcut">{{ item.shortcut }}</span>
        </button>

        <div
          v-if="item.children?.length && activeSubmenuId === item.id"
          class="desktop-context-submenu"
          :class="{ 'is-align-left': submenuAlignLeft, 'is-align-down': submenuAlignDown }"
          role="menu"
          :aria-label="item.label"
        >
          <template v-for="sub in item.children" :key="sub.id">
            <button
              type="button"
              role="menuitem"
              class="context-menu-item"
              :class="{ 'is-danger': sub.danger, 'is-checked': sub.checked }"
              :disabled="sub.disabled"
              :title="sub.disabled ? sub.disabledReason : undefined"
              @click="runMenuItem(sub)"
            >
              <span class="menu-check">
                <DesktopIcon v-if="sub.checked" name="check" :size="14" />
                <DesktopIcon v-else-if="sub.icon" :name="sub.icon" :size="14" />
              </span>
              <span class="menu-label">{{ sub.label }}</span>
              <span v-if="sub.shortcut" class="menu-shortcut">{{ sub.shortcut }}</span>
            </button>
            <div v-if="sub.dividerAfter" class="context-menu-divider" role="separator" />
          </template>
        </div>
      </div>
      <div v-if="item.dividerAfter" class="context-menu-divider" role="separator" />
    </template>
  </div>

</template>

<style scoped>
.control-center {
  position: fixed;
  z-index: 10000;
  bottom: calc(var(--desktop-bottom, 56px) + 8px);
  left: max(8px, env(safe-area-inset-left));
  width: min(640px, calc(var(--desktop-viewport-width, 100vw) - max(8px, env(safe-area-inset-left)) - max(8px, env(safe-area-inset-right))));
  max-height: max(0px, min(680px, calc(var(--desktop-viewport-height, 100dvh) - var(--desktop-top, 0px) - var(--desktop-bottom, 56px) - 16px)));
  background: var(--desktop-surface, var(--color-surface));
  color: var(--desktop-text-primary, var(--color-text));
  border: 1px solid var(--desktop-border, var(--color-border));
  box-shadow: var(--color-card-shadow);
  padding: 16px;
  overflow: auto;
  overscroll-behavior: contain;
  border-radius: 12px;
  user-select: none;
  -webkit-user-select: none;
}

.pairing-display {
  position: absolute;
  z-index: 10001;
  top: 16px;
  right: 12px;
  max-width: min(360px, calc(100% - 24px));
  padding: 12px;
  background: var(--desktop-surface);
  color: var(--desktop-text-primary);
  border: 1px solid var(--desktop-border);
  border-radius: 8px;
}

.session-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  padding-bottom: 12px;
  margin-bottom: 16px;
  border-bottom: 1px solid var(--desktop-border);
}

.session-meta {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.center-brand {
  display: flex;
  align-items: center;
  gap: 8px;
}

.center-brand h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--color-heading);
}

.center-target {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  margin: 0;
  font-size: 12px;
  color: var(--color-text-secondary);
  overflow-wrap: anywhere;
}

.session-badge {
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--color-background-mute);
  color: var(--color-text-secondary);
  font-size: 11px;
}

.session-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.control-center button {
  min-height: 36px;
  padding: 6px 10px;
  border: 0;
  border-color: transparent;
  border-radius: 4px;
  background: var(--color-surface);
  color: var(--desktop-text-primary);
  font-size: 12px;
  cursor: pointer;
}

.control-center button:hover:not(:disabled) {
  background: var(--color-accent-soft);
}

.control-center button.disconnect-btn {
  color: var(--color-state-danger-fg);
  border: 1px solid color-mix(in srgb, var(--color-state-danger-fg) 45%, transparent);
}

.control-center button.disconnect-btn:hover:not(:disabled) {
  background: color-mix(in srgb, var(--color-state-danger-fg) 12%, transparent);
  color: var(--color-state-danger-fg);
}

.control-center :is(button, input, article):focus-visible {
  outline: 2px solid var(--color-border-hover);
  outline-offset: -2px;
}

.control-center button:disabled {
  cursor: not-allowed;
  color: var(--color-text-muted);
}

.move-hint {
  margin: 0 0 12px;
  padding: 8px 12px;
  border-radius: 4px;
  background: var(--color-accent-soft);
  color: var(--color-text);
  font-size: 12px;
}

.tiles {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  grid-auto-rows: 112px;
  gap: 12px;
}

.tile {
  position: relative;
  min-width: 0;
  display: flex;
  flex-direction: column;
  border: 0;
  border-color: transparent;
  border-radius: 8px;
  padding: 12px;
  background: var(--color-background-soft);
  cursor: grab;
  user-select: none;
  -webkit-user-select: none;
  overflow: hidden;
}

:global(.desktop-tile-sort-helper),
:global(.desktop-bar-sort-helper) {
  z-index: 10020 !important;
  user-select: none !important;
  -webkit-user-select: none !important;
  pointer-events: none;
  cursor: grabbing !important;
  box-shadow: var(--color-card-shadow);
}

.tile.is-app-tile {
  padding: 6px;
}

.tile.is-unavailable {
  background: var(--color-background-mute);
}

.tile.is-moving {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

.tile-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: 8px;
}

.tile-header h3 {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--color-heading);
  min-width: 0;
}

.tile-header h3 span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tile-status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--color-state-warning-fg);
  cursor: pointer;
}

.tile-status-dot.is-offline {
  background: var(--color-text-muted);
}

.tile-more-btn {
  min-height: 28px !important;
  width: 28px;
  padding: 0 !important;
  display: grid;
  place-items: center;
  border: 0 !important;
  border-color: transparent !important;
  background: transparent !important;
}

.size-2x1,
.size-2x2 {
  grid-column: span 2;
}

.size-2x2 {
  grid-row: span 2;
}

.control-center .tile-app-open {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 8px;
  justify-content: center;
  align-items: center;
  width: 100%;
  min-height: 88px;
  padding: 8px;
  border: 0;
  border-color: transparent;
  background: transparent;
  font-size: 13px;
  font-weight: 500;
}

.tile-app-icon {
  color: var(--color-accent);
  flex-shrink: 0;
}

.tile.is-unavailable .tile-app-icon {
  color: var(--color-text-muted);
}

.tile-app-label-row {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
}

.tile-app-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tile-reason-pop {
  margin: 4px 0 0;
  padding: 6px 8px;
  border-radius: 4px;
  background: var(--color-surface);
  border: 0;
  font-size: 11px;
  color: var(--color-text-secondary);
  line-height: 1.4;
}

.desktop-context-menu {
  position: fixed;
  z-index: 20000;
  width: max-content;
  min-width: min(200px, calc(var(--desktop-viewport-width, 100vw) - 16px));
  max-width: min(280px, calc(var(--desktop-viewport-width, 100vw) - 16px));
  max-height: calc(var(--desktop-viewport-height, 100dvh) - 16px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 6px;
  background: var(--desktop-surface, var(--color-surface));
  color: var(--desktop-text-primary, var(--color-text));
  border: 1px solid var(--desktop-border, var(--color-border));
  border-radius: 8px;
  box-shadow: var(--color-card-shadow);
  display: flex;
  flex-direction: column;
  gap: 2px;
  user-select: none;
  -webkit-user-select: none;
}

.desktop-context-menu.has-open-submenu {
  overflow: visible;
}

.context-menu-item-wrap {
  position: relative;
  display: flex;
  flex-direction: column;
}

.desktop-context-submenu {
  position: absolute;
  bottom: -6px;
  top: auto;
  left: calc(100% + 4px);
  z-index: 20001;
  width: max-content;
  min-width: 168px;
  max-width: min(260px, calc(var(--desktop-viewport-width, 100vw) - 16px));
  max-height: min(320px, calc(var(--desktop-viewport-height, 100dvh) - 24px));
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 6px;
  background: var(--desktop-surface, var(--color-surface));
  color: var(--desktop-text-primary, var(--color-text));
  border: 1px solid var(--desktop-border, var(--color-border));
  border-radius: 8px;
  box-shadow: var(--color-card-shadow);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.desktop-context-submenu.is-align-down {
  top: -6px;
  bottom: auto;
}

.desktop-context-submenu.is-align-left {
  left: auto;
  right: calc(100% + 4px);
}

.menu-submenu-arrow {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-left: 8px;
  flex-shrink: 0;
  color: var(--color-text-muted);
  transform: rotate(-90deg);
}

.context-menu-title {
  flex-shrink: 0;
  min-width: 0;
  padding: 4px 10px 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--color-text-muted);
  border-bottom: 1px solid var(--desktop-border);
  margin-bottom: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.context-menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
  min-height: 34px;
  flex-shrink: 0;
  padding: 6px 10px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--desktop-text-primary, var(--color-text));
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.context-menu-item:hover:not(:disabled),
.context-menu-item:focus-visible {
  background: var(--color-accent-soft);
  color: var(--color-text);
}

.context-menu-item:disabled {
  cursor: not-allowed;
  color: var(--color-text-muted);
  opacity: 0.55;
}

.context-menu-quick-actions {
  --quick-action-size: 34px;
  display: flex;
  flex-shrink: 0;
  justify-content: space-between;
  gap: 2px;
  overflow-x: auto;
  overscroll-behavior-inline: contain;
}

.context-menu-quick-action {
  justify-content: center;
  width: var(--quick-action-size);
  min-height: var(--quick-action-size);
  padding: 0;
  outline-offset: -2px;
}

.context-menu-quick-action.is-danger:hover:not(:disabled) {
  background: var(--color-state-danger-bg);
  color: var(--color-state-danger-fg);
}

.menu-check {
  width: 16px;
  height: 16px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  color: var(--color-accent);
}

.menu-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.menu-shortcut {
  font-size: 11px;
  color: var(--color-text-muted);
  margin-left: 8px;
  flex-shrink: 0;
  max-width: 40%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.context-menu-divider {
  height: 1px;
  flex-shrink: 0;
  background: var(--desktop-border);
  margin: 4px 0;
}

@media (max-width: 600px) {
  .control-center {
    padding: 12px;
  }
  .tiles {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }
}

@media (max-width: 360px) {
  .tiles { grid-template-columns: minmax(0, 1fr); }
  .size-2x1, .size-2x2 { grid-column: span 1; }
}

@media (pointer: coarse) {
  .context-menu-item { min-height: 44px; }
  .context-menu-quick-actions { --quick-action-size: 44px; }
}
</style>
