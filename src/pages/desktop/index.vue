<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { SlickItem, SlickList } from 'vue-slicksort'
import { statRemotePath, type FileEntryDto } from '@/api/desktop'
import { useDesktopStore, type DesktopWindowInstance } from '@/stores/desktop'
import { DESKTOP_APP_REGISTRY, type DesktopAppId } from '@/features/desktop/shell/AppRegistry'
import { AVAILABLE_DESKTOP_SHORTCUTS, type DesktopShortcutId } from '@/features/desktop/shell/desktopPreferences'
import { openDesktopContextMenu, type DesktopContextMenuItem } from '@/features/desktop/shell/contextMenu'
import { desktopMessageBox } from '@/features/desktop/shell/desktopDialogs'
import { fileViewer, resolveFileOpen } from '@/features/desktop/apps/fileTypes'
import { fileSessionFor } from '@/features/desktop/apps/fileSession'
import DesktopWindowFrame from '@/features/desktop/shell/DesktopWindowFrame.vue'
import DesktopConnectionPanel from '@/features/desktop/shell/DesktopConnectionPanel.vue'
import DesktopIcon from '@/features/desktop/shell/DesktopIcon.vue'
import DesktopTaskbar from '@/features/desktop/shell/DesktopTaskbar.vue'

const TerminalApp = defineAsyncComponent(() => import('@/features/desktop/apps/TerminalApp.vue'))
const FilesApp = defineAsyncComponent(() => import('@/features/desktop/apps/FilesApp.vue'))
const EditorApp = defineAsyncComponent(() => import('@/features/desktop/apps/EditorApp.vue'))
const ViewerApp = defineAsyncComponent(() => import('@/features/desktop/apps/ViewerApp.vue'))
const PropertiesApp = defineAsyncComponent(() => import('@/features/desktop/apps/PropertiesApp.vue'))
const SettingsApp = defineAsyncComponent(() => import('@/features/desktop/apps/SettingsApp.vue'))
const TasksDiagnosticsApp = defineAsyncComponent(() => import('@/features/desktop/apps/TasksDiagnosticsApp.vue'))

defineOptions({ name: 'DesktopSession' })
const store = useDesktopStore()
const router = useRouter()
const error = ref('')
const time = ref('')
const date = ref('')
const taskbar = ref<InstanceType<typeof DesktopTaskbar> | null>(null)
const selectedShortcutId = ref<string | null>(null)
const remoteDesktopPath = ref<string | null>(null)
const remoteDesktopEntries = ref<FileEntryDto[]>([])
const remoteDesktopError = ref('')
const remoteDesktopStale = ref(false)
let remoteDesktopSeq = 0

// Session-scoped display order for mapped desktop entries: survives reloads
// within the tab, but newly created entries only append at the end instead of
// reshuffling the icons the user already arranged.
const DESKTOP_ENTRY_ORDER_KEY = 'chery-desktop-entry-order:v1'
const entryOrder = ref<string[]>([])
function entryOrderStorageKey(): string | null {
  if (!store.desktopId || !store.activeConnection) return null
  return `${DESKTOP_ENTRY_ORDER_KEY}:${store.desktopId}:${store.activeConnection.connectionId}`
}
function readEntryOrder(): string[] {
  const key = entryOrderStorageKey()
  if (!key) return []
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(key) || '[]')
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch { return [] }
}
function saveEntryOrder(paths: string[]) {
  const key = entryOrderStorageKey()
  entryOrder.value = paths
  if (!key) return
  try { sessionStorage.setItem(key, JSON.stringify(paths)) } catch { /* transient; in-memory order still applies */ }
}
function reconcileEntryOrder(entries: FileEntryDto[]) {
  const known = new Set(entries.map(entry => entry.path))
  const merged = readEntryOrder().filter(path => known.has(path))
  const present = new Set(merged)
  for (const entry of entries) if (!present.has(entry.path)) merged.push(entry.path)
  saveEntryOrder(merged)
}
const orderedRemoteDesktopEntries = computed(() => {
  if (!entryOrder.value.length) return remoteDesktopEntries.value
  const position = new Map(entryOrder.value.map((path, index) => [path, index]))
  return [...remoteDesktopEntries.value].sort((a, b) =>
    (position.get(a.path) ?? Number.MAX_SAFE_INTEGER) - (position.get(b.path) ?? Number.MAX_SAFE_INTEGER) || a.path.localeCompare(b.path))
})

interface BuiltinShortcutMeta {
  id: DesktopShortcutId
  title: string
  subtitle: string
  icon: string
}

const BUILTIN_SHORTCUTS: Record<DesktopShortcutId, BuiltinShortcutMeta> = {
  terminal: { ...DESKTOP_APP_REGISTRY.terminal, id: 'terminal' },
  files: { ...DESKTOP_APP_REGISTRY.files, id: 'files' },
  editor: { ...DESKTOP_APP_REGISTRY.editor, id: 'editor' },
  settings: { ...DESKTOP_APP_REGISTRY.settings, id: 'settings' },
  tasks: { ...DESKTOP_APP_REGISTRY.tasks, id: 'tasks' },
  diagnostics: { ...DESKTOP_APP_REGISTRY.diagnostics, id: 'diagnostics' }
}

const sortableShortcuts = computed({
  get: () => (store.desktopShortcuts || AVAILABLE_DESKTOP_SHORTCUTS).map((id) => BUILTIN_SHORTCUTS[id]).filter(Boolean),
  set: (next: BuiltinShortcutMeta[]) => {
    store.setDesktopShortcutsOrder?.(next.map((item) => item.id))
  }
})

function openBuiltinShortcut(id: DesktopShortcutId) {
  selectedShortcutId.value = null
  store.openAppWindow(id)
}

let clock: ReturnType<typeof setInterval> | null = null
let observer: ResizeObserver | null = null
const loggingIn = computed(() => !!store.loginDraft || !store.isConnected && !store.reconnecting && (
  (!store.windows.length && store.activeConnection?.state !== 'offline') ||
  !!store.activeAttempt && ['awaiting-host-confirmation', 'awaiting-password', 'authenticating'].includes(store.activeAttempt.state)
))

function updateTime() {
  const now = new Date()
  time.value = now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  date.value = now.toLocaleDateString(undefined, { month: '2-digit', day: '2-digit' })
}

const viewportTop = ref(0)
function updateViewport() {
  const viewport = window.visualViewport
  if (viewport && viewport.scale && viewport.scale !== 1) return
  viewportTop.value = viewport?.offsetTop || 0
  store.updateViewportBounds({
    width: window.visualViewport?.width || window.innerWidth,
    height: window.visualViewport?.height || window.innerHeight,
    topReserved: 0,
    bottomReserved: (taskbar.value?.$el as HTMLElement | undefined)?.offsetHeight || 56
  })
}

async function loadRemoteDesktop(force = false) {
  const seq = ++remoteDesktopSeq
  remoteDesktopError.value = ''
  if (!store.desktopId || !store.activeConnection || !store.isConnected) {
    if (!store.activeConnection) {
      remoteDesktopPath.value = null
      remoteDesktopEntries.value = []
      remoteDesktopStale.value = false
    } else {
      remoteDesktopStale.value = true
    }
    return
  }
  const desktopId = store.desktopId
  const connectionId = store.activeConnection.connectionId
  try {
    const session = fileSessionFor(desktopId, connectionId)
    const shortcuts = await session.shortcuts(force)
    if (seq !== remoteDesktopSeq || store.activeConnection?.connectionId !== connectionId) return
    remoteDesktopPath.value = shortcuts.desktopPath
    if (!shortcuts.desktopPath) {
      remoteDesktopEntries.value = []
      remoteDesktopStale.value = false
      return
    }
    const listing = await session.directory(shortcuts.desktopPath, force)
    if (seq !== remoteDesktopSeq || store.activeConnection?.connectionId !== connectionId) return
    remoteDesktopEntries.value = listing.entries.filter(entry => store.filesShowHidden || !entry.name.startsWith('.')).slice(0, 24)
    reconcileEntryOrder(remoteDesktopEntries.value)
    remoteDesktopStale.value = false
  } catch (err) {
    if (seq === remoteDesktopSeq) {
      remoteDesktopError.value = err instanceof Error ? err.message : '无法读取远端桌面目录'
    }
  }
}

watch(
  () => [store.activeConnection?.connectionId, store.isConnected, store.filesShowHidden] as const,
  ([nextConnId, connected], prev) => {
    const prevConnId = prev?.[0]
    if (nextConnId !== prevConnId) {
      remoteDesktopPath.value = null
      remoteDesktopEntries.value = []
      remoteDesktopError.value = ''
      remoteDesktopStale.value = false
      entryOrder.value = []
    }
    if (connected && nextConnId) {
      void loadRemoteDesktop()
    } else if (remoteDesktopEntries.value.length) {
      remoteDesktopStale.value = true
    }
  }
)

watch(() => {
  if (!store.desktopId || !store.activeConnection || !remoteDesktopPath.value) return null
  return fileSessionFor(store.desktopId, store.activeConnection.connectionId).peek(remoteDesktopPath.value)
}, snapshot => {
  if (snapshot) {
    remoteDesktopEntries.value = snapshot.entries.filter(entry => store.filesShowHidden || !entry.name.startsWith('.')).slice(0, 24)
    reconcileEntryOrder(remoteDesktopEntries.value)
  } else remoteDesktopEntries.value = []
})

async function openRemoteDesktopEntry(entry: FileEntryDto, forcedApp?: 'editor' | 'viewer' | 'properties') {
  selectedShortcutId.value = null
  if (!store.desktopId || !store.activeConnection || !store.isConnected || entry.unsupportedName) return
  if (forcedApp === 'properties') { store.openAppWindow('properties', { path: entry.path, entry }); return }
  if (entry.kind !== 'directory' && entry.kind !== 'symlink' && !fileViewer(entry.path)) return
  const connectionId = store.activeConnection.connectionId
  try {
    const current = await statRemotePath(store.desktopId, connectionId, entry.path)
    if (store.activeConnection?.connectionId !== connectionId) return
    if (current.brokenLink) throw new Error('符号链接目标不存在')
    const kind = current.targetKind || current.kind
    const targetPath = current.resolvedPath || current.path
    if (kind === 'directory') {
      store.openAppWindow('files', { path: targetPath }, true)
    } else {
      const appId = kind === 'file' ? await resolveFileOpen(store.desktopId, connectionId, targetPath) : null
      if (store.activeConnection?.connectionId !== connectionId) return
      if (appId && (!forcedApp || appId === forcedApp)) store.openAppWindow(appId, { path: targetPath, entry: current })
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : '无法打开远端桌面文件'
  }
}

function clearShortcutSelection(event: PointerEvent) {
  if ((event.target as HTMLElement | null)?.closest?.('[data-shortcut-item]')) return
  selectedShortcutId.value = null
}

function desktopSession() {
  if (!store.desktopId || !store.activeConnection || !store.isConnected) return null
  return fileSessionFor(store.desktopId, store.activeConnection.connectionId)
}

function nextDesktopCreateName(kind: 'file' | 'directory'): string {
  const existingNames = new Set(remoteDesktopEntries.value.map(entry => entry.name))
  const base = kind === 'file' ? '新建文件.txt' : '新建文件夹'
  if (!existingNames.has(base)) return base
  const label = kind === 'file' ? '新建文件' : '新建文件夹'
  const ext = kind === 'file' ? '.txt' : ''
  let index = 2
  while (existingNames.has(`${label} (${index})${ext}`)) index++
  return `${label} (${index})${ext}`
}

const createKind = ref<'file' | 'directory' | null>(null)
const createName = ref('')
const creating = ref(false)
const createInputEl = ref<HTMLInputElement | null>(null)
const deletingPath = ref<string | null>(null)
const renamingPath = ref<string | null>(null)
const renameName = ref('')
const renaming = ref(false)
const renameInputEl = ref<HTMLInputElement | null>(null)
const renamingBaseKind = ref<'file' | 'directory'>('file')
const renamingEntry = computed(() => orderedRemoteDesktopEntries.value.find(entry => entry.path === renamingPath.value) || null)
const desktopGridEntries = computed(() => orderedRemoteDesktopEntries.value.filter(entry => entry.path !== renamingPath.value))

async function startDesktopCreate(kind: 'file' | 'directory') {
  if (!store.isConnected || store.closePending || !remoteDesktopPath.value) return
  selectedShortcutId.value = null
  createKind.value = kind
  createName.value = nextDesktopCreateName(kind)
  await nextTick()
  createInputEl.value?.focus()
  createInputEl.value?.select()
}

function cancelDesktopCreate() {
  if (creating.value) return
  createKind.value = null
  createName.value = ''
}

async function submitDesktopCreate() {
  const kind = createKind.value
  const directory = remoteDesktopPath.value
  if (!kind || creating.value) return
  const name = createName.value.trim()
  if (!name || /[/\u0000\uFFFD]/.test(name) || ['.', '..'].includes(name)) {
    error.value = '请输入单个有效名称，不能包含 /'
    return
  }
  const session = desktopSession()
  if (!session || !directory) {
    createKind.value = null
    createName.value = ''
    return
  }
  creating.value = true
  try {
    const op = await store.createFileEntry(undefined, { directory, name, kind })
    const createdEntry = op.result?.entry as FileEntryDto | undefined
    if (createdEntry) session.updateEntry(directory, createdEntry)
    else session.stalePaths.add(directory)
    // Drop the inline cell as soon as the entry is visible in the listing,
    // then reconcile with a background refetch — no gap, no duplicate.
    createKind.value = null
    createName.value = ''
    void loadRemoteDesktop(true)
  } catch (err) {
    error.value = err instanceof Error ? err.message : '创建失败，请刷新核对'
    creating.value = false
  }
}

function beginDesktopRename(entry: FileEntryDto) {
  if (!store.isConnected || store.closePending || !!entry.unsupportedName || entry.writable === false) return
  selectedShortcutId.value = null
  renamingPath.value = entry.path
  renameName.value = entry.name
  renamingBaseKind.value = entry.kind === 'directory' || entry.targetKind === 'directory' ? 'directory' : 'file'
  void nextTick(() => {
    renameInputEl.value?.focus()
    renameInputEl.value?.select()
  })
}
function cancelDesktopRename() {
  if (renaming.value) return
  renamingPath.value = null
  renameName.value = ''
}
function blurDesktopRename() {
  if (renaming.value || !renamingPath.value) return
  void submitDesktopRename()
}
async function submitDesktopRename() {
  const entry = renamingEntry.value
  const parentDir = renamingPath.value ? renamingPath.value.slice(0, renamingPath.value.lastIndexOf('/')) || '/' : ''
  if (!entry || !parentDir || renaming.value) return
  const newName = renameName.value.trim()
  if (newName === entry.name) { cancelDesktopRename(); return }
  if (!newName || /[/\u0000\uFFFD]/.test(newName) || ['.', '..'].includes(newName)) {
    error.value = '请输入单个有效名称，不能包含 /'
    return
  }
  const session = desktopSession()
  if (!session) { renamingPath.value = null; renameName.value = ''; return }
  renaming.value = true
  try {
    const op = await store.renameFileEntry(undefined, entry.path, parentDir, newName)
    const newEntry = op.result?.entry as FileEntryDto | undefined
    session.removeEntry(parentDir, entry.path)
    if (newEntry) session.updateEntry(parentDir, newEntry)
    renamingPath.value = null
    renameName.value = ''
    void loadRemoteDesktop(true)
  } catch (err) {
    error.value = err instanceof Error ? err.message : '重命名失败，请刷新核对'
    renaming.value = false
  }
}

async function pasteToDesktopDirectory() {  const clip = store.fileClipboard
  const directory = remoteDesktopPath.value
  if (!clip || !directory || !store.isConnected || store.closePending) return
  try {
    await store.pasteFileClipboard(undefined, directory)
    const session = desktopSession()
    if (session) {
      session.stalePaths.add(directory)
      const srcParent = clip.entry.path.slice(0, clip.entry.path.lastIndexOf('/')) || '/'
      if (clip.mode === 'cut') session.stalePaths.add(srcParent)
    }
    await loadRemoteDesktop(true)
  } catch (err) {
    error.value = err instanceof Error ? err.message : '粘贴失败'
  }
}

async function deleteDesktopEntry(entry: FileEntryDto) {
  if (!store.isConnected || store.closePending || !!entry.unsupportedName) return
  try {
    await desktopMessageBox.confirm(
      `确认删除${entry.kind === 'directory' || entry.targetKind === 'directory' ? '文件夹' : '文件'}“${entry.name}”吗？此操作不可撤销。`,
      '删除确认',
      {
        confirmButtonText: '删除',
        cancelButtonText: '取消',
        closeOnClickModal: false,
        // Confirm stays loading until the remote delete finished and the
        // desktop listing no longer contains the entry; only then it closes.
        beforeClose: (action, instance, done) => {
          if (action !== 'confirm') { done(); return }
          instance.confirmButtonLoading = true
          deletingPath.value = entry.path
          void (async () => {
            const session = desktopSession()
            const parentDir = entry.path.slice(0, entry.path.lastIndexOf('/')) || '/'
            try {
              await store.deleteFileEntry(undefined, entry.path)
              if (desktopSession() === session && session) session.removeEntry(parentDir, entry.path)
              deletingPath.value = null
              // Close as soon as the entry is gone from the listing; reconcile in background.
              done()
              void loadRemoteDesktop(true)
            } catch (err) {
              instance.confirmButtonLoading = false
              deletingPath.value = null
              error.value = err instanceof Error ? err.message : '删除失败'
              done()
            }
          })()
        }
      }
    )
  } catch {
    return
  }
}

function openDesktopCanvasMenu(event: MouseEvent) {
  if ((event.target as HTMLElement)?.closest('[data-shortcut-item]')) return
  selectedShortcutId.value = null
  event.preventDefault()
  event.stopPropagation()
  const canCreate = store.isConnected && !store.closePending && !!remoteDesktopPath.value
  const clip = store.fileClipboard
  const canPaste = !!clip
    && clip.connectionId === store.activeConnection?.connectionId
    && store.isConnected
    && !store.closePending
    && !!remoteDesktopPath.value
  const items: DesktopContextMenuItem[] = [
    {
      id: 'desk-refresh',
      label: '刷新',
      icon: 'refresh',
      disabled: !store.isConnected,
      action: () => loadRemoteDesktop(true)
    },
    {
      id: 'desk-shortcuts',
      label: '桌面图标',
      icon: 'monitor',
      children: AVAILABLE_DESKTOP_SHORTCUTS.map((id) => ({
        id: `desk-toggle-shortcut-${id}`,
        label: BUILTIN_SHORTCUTS[id].title,
        checked: (store.desktopShortcuts || AVAILABLE_DESKTOP_SHORTCUTS).includes(id),
        action: () => {
          const visible = (store.desktopShortcuts || AVAILABLE_DESKTOP_SHORTCUTS).includes(id)
          store.setDesktopShortcutVisible?.(id, !visible)
        }
      }))
    },
    {
      id: 'desk-create',
      label: '新建',
      icon: 'plus',
      disabled: !canCreate,
      disabledReason: remoteDesktopPath.value ? '未连接 SSH 服务器' : '远端桌面目录不可用',
      dividerAfter: true,
      children: [
        {
          id: 'desk-new-file',
          label: '新建文件',
          icon: 'file',
          disabled: !canCreate,
          action: () => startDesktopCreate('file')
        },
        {
          id: 'desk-new-folder',
          label: '新建文件夹',
          icon: 'folder',
          disabled: !canCreate,
          action: () => startDesktopCreate('directory')
        }
      ]
    },
    {
      id: 'desk-paste',
      label: clip?.mode === 'cut' ? `粘贴（移动“${clip.entry.name}”）` : clip ? `粘贴“${clip.entry.name}”` : '粘贴',
      icon: 'paste',
      disabled: !canPaste,
      disabledReason: clip ? '剪贴板内容来自其他连接或连接已断开' : '剪贴板为空',
      action: () => pasteToDesktopDirectory()
    }
  ]

  openDesktopContextMenu({
    x: event.clientX,
    y: event.clientY,
    title: '桌面',
    items,
    returnFocusEl: event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  })
}

function openAppShortcutMenu(event: MouseEvent, appId: DesktopShortcutId, title: string) {
  event.preventDefault()
  event.stopPropagation()
  selectedShortcutId.value = `app-${appId}`
  const isMulti = appId === 'terminal' || appId === 'files'
  const canOpen = appId === 'settings' || (store.isConnected && !store.closePending)
  const items: DesktopContextMenuItem[] = [
    {
      id: `open-${appId}`,
      label: `打开${title}`,
      icon: appId,
      disabled: !canOpen,
      disabledReason: '未连接 SSH 服务器',
      dividerAfter: !isMulti,
      action: () => {
        store.openAppWindow(appId)
      }
    }
  ]
  if (isMulti) {
    items.push({
      id: `new-${appId}`,
      label: `新建${title}窗口`,
      icon: 'plus',
      disabled: !store.isConnected || store.closePending,
      disabledReason: '未连接 SSH 服务器',
      dividerAfter: true,
      action: () => {
        store.openAppWindow(appId, {}, true)
      }
    })
  }
  const pinnedInTaskbar = store.taskbarPins?.includes(appId) ?? false
  items.push({
    id: `pin-taskbar-${appId}`,
    label: '允许将该功能添加到任务栏上',
    checked: pinnedInTaskbar,
    action: () => {
      store.setTaskbarPin?.(appId, !pinnedInTaskbar)
    }
  })
  items.push({
    id: `hide-shortcut-${appId}`,
    label: '从桌面隐藏',
    action: () => {
      store.setDesktopShortcutVisible?.(appId, false)
    }
  })
  openDesktopContextMenu({
    x: event.clientX,
    y: event.clientY,
    title,
    items,
    returnFocusEl: event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  })
}

function selectMappedItem(event: MouseEvent, entry: FileEntryDto) {
  selectedShortcutId.value = `map-${entry.path}`
  if (event && (store.viewport.width <= 768 || ('pointerType' in event && event.pointerType === 'touch'))) {
    openMappedItemMenu(event, entry)
  }
}

function openMappedItemMenu(event: MouseEvent, entry: FileEntryDto) {
  event.preventDefault()
  event.stopPropagation()
  selectedShortcutId.value = `map-${entry.path}`
  const isDir = entry.kind === 'directory' || entry.targetKind === 'directory'
  const isFile = entry.kind === 'file' || entry.targetKind === 'file'
  const app = isFile ? fileViewer(entry.path) : null
  const writable = entry.writable !== false && store.isConnected && !store.closePending && !entry.unsupportedName
  const clip = store.fileClipboard
  const canPaste = !!clip
    && clip.connectionId === store.activeConnection?.connectionId
    && store.isConnected
    && !store.closePending
    && !!remoteDesktopPath.value
  const items: DesktopContextMenuItem[] = isDir || app || entry.kind === 'symlink' ? [
    {
      id: 'map-open',
      label: isDir ? '在文件管理器中打开' : '打开',
      icon: isDir ? 'folder' : 'file',
      disabled: !store.isConnected || !!entry.unsupportedName,
      dividerAfter: true,
      action: () => openRemoteDesktopEntry(entry)
    }
  ] : []
  items.push(
    {
      id: 'map-copy',
      label: '复制',
      icon: 'copy',
      disabled: !store.isConnected || !!entry.unsupportedName,
      action: () => store.setFileClipboard('copy', entry)
    },
    {
      id: 'map-cut',
      label: '剪切',
      icon: 'cut',
      disabled: !writable,
      disabledReason: entry.writable === false ? '没有写入权限' : '未连接 SSH 服务器',
      action: () => store.setFileClipboard('cut', entry)
    },
    {
      id: 'map-rename',
      label: '重命名',
      icon: 'encoding',
      disabled: !writable,
      disabledReason: entry.writable === false ? '没有写入权限' : '未连接 SSH 服务器',
      dividerAfter: true,
      action: () => beginDesktopRename(entry)
    }
  )
  if (isFile && !entry.unsupportedName) {
    if (app === 'editor') items.push({
      id: 'map-edit',
      label: '用文本编辑器打开',
      icon: 'editor',
      disabled: !store.isConnected,
      action: () => openRemoteDesktopEntry(entry, 'editor')
    })
    if (app === 'viewer') items.push({
      id: 'map-view',
      label: '用图片查看器打开',
      icon: 'viewer',
      disabled: !store.isConnected,
      dividerAfter: true,
      action: () => openRemoteDesktopEntry(entry, 'viewer')
    })
  }
  items.push(
    {
      id: 'map-paste',
      label: clip?.mode === 'cut' ? `粘贴（移动“${clip.entry.name}”）` : clip ? `粘贴“${clip.entry.name}”` : '粘贴',
      icon: 'paste',
      disabled: !canPaste,
      disabledReason: clip ? '剪贴板内容来自其他连接或连接已断开' : '剪贴板为空',
      dividerAfter: true,
      action: () => pasteToDesktopDirectory()
    },
    {
      id: 'map-delete',
      label: '删除',
      icon: 'trash',
      danger: true,
      disabled: !writable,
      disabledReason: entry.writable === false ? '没有写入权限' : '未连接 SSH 服务器',
      dividerAfter: true,
      action: () => deleteDesktopEntry(entry)
    },
    {
      id: 'map-props',
      label: '属性',
      icon: 'viewer',
      disabled: !store.isConnected || !!entry.unsupportedName,
      action: () => openRemoteDesktopEntry(entry, 'properties')
    }
  )

  openDesktopContextMenu({
    x: event.clientX,
    y: event.clientY,
    title: entry.name,
    items,
    returnFocusEl: event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  })
}

async function closeWindow(id: string) {
  try {
    await store.requestCloseWindow(id)
  } catch (err) {
    error.value = err instanceof Error ? err.message : '关闭窗口失败'
  }
}

async function retry() {
  try {
    await store.ensureDesktopInitialized()
    error.value = ''
  } catch (err) {
    error.value = err instanceof Error ? err.message : '桌面初始化失败'
  }
}

async function handleReconnect() {
  error.value = ''
  try {
    if (typeof store.reconnectLastTarget === 'function') {
      const outcome = await store.reconnectLastTarget()
      if (outcome === 'needs-config') {
        await router.push({ name: 'desktop' })
      }
      return
    }
    await router.push({ name: 'desktop' })
  } catch (err) {
    error.value = err instanceof Error ? err.message : '重连失败，请重试'
  }
}

function componentFor(win: DesktopWindowInstance) {
  return {
    terminal: TerminalApp,
    files: FilesApp,
    editor: EditorApp,
    viewer: ViewerApp,
    properties: PropertiesApp,
    settings: SettingsApp,
    tasks: TasksDiagnosticsApp,
    diagnostics: TasksDiagnosticsApp
  }[win.appId]
}

onMounted(async () => {
  updateTime()
  updateViewport()
  clock = setInterval(updateTime, 30000)
  window.addEventListener('resize', updateViewport)
  window.visualViewport?.addEventListener('resize', updateViewport)
  window.visualViewport?.addEventListener('scroll', updateViewport)
  observer = new ResizeObserver(updateViewport)
  if (taskbar.value?.$el instanceof HTMLElement) observer.observe(taskbar.value.$el)
})

onBeforeUnmount(() => {
  if (clock) clearInterval(clock)
  observer?.disconnect()
  window.removeEventListener('resize', updateViewport)
  window.visualViewport?.removeEventListener('resize', updateViewport)
  window.visualViewport?.removeEventListener('scroll', updateViewport)
})
</script>

<template>
    <main
      class="desktop"
      :style="{ top: `${viewportTop}px` }"
      @pointerdown="clearShortcutSelection"
      @contextmenu="openDesktopCanvasMenu"
    >
      <div class="desktop-wallpaper" aria-hidden="true">
        <div class="wallpaper-orbit orbit-one" />
        <div class="wallpaper-orbit orbit-two" />
        <div class="wallpaper-line" />
        <span class="wallpaper-signature">CHERY / WORKSPACE</span>
      </div>

      <div v-if="error" class="desktop-error" role="alert">
        <span>{{ error }}</span>
        <button type="button" @click="retry">重试</button>
        <button type="button" aria-label="关闭错误提示" @click="error = ''">
          <DesktopIcon name="close" :size="16" />
        </button>
      </div>

      <DesktopConnectionPanel v-if="loggingIn" />

      <div v-else class="desktop-home" aria-label="桌面快捷方式">
        <SlickList
          v-model:list="sortableShortcuts"
          tag="div"
          class="desktop-shortcuts"
          axis="xy"
          :distance="6"
          helper-class="desktop-bar-sort-helper"
        >
          <SlickItem
            v-for="(item, idx) in sortableShortcuts"
            :key="item.id"
            :index="idx"
            tag="div"
            class="desktop-shortcut-item"
          >
            <button
              data-shortcut-item
              type="button"
              class="desktop-shortcut-cell"
              :class="{ 'is-selected': selectedShortcutId === `app-${item.id}` }"
              :disabled="(item.id !== 'settings' && !store.isConnected) || store.closePending"
              :title="item.subtitle"
              @click="openBuiltinShortcut(item.id)"
              @contextmenu="openAppShortcutMenu($event, item.id, item.title)"
            >
              <span class="shortcut-icon"><DesktopIcon :name="item.icon" :size="30" /></span>
              <span class="shortcut-label">{{ item.title }}</span>
            </button>
          </SlickItem>

          <button
            v-for="entry in desktopGridEntries"
            :key="entry.path"
            data-shortcut-item
            type="button"
            class="desktop-shortcut-cell is-mapped-entry"
            :class="{
              'is-selected': selectedShortcutId === `map-${entry.path}`,
              'is-stale': remoteDesktopStale
            }"
            :disabled="!store.isConnected || !!entry.unsupportedName || deletingPath === entry.path"
            :title="`${entry.path}${remoteDesktopStale ? '（已断线，快照已过期）' : ''}`"
            @click="selectMappedItem($event, entry)"
            @dblclick="openRemoteDesktopEntry(entry)"
            @keydown.enter.prevent="openRemoteDesktopEntry(entry)"
            @contextmenu="openMappedItemMenu($event, entry)"
          >
            <span class="shortcut-icon is-mapped-icon" :class="{ 'is-busy': deletingPath === entry.path }">
              <DesktopIcon
                :name="entry.kind === 'directory' || entry.targetKind === 'directory' ? 'folder' : 'file'"
                :size="28"
              />
              <span v-if="deletingPath === entry.path" class="icon-loading-overlay" aria-hidden="true">
                <DesktopIcon name="loader" class="is-spinning" :size="16" />
              </span>
            </span>
            <span class="shortcut-label">{{ entry.name }}</span>
          </button>

          <div v-if="renamingPath" class="desktop-shortcut-cell is-create-cell">
            <span class="shortcut-icon is-mapped-icon" :class="{ 'is-busy': renaming }">
              <DesktopIcon :name="renamingBaseKind === 'directory' ? 'folder' : 'file'" :size="28" />
            </span>
            <span v-if="renaming" class="icon-loading-overlay" aria-hidden="true">
              <DesktopIcon name="loader" class="is-spinning" :size="16" />
            </span>
            <input
              ref="renameInputEl"
              v-model="renameName"
              class="create-name-input"
              :disabled="renaming"
              :aria-label="`重命名：${renameName}`"
              @keydown.enter.prevent="submitDesktopRename"
              @keydown.esc.prevent="cancelDesktopRename"
              @blur="blurDesktopRename"
            />
          </div>

          <div v-if="createKind" class="desktop-shortcut-cell is-create-cell">
            <span class="shortcut-icon is-mapped-icon" :class="{ 'is-busy': creating }">
              <DesktopIcon :name="createKind === 'directory' ? 'folder' : 'file'" :size="28" />
            </span>
            <span v-if="creating" class="icon-loading-overlay" aria-hidden="true">
              <DesktopIcon name="loader" class="is-spinning" :size="16" />
            </span>
            <input
              ref="createInputEl"
              v-model="createName"
              class="create-name-input"
              :disabled="creating"
              :aria-label="createKind === 'directory' ? '新建文件夹名' : '新建文件名'"
              @keydown.enter.prevent="submitDesktopCreate"
              @keydown.esc.prevent="cancelDesktopCreate"
              @blur="submitDesktopCreate"
            />
          </div>
        </SlickList>

        <p v-if="remoteDesktopError" class="desktop-map-status" role="status">
          远端桌面目录读取受限：{{ remoteDesktopError }}
        </p>
      </div>

      <div v-if="!store.isConnected && !loggingIn" class="offline-banner" role="alert">
        <DesktopIcon name="disconnect" :size="17" />
        <span>SSH 连接已断开</span>
        <button type="button" :disabled="store.reconnecting || store.closePending" @click="handleReconnect">
          {{ store.reconnecting ? '正在重连…' : '重新连接' }}
        </button>
      </div>

      <div v-show="!store.homeVisible && !loggingIn" class="window-canvas">
        <DesktopWindowFrame
          v-for="win in store.windows"
          :key="win.windowId"
          :window-item="win"
          :focused="store.focusedWindowId === win.windowId"
          :top-offset="store.viewport.topReserved"
          :bottom-offset="store.viewport.bottomReserved"
          @focus="store.focusWindow"
          @minimize="store.minimizeWindow"
          @toggle-maximize="store.toggleMaximizeWindow"
          @update-rect="store.updateWindowRect"
          @close="closeWindow"
          v-slot="{ terminalSidebarOpen, setTerminalSidebarOpen }"
        >
          <component
            :is="componentFor(win)"
            :window-id="win.windowId"
            :connection-id="win.connectionId"
            :mode="win.appId === 'diagnostics' ? 'diagnostics' : 'tasks'"
            :path="win.payload?.path || ''"
            :entry="win.payload?.entry"
            v-bind="win.appId === 'terminal' ? { sidebarOpen: terminalSidebarOpen, 'onUpdate:sidebarOpen': setTerminalSidebarOpen } : {}"
          />
        </DesktopWindowFrame>
      </div>

      <DesktopTaskbar v-show="!loggingIn" ref="taskbar" :time="time" :date="date" />
    </main>
</template>

<style scoped>
:global(.chery-desktop-message-modal) {
  z-index: 30000 !important;
}

.desktop {
  position:fixed;
  inset:0;
  height:var(--desktop-viewport-height, 100dvh);
  overflow:hidden;
  background:var(--color-background);
  color:var(--color-text);
  isolation:isolate;
}

.desktop-wallpaper {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  background: var(--color-background);
}

.wallpaper-orbit {
  position: absolute;
  border: 1px solid var(--color-border);
  border-radius: 50%;
  background: var(--color-background-soft);
}

.orbit-one {
  width: 78vw;
  height: 78vw;
  right: -16vw;
  top: calc(50% - 38vw);
}

.orbit-two {
  width: 55vw;
  height: 55vw;
  right: -5vw;
  top: calc(50% - 26vw);
  background: var(--color-background-mute);
}

.wallpaper-line {
  position: absolute;
  width: 44vw;
  height: 44vw;
  right: 0;
  top: calc(50% - 21vw);
  border: 1px solid var(--color-border);
  border-radius: 50%;
}

.wallpaper-signature {
  position: absolute;
  bottom: calc(var(--desktop-bottom) + 24px);
  right: 32px;
  color: var(--color-text-muted);
  font-size: 11px;
}

.window-canvas {
  position: absolute;
  inset: 0;
  z-index: 100;
  pointer-events: none;
}

.window-canvas :deep(.desktop-window-frame) {
  pointer-events: auto;
}

.desktop-home {
  position: absolute;
  inset: var(--desktop-top) 0 var(--desktop-bottom);
  z-index: 10;
  padding: 20px 18px;
  overflow: auto;
}

.desktop-shortcuts {
  display: grid;
  grid-auto-flow: column;
  grid-template-rows: repeat(auto-fill, 100px);
  grid-auto-columns: 92px;
  gap: 8px;
  height: 100%;
  width: max-content;
}

.desktop-shortcut-item {
  width: 92px;
  height: 100px;
  user-select: none;
  -webkit-user-select: none;
}

.desktop-shortcut-cell {
  display: grid;
  grid-template-rows: 48px minmax(0, 1fr);
  justify-items: center;
  align-items: start;
  gap: 6px;
  width: 92px;
  height: 100px;
  padding: 8px 6px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--color-text);
  font-size: 12px;
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
}

.desktop-shortcut-cell:hover:not(:disabled),
.desktop-shortcut-cell.is-selected {
  background: var(--color-accent-soft);
  border-color: var(--desktop-border);
}

.desktop-shortcut-cell:disabled {
  cursor: not-allowed;
  color: var(--color-text-muted);
}

.desktop-shortcut-cell.is-create-cell {
  position: relative;
  cursor: default;
  background: var(--color-accent-soft);
  border-color: var(--desktop-border);
}

.shortcut-icon.is-busy {
  color: var(--color-text-muted);
}

.icon-loading-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--color-surface) 72%, transparent);
  border-radius: inherit;
}

.icon-loading-overlay .is-spinning {
  color: var(--color-accent);
  animation: desktop-icon-spin 1s linear infinite;
}

@keyframes desktop-icon-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

.create-name-input {
  width: 100%;
  min-width: 0;
  min-height: 24px;
  padding: 2px 4px;
  border: 1px solid var(--color-border-hover);
  border-radius: 4px;
  background: var(--color-surface);
  color: var(--color-text);
  font-size: 12px;
  text-align: center;
}

.create-name-input:focus {
  outline: 2px solid var(--color-border-hover);
  outline-offset: -2px;
}

.create-name-input:disabled {
  color: var(--color-text-muted);
}

.shortcut-icon {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  flex-shrink: 0;
  border: 1px solid var(--color-border);
  border-radius: 10px;
  background: var(--color-surface);
  color: var(--color-accent);
  box-shadow: var(--color-card-shadow);
}

.shortcut-icon.is-mapped-icon {
  background: var(--color-background-soft);
  border-style: dashed;
}

.shortcut-label {
  width: 100%;
  text-align: center;
  font-size: 12px;
  line-height: 1.3;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  text-overflow: ellipsis;
  overflow-wrap: anywhere;
}

.desktop-map-status {
  position: absolute;
  bottom: 12px;
  left: 18px;
  margin: 0;
  padding: 6px 10px;
  border-radius: 4px;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  font-size: 12px;
  color: var(--color-text-secondary);
}

.desktop-error,
.offline-banner {
  position: absolute;
  z-index: 12000;
  display: flex;
  align-items: center;
  gap: 10px;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  max-width: calc(100% - 24px);
  padding: 10px 14px;
  border: 1px solid var(--color-border-hover);
  border-radius: 8px;
  background: var(--color-surface);
  box-shadow: var(--color-card-shadow);
  color: var(--color-text);
  font-size: 12px;
}

.offline-banner {
  z-index: 9999;
}

.desktop-error button,
.offline-banner button {
  flex: none;
  border: 0;
  background: transparent;
  color: var(--color-accent);
  cursor: pointer;
}

.desktop :deep(button),
.desktop :deep(input),
.desktop :deep(select) {
  font: inherit;
}

.desktop :deep(button:focus-visible),
.desktop :deep(input:focus-visible),
.desktop :deep(select:focus-visible) {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

.desktop :deep(button) {
  cursor: pointer;
}

.desktop :deep(button:disabled) {
  cursor: not-allowed;
}

.desktop :deep(.cm-editor) {
  color: var(--desktop-text-primary);
  background: var(--desktop-surface);
}

.desktop :deep(.cm-gutters) {
  color: var(--color-text-secondary);
  background: var(--color-panel-header);
}

.desktop :deep(.cm-cursor) {
  border-left-color: var(--color-text);
}

@media (max-width: 600px) {
  .desktop-home {
    padding: 12px 8px;
  }
  .desktop-shortcuts {
    grid-template-rows: repeat(auto-fill, 92px);
    grid-auto-columns: 84px;
    gap: 4px;
  }
  .desktop-shortcut-cell {
    width: 84px;
    height: 92px;
  }
  .wallpaper-signature {
    right: 16px;
    font-size: 10px;
  }
  .desktop-empty {
    justify-content: safe center;
  }
  .offline-banner {
    width: calc(100% - 24px);
  }
}

@media (max-height: 560px) {
  .desktop-empty {
    justify-content: flex-start;
  }
  .empty-symbol {
    width: 64px;
    height: 64px;
    margin-bottom: 12px;
  }
  .desktop-empty > small {
    margin-top: 4px;
  }
}
</style>
