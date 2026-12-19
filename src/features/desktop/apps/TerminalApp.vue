<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { desktopMessageBox as ElMessageBox, desktopModalActive } from '../shell/desktopDialogs'
import 'element-plus/es/components/message-box/style/css'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { captureDesktopRequestContext, isDesktopRequestContextCurrent, closeTerminalSession, createTerminalSession, getConnectionCapabilities } from '@/api/desktop'
import { sharedDesktopRuntime, type DesktopServerEventFrame } from '@/features/desktop/runtime/DesktopRuntime'
import { useDesktopStore } from '@/stores/desktop'
import { TerminalOutputTracker } from '@/features/desktop/runtime/TerminalOutputTracker'
import { openDesktopContextMenu } from '../shell/contextMenu'
import TerminalSidebar from './TerminalSidebar.vue'
import { directoryCommand, directoryReply, terminalDirectoryOsc } from './terminalDirectory'

const props = defineProps<{ windowId: string; path?: string; sidebarOpen?: boolean }>()
const emit = defineEmits<{ 'update:sidebarOpen': [open: boolean] }>()
const store = useDesktopStore()
const container = ref<HTMLElement | null>(null)
const appEl = ref<HTMLElement | null>(null)
const sidebarMounted = ref(!!props.sidebarOpen)
const sidebarWidth = ref(260)
const cwd = ref('')
const readingDirectory = ref(false)
const directoryReadError = ref('')
let directoryProbe: { nonce: string; timer: ReturnType<typeof setTimeout> } | null = null
let widthDrag: { pointer: number; x: number; width: number } | null = null
let shellLinePossiblyEdited = false
const searchInputEl = ref<HTMLInputElement | null>(null)
const error = ref('')
const state = ref('创建中')
function notifyError(message: string) {
  error.value = message
  void ElMessageBox.alert(message, '终端提示', { closeOnClickModal: false }).catch(() => {})
}
const search = ref('')
const searchVisible = ref(false)
const connectionId = store.activeConnection?.connectionId
const desktopId = store.desktopId
const configurationIdentity = store.configurationIdentity
const context = captureDesktopRequestContext()
function ownsSession() {
  return !disposed && store.configurationIdentity === configurationIdentity && store.desktopId === desktopId &&
    store.activeConnection?.connectionId === connectionId && isDesktopRequestContextCurrent(context)
}
const canInput = computed(
  () =>
    state.value === '就绪' &&
    store.isConnected &&
    ownsSession() &&
    !store.closePending &&
    !desktopModalActive.value
)
const output = new TerminalOutputTracker()
let resizeFrame = 0
let pastePending = false
let term: Terminal | null = null
let fit: FitAddon | null = null
let observer: ResizeObserver | null = null
let unsubscribe: (() => void) | null = null
let terminalId = ''
let disposed = false
const pending: DesktopServerEventFrame[] = []
let pendingBytes = 0
let pendingOverflow = false
let creatingSession = false
let initialPathSent = false

function finishDirectoryRead(reason = '') {
  if (directoryProbe) clearTimeout(directoryProbe.timer)
  directoryProbe = null
  readingDirectory.value = false
  directoryReadError.value = reason
}

function readDirectory() {
  if (!connectionId || !terminalId || !term || !canInput.value || pastePending || directoryProbe) return
  if (term.buffer?.active?.type === 'alternate' || shellLinePossiblyEdited) {
    directoryReadError.value = '请回到空白命令提示符后读取目录。'
    return
  }
  try {
    const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
    directoryReadError.value = ''
    readingDirectory.value = true
    directoryProbe = { nonce, timer: setTimeout(() => finishDirectoryRead('没有收到路径。请在当前 SSH 目标的空白命令提示符下重试。'), 5000) }
    sharedDesktopRuntime.sendTerminalInput(connectionId, terminalId, directoryCommand(nonce))
  } catch (error) {
    finishDirectoryRead(error instanceof Error ? error.message : '读取命令未发送')
  }
}

function receiveDirectory(data: string) {
  if (!directoryProbe || !canInput.value) return true
  try {
    const path = directoryReply(data, directoryProbe.nonce)
    if (path !== null) {
      cwd.value = path
      finishDirectoryRead()
    }
  } catch (error) {
    finishDirectoryRead(error instanceof Error ? error.message : '无法读取终端目录')
  }
  return true
}

function toggleSidebar() {
  emit('update:sidebarOpen', !props.sidebarOpen)
}

watch(() => props.sidebarOpen, (open) => {
  if (open) {
    sidebarMounted.value = true
    void nextTick(() => {
      if (props.sidebarOpen) appEl.value?.querySelector?.<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true })
    })
  }
  else if (directoryProbe) finishDirectoryRead()
})

function setWidth(width: number) {
  const available = appEl.value?.clientWidth || 800
  const max = Math.min(540, available >= 520 ? available - 220 : available - 42)
  sidebarWidth.value = Math.max(170, Math.min(max, width))
}
function startWidthDrag(event: PointerEvent) {
  if (event.button !== 0) return
  event.preventDefault()
  const target = event.currentTarget as HTMLElement
  widthDrag = { pointer: event.pointerId, x: event.clientX, width: target.parentElement?.clientWidth || sidebarWidth.value }
  target.setPointerCapture(event.pointerId)
}
function moveWidthDrag(event: PointerEvent) {
  if (widthDrag?.pointer === event.pointerId) setWidth(widthDrag.width + event.clientX - widthDrag.x)
}
function stopWidthDrag() { widthDrag = null }
function widthKeys(event: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
  event.preventDefault()
  setWidth(((event.currentTarget as HTMLElement).parentElement?.clientWidth || sidebarWidth.value) + (event.key === 'ArrowLeft' ? -16 : 16))
}

function sendInitialPathIfNeeded() {
  if (initialPathSent || !props.path || !ownsSession() || !connectionId || !terminalId || state.value !== '就绪' || !store.isConnected || store.closePending) return
  initialPathSent = true
  const escaped = `'${props.path.replace(/'/g, `'\\''`)}'`
  try {
    sharedDesktopRuntime.sendTerminalInput(connectionId, terminalId, `cd -- ${escaped}\r`)
  } catch {
    // ignore initial cd failure
  }
}

watch(
  canInput,
  (enabled) => {
    if (term) term.options.disableStdin = !enabled
    if (!enabled && directoryProbe) finishDirectoryRead('终端不再可用，未更新目录。')
  },
  { flush: 'sync' }
)

watch(
  () => store.terminalFontSize,
  (nextSize) => {
    if (term && Number.isFinite(nextSize)) {
      term.options.fontSize = nextSize
      resize()
    }
  }
)

function receive(frame: DesktopServerEventFrame) {
  if (!ownsSession()) return
  if (frame.connectionId !== connectionId) return
  if (!terminalId) {
    if (frame.type.startsWith('terminal.') || frame.type === 'error') {
      pendingBytes +=
        typeof frame.payload.dataBase64 === 'string' ? frame.payload.dataBase64.length : 0
      if (pending.length >= 512 || pendingBytes > 3 * 1024 * 1024) {
        pendingOverflow = true
        pending.length = 0
      }
      if (!pendingOverflow) pending.push(frame)
    }
    return
  }
  if (frame.terminalId !== terminalId) return
  if (
    frame.type === 'terminal.output' &&
    typeof frame.payload.dataBase64 === 'string' &&
    term
  ) {
    const seq = Number(frame.payload.outputSeq)
    const connId = frame.connectionId!
    try {
      const bytes = Uint8Array.from(atob(frame.payload.dataBase64), (char) => char.charCodeAt(0))
      const cumulative = output.accept(seq, bytes.length)
      term.write(bytes, () => {
        if (ownsSession()) sharedDesktopRuntime.sendTerminalAck(connId, terminalId, seq, cumulative)
      })
    } catch (err) {
      state.value = '输出不完整'
      notifyError((err as Error).message)
    }
  } else if (frame.type === 'terminal.error' || frame.type === 'error') {
    let msg = String(frame.payload.message || '终端发生错误')
    if (
      frame.payload.code === 'INPUT_BACKPRESSURE_LIMIT' ||
      frame.payload.code === 'LIMIT_EXCEEDED'
    )
      msg += '；本次输入未发送，请检查 shell 状态后手动重新输入。'
    notifyError(msg)
    if (frame.payload.code === 'SEQUENCE_MISMATCH') state.value = '输入序号错误，请新建终端'
    if (
      ['BACKPRESSURE_LIMIT', 'PTY_UNAVAILABLE', 'TERMINAL_IO_ERROR'].includes(
        String(frame.payload.code)
      )
    )
      state.value = '终端不可用，请新建终端'
  } else if (frame.type === 'terminal.exit') {
    state.value = '已退出'
    term?.writeln(`\r\n[终端已退出：${frame.payload.exitCode ?? frame.payload.signal ?? '未知'}]`)
  } else if (frame.type === 'terminal.ready') {
    if (state.value === '创建中') {
      state.value = '就绪'
      sendInitialPathIfNeeded()
      resize()
    }
  }
}

function resize() {
  cancelAnimationFrame(resizeFrame)
  resizeFrame = requestAnimationFrame(fitVisible)
}
function fitVisible() {
  if (
    !container.value ||
    !container.value.clientWidth ||
    !container.value.clientHeight ||
    !term ||
    !fit
  )
    return
  fit.fit()
  if (terminalId && connectionId && ownsSession() && store.isConnected && !store.closePending)
    sharedDesktopRuntime.sendTerminalResize(connectionId, terminalId, term.cols, term.rows)
  else if (!creatingSession && state.value === '创建中') void startSession()
}

async function startSession() {
  if (
    !ownsSession() ||
    !term ||
    !desktopId ||
    !connectionId ||
    !store.isConnected || store.closePending ||
    creatingSession
  )
    return
  creatingSession = true
  try {
    const created = await createTerminalSession(desktopId, connectionId, {
      cols: term.cols,
      rows: term.rows
    }, context)
    terminalId = created.terminalId
    if (!ownsSession() || pendingOverflow) {
      await closeTerminalSession(desktopId, connectionId, terminalId, context)
      if (ownsSession() && pendingOverflow) {
        state.value = '输出不完整'
        notifyError('终端创建期间输出超过缓冲上限，请新建终端。')
      }
      return
    }
    store.setWindowTerminal(props.windowId, terminalId)
    store.registerTerminal(created)
    state.value =
      created.state === 'ready'
        ? '就绪'
        : created.state === 'creating'
          ? '创建中'
          : created.state === 'exited' || created.state === 'closed'
            ? '已退出'
            : '终端不可用，请新建终端'
    pending.splice(0).forEach(receive)
    sendInitialPathIfNeeded()
    resize()
  } catch (err) {
    if (ownsSession()) {
      state.value = '创建失败'
      notifyError(err instanceof Error ? err.message : '创建终端失败')
    }
  } finally {
    pending.length = 0
    pendingBytes = 0
  }
}

const touchKeys = [
  ['Esc', '\x1b'], ['Tab', '\t'], ['Ctrl+C', '\x03'], ['←', '\x1b[D'],
  ['↑', '\x1b[A'], ['↓', '\x1b[B'], ['→', '\x1b[C'], ['回车', '\r']
] as const

async function sendInput(connId: string, data: string) {
  if (!ownsSession() || !canInput.value || !terminalId || pastePending) return
  if (data.length > 1 && /[\r\n]/.test(data)) {
    pastePending = true
    try {
      await ElMessageBox.confirm(
        `即将粘贴 ${data.split(/\r\n|\r|\n/).length} 行，可能执行命令：\n${data.slice(0, 300)}`,
        '确认多行粘贴',
        { closeOnClickModal: false }
      )
    } catch {
      return
    } finally {
      pastePending = false
    }
  }
  if (ownsSession() && canInput.value) {
    try {
      sharedDesktopRuntime.sendTerminalInput(connId, terminalId, data)
      // Gate the probe on locally observed edits, without claiming to detect a remote prompt.
      const boundary = Math.max(data.lastIndexOf('\r'), data.lastIndexOf('\n'), data.lastIndexOf('\x03'))
      shellLinePossiblyEdited = boundary < data.length - 1
    } catch (err) {
      notifyError(err instanceof Error ? err.message : '本次输入未发送')
    }
  }
}

async function clipboard(action: 'copy' | 'paste') {
  if (action === 'paste' && (!ownsSession() || !canInput.value)) return
  try {
    if (action === 'copy') {
      const selected = term?.getSelection?.() || ''
      if (selected) await navigator.clipboard.writeText(selected)
    } else {
      const text = await navigator.clipboard.readText()
      if (text && connectionId) await sendInput(connectionId, text)
    }
  } catch {
    if (action === 'copy' || ownsSession()) notifyError('剪贴板不可用。请选中文本后使用系统复制/粘贴快捷键。')
  }
}

async function openSearchBar() {
  searchVisible.value = true
  await nextTick()
  searchInputEl.value?.focus()
  searchInputEl.value?.select()
}

function closeSearchBar() {
  searchVisible.value = false
  term?.focus?.()
}

function find() {
  if (!term || !search.value) return
  const buffer = term.buffer?.active
  if (!buffer) return
  const start = term.hasSelection?.() ? (term.getSelectionPosition?.()?.end.y ?? -1) + 1 : 0
  for (let offset = 0; offset < buffer.length; offset++) {
    const row = (start + offset) % buffer.length
    const line = buffer.getLine(row)
    if (!line) continue
    let text = ''
    const columns: number[] = []
    for (let col = 0; col < line.length; col++) {
      const cell = line.getCell(col)
      if (!cell || cell.getWidth() === 0) continue
      const chars = cell.getChars() || ' '
      for (let i = 0; i < chars.length; i++) columns.push(col)
      text += chars
    }
    const index = text.indexOf(search.value)
    if (index >= 0) {
      const first = columns[index]
      const last = columns[index + search.value.length - 1]
      term.select(first, row, last - first + (line.getCell(last)?.getWidth() || 1))
      term.scrollToLine(row)
      return
    }
  }
  notifyError('当前保留的终端缓冲中没有匹配项。')
}

function handleTerminalKeydown(event: KeyboardEvent) {
  if (event.isComposing) return
  const isMod = event.ctrlKey || event.metaKey
  const key = event.key.toLowerCase()

  if (isMod && !event.altKey && key === 'f') {
    event.preventDefault()
    event.stopPropagation()
    void openSearchBar()
    return
  }

  if (event.key === 'Escape' && searchVisible.value) {
    event.preventDefault()
    event.stopPropagation()
    closeSearchBar()
    return
  }

  if (isMod && !event.altKey && !event.shiftKey && key === 'c') {
    if (term?.hasSelection?.()) {
      event.preventDefault()
      event.stopPropagation()
      void clipboard('copy')
    }
    return
  }

  if (isMod && !event.altKey && key === 'v') {
    event.preventDefault()
    event.stopPropagation()
    void clipboard('paste')
  }
}

function openTerminalContextMenu(event: MouseEvent) {
  event.preventDefault()
  event.stopPropagation()
  const hasSel = Boolean(term?.hasSelection?.())
  openDesktopContextMenu({
    x: event.clientX,
    y: event.clientY,
    title: '终端',
    items: [
      {
        id: 'term-sidebar', label: '目录',
        icon: 'files', dividerAfter: true, action: toggleSidebar
      },
      {
        id: 'term-copy',
        label: '复制',
        shortcut: 'Ctrl+C',
        disabled: !hasSel,
        disabledReason: '未选中文本',
        action: () => clipboard('copy')
      },
      {
        id: 'term-paste',
        label: '粘贴',
        shortcut: 'Ctrl+V',
        disabled: !canInput.value,
        disabledReason: '当前终端不可输入',
        action: () => clipboard('paste')
      },
      {
        id: 'term-select-all',
        label: '全选',
        action: () => term?.selectAll?.()
      },
      {
        id: 'term-find',
        label: '查找…',
        shortcut: 'Ctrl+F',
        dividerAfter: true,
        action: () => openSearchBar()
      },
      {
        id: 'term-clear',
        label: '清屏（仅清除本地显示）',
        dividerAfter: true,
        action: () => term?.clear()
      },
      {
        id: 'term-settings',
        label: '终端字号与设置…',
        icon: 'settings',
        action: () => store.openAppWindow('settings', { initialTab: 'terminal' })
      }
    ],
    returnFocusEl: container.value
  })
}

onMounted(async () => {
  if (!container.value || !desktopId || !connectionId || !ownsSession()) return
  const connId = connectionId
  let scrollback: number
  try {
    const { limits } = await getConnectionCapabilities(desktopId, connId, context)
    if (!ownsSession()) return
    sharedDesktopRuntime.setTerminalLimits(
      connId,
      Number(limits.terminalInputQueueBytes),
      Number(limits.maxWsMessageBytes)
    )
    scrollback = Number(limits.scrollbackLines)
    if (!Number.isSafeInteger(scrollback) || scrollback < 1) throw new Error('终端缓冲限额无效')
  } catch (err) {
    if (ownsSession()) {
      state.value = '创建失败'
      notifyError(err instanceof Error ? err.message : '无法取得终端限额')
    }
    return
  }
  if (!ownsSession()) return
  const initialFont = store.terminalFontSize || 14
  term = new Terminal({
    cursorBlink: true,
    scrollback,
    convertEol: false,
    fontSize: initialFont,
    disableStdin: true
  })
  if (typeof term.attachCustomKeyEventHandler === 'function') {
    term.attachCustomKeyEventHandler((ev: KeyboardEvent) => {
      if (ev.type !== 'keydown' || ev.isComposing) return true
      const isMod = ev.ctrlKey || ev.metaKey
      const k = ev.key.toLowerCase()
      if (isMod && !ev.altKey && k === 'f') {
        void openSearchBar()
        return false
      }
      if (isMod && !ev.altKey && !ev.shiftKey && k === 'c' && term?.hasSelection?.()) {
        void clipboard('copy')
        return false
      }
      if (isMod && !ev.altKey && k === 'v') {
        void clipboard('paste')
        return false
      }
      if (ev.key === 'Escape' && searchVisible.value) {
        closeSearchBar()
        return false
      }
      return true
    })
  }
  fit = new FitAddon()
  term.loadAddon(fit)
  term.parser?.registerOscHandler(terminalDirectoryOsc, receiveDirectory)
  term.open(container.value)
  term.onData((data) => {
    void sendInput(connId, data)
  })
  observer = new ResizeObserver(resize)
  observer.observe(container.value)
  unsubscribe = sharedDesktopRuntime.onEvent(receive)
  fitVisible()
})

onBeforeUnmount(() => {
  const owned = ownsSession()
  disposed = true
  cancelAnimationFrame(resizeFrame)
  observer?.disconnect()
  unsubscribe?.()
  if (directoryProbe) finishDirectoryRead()
  if (owned) sharedDesktopRuntime.resetTerminalSeq(terminalId)
  term?.dispose()
})
</script>

<template>
  <div
    ref="appEl"
    class="terminal-app"
  >
    <div v-if="desktopId && connectionId && sidebarMounted" v-show="sidebarOpen" class="side-shell" :style="{ '--sidebar-width': `${sidebarWidth}px` }">
      <TerminalSidebar :window-id="windowId" :desktop-id="desktopId" :connection-id="connectionId" :context="context"
        :cwd="cwd" :reading="readingDirectory" :read-error="directoryReadError" :visible="!!sidebarOpen" :connected="store.isConnected && !store.closePending"
        :can-read="canInput" :is-current="ownsSession" @close="toggleSidebar" @read-directory="readDirectory" />
      <div class="side-width-handle" role="separator" aria-label="调整终端侧栏宽度" aria-orientation="vertical"
        :aria-valuenow="sidebarWidth" aria-valuemin="170" aria-valuemax="540" tabindex="0" @pointerdown="startWidthDrag" @pointermove="moveWidthDrag" @pointerup="stopWidthDrag"
        @pointercancel="stopWidthDrag" @lostpointercapture="stopWidthDrag" @keydown="widthKeys" />
    </div>
    <div
    class="terminal-main"
    @keydown="handleTerminalKeydown"
    @contextmenu="openTerminalContextMenu"
    >
    <div v-if="searchVisible" class="terminal-search-bar" role="search" aria-label="终端缓冲查找">
      <form @submit.prevent="find">
        <input
          ref="searchInputEl"
          v-model="search"
          type="search"
          placeholder="查找当前终端缓冲…"
          aria-label="搜索当前终端缓冲"
          @keydown.esc.stop="closeSearchBar"
        />
        <button type="submit">下一个</button>
        <button type="button" aria-label="关闭查找" @click="closeSearchBar">关闭</button>
      </form>
    </div>

    <div
      v-if="!ownsSession() || !store.isConnected || state !== '就绪'"
      class="terminal-status-banner"
      role="status"
    >
      <span>{{ !ownsSession() ? '终端所属会话已失效（历史保留，不再发送输入）' : store.isConnected ? state : 'SSH 连接已断开（终端历史保留）' }}</span>
    </div>

    <div ref="container" class="terminal-surface" aria-label="远程终端" />
    <div class="touch-keys" role="group" aria-label="终端辅助键">
      <button v-for="[label, data] in touchKeys" :key="label" type="button" :disabled="!canInput"
        @mousedown.prevent @click="connectionId && sendInput(connectionId, data)">{{ label }}</button>
      <button type="button" @click="openSearchBar">查找</button>
      <button type="button" :disabled="!canInput" @click="clipboard('paste')">粘贴</button>
    </div>
    </div>
  </div>
</template>

<style scoped>
.terminal-app {
  position: relative;
  height: 100%;
  display: flex;
  min-width: 0;
  container-type: inline-size;
  background: var(--color-background);
  color: var(--color-text);
}

.terminal-main { position: relative; flex: 1; display: flex; flex-direction: column; min-width: 0; }
.side-shell { position: relative; width: min(var(--sidebar-width), calc(100% - 220px)); flex: none; height: 100%; border-inline-end: 1px solid var(--color-border); }
.side-width-handle { position: absolute; inset: 0 -3px 0 auto; width: 7px; cursor: col-resize; touch-action: none; z-index: 3; }
.side-width-handle:focus-visible { outline: 2px solid var(--color-border-hover); }
@container (width < 520px) {
  .side-shell { position: absolute; z-index: 4; inset: 0 auto 0 0; width: min(var(--sidebar-width), calc(100% - 42px)); box-shadow: var(--color-card-shadow); }
}
@media (pointer: coarse) { .side-width-handle { width: 10px; } }

.terminal-search-bar {
  max-width:calc(100% - 24px);
  position: absolute;
  top: 8px;
  right: 12px;
  z-index: 10;
  padding: 6px 8px;
  background: var(--color-surface);
  color: var(--color-text);
  border: 1px solid var(--color-border-hover);
  border-radius: 6px;
  box-shadow: var(--color-card-shadow);
}

.terminal-search-bar form {
  display: flex;
  align-items: center;
  gap: 6px;
}

.terminal-search-bar input {
  min-width:0;
  width: 180px;
  min-height: 30px;
  padding: 4px 8px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-background);
  color: var(--color-text);
  font-size: 13px;
}

.terminal-search-bar button {
  min-height: 30px;
  padding: 4px 8px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-surface);
  color: var(--color-text);
  font-size: 12px;
  cursor: pointer;
}

.terminal-search-bar button:hover {
  background: var(--color-accent-soft);
}

.terminal-status-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  background: var(--color-background-soft);
  color: var(--color-text-secondary);
  border-bottom: 1px solid var(--color-border);
  font-size: 12px;
}

.terminal-error-text {
  color: var(--color-text);
  font-weight: 600;
}

.terminal-status-banner button {
  margin-left: auto;
  min-height: 24px;
  padding: 2px 8px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-surface);
  color: var(--color-text);
  font-size: 11px;
  cursor: pointer;
}

.terminal-surface {
  flex: 1;
  min-height: 0;
  padding: 6px;
  overflow: hidden;
  background: #10141c;
}
.touch-keys { display:none; flex:none; overflow-x:auto; gap:4px; padding:4px; }
.touch-keys button { flex:none; min-width:44px; min-height:44px; padding:4px 8px; border:1px solid var(--color-border); border-radius:4px; background:var(--color-surface); color:var(--color-text); }
.touch-keys button:disabled { color:var(--color-text-muted); }
.terminal-search-bar button { flex:none; }
@container (max-width:768px) { .touch-keys { display:flex; } }
@media (any-pointer:coarse) {
  .touch-keys { display:flex; }
  .terminal-search-bar :is(input,button) { min-height:44px; }
  .terminal-search-bar input { font-size:16px; }
}
</style>
