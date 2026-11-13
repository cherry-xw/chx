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

const props = defineProps<{ windowId: string; path?: string }>()
const store = useDesktopStore()
const container = ref<HTMLElement | null>(null)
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
  if (owned) sharedDesktopRuntime.resetTerminalSeq(terminalId)
  term?.dispose()
})
</script>

<template>
  <div
    class="terminal-app"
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
  </div>
</template>

<style scoped>
.terminal-app {
  position: relative;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--color-background);
  color: var(--color-text);
}

.terminal-search-bar {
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
</style>
