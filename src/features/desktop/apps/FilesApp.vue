<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import {
  captureDesktopRequestContext,
  isDesktopRequestContextCurrent,
  statRemotePath,
  type DirectoryCountsDto,
  type FileEntryDto,
  type ShortcutDirectoryDto
} from '@/api/desktop'
import { sharedDesktopRuntime } from '@/features/desktop/runtime/DesktopRuntime'
import { useDesktopStore } from '@/stores/desktop'
import { useDesktopUploadsStore } from '@/stores/desktopUploads'
import { desktopMessageBox as ElMessageBox } from '../shell/desktopDialogs'
import { openDesktopContextMenu, type DesktopContextMenuItem, type DesktopContextMenuQuickAction } from '../shell/contextMenu'
import DesktopIcon from '../shell/DesktopIcon.vue'
import { fileViewer, resolveFileOpen, statFileOpenTarget } from './fileTypes'
import { fileOpenWithMenu } from './fileMenu'
import { fileIcon, fileKindLabel, formatFileMode, formatFileSize } from './filePresentation'
import { defaultFileShortcuts, fileSessionFor, sortFileEntries, type DirectorySnapshot, type FileSortKey } from './fileSession'

const props = defineProps<{ windowId?: string; path?: string }>()
const store = useDesktopStore()
const uploads = useDesktopUploadsStore()
const desktopId = store.desktopId
const configurationIdentity = store.configurationIdentity
const context = captureDesktopRequestContext()
const ownsDesktop = computed(() => store.desktopId === desktopId && store.configurationIdentity === configurationIdentity && isDesktopRequestContextCurrent(context))
const session = computed(() => ownsDesktop.value && store.desktopId && store.activeConnection ? fileSessionFor(store.desktopId, store.activeConnection.connectionId) : null)
function canReadConnection(connectionId = store.activeConnection?.connectionId) {
  return !disposed && ownsDesktop.value && isDesktopRequestContextCurrent(context) && store.isConnected &&
    !store.closePending && !!connectionId && store.activeConnection?.connectionId === connectionId
}
const path = ref(props.path || session.value?.state.shortcuts?.homePath || store.activeConnection?.homePath || '')
const loadedPath = ref('')
const pathInput = ref('')
const editingPath = ref(false)
const pathInputEl = ref<HTMLInputElement | null>(null)
const uploadInputEl = ref<HTMLInputElement | null>(null)
const snapshot = shallowRef<DirectorySnapshot | null>(null)
const preparedDirectory = session.value?.peek(path.value)
if (preparedDirectory) { snapshot.value = preparedDirectory; loadedPath.value = preparedDirectory.path; path.value = preparedDirectory.path }
const visibleLimit = ref(200)
const selectedPath = ref<string | null>(null)
const shortcuts = computed(() => session.value?.state.shortcuts?.directories || defaultFileShortcuts(store.activeConnection?.homePath || null))
const resolvedHomePath = computed(() => session.value?.state.shortcuts?.homePath || store.activeConnection?.homePath || null)
const showHidden = ref(store.filesShowHidden)
const filter = ref('')
const appliedFilter = ref('')
type SortKey = FileSortKey
const activeSort = ref<SortKey | null>(null)
const sort = ref<'name' | 'size' | 'mtime' | 'kind'>('name')
const order = ref<'asc' | 'desc'>('asc')
const visibleEntries = computed(() => (snapshot.value?.entries || []).filter(entry => showHidden.value || !entry.name.startsWith('.')))
const counts = computed<DirectoryCountsDto | null>(() => snapshot.value ? {
  totalCount: visibleEntries.value.length,
  fileCount: visibleEntries.value.filter(entry => entry.kind === 'file').length,
  directoryCount: visibleEntries.value.filter(entry => entry.kind === 'directory').length,
  otherCount: visibleEntries.value.filter(entry => entry.kind !== 'file' && entry.kind !== 'directory').length
} : null)
const filteredEntries = computed(() => sortFileEntries(visibleEntries.value.filter(entry => entry.name.toLowerCase().includes(appliedFilter.value.toLowerCase())), sort.value, order.value))
const total = computed(() => filteredEntries.value.length)
const entries = computed(() => filteredEntries.value.slice(0, visibleLimit.value))
const cursor = computed(() => entries.value.length < total.value)
const stale = computed(() => session.value?.stalePaths.has(loadedPath.value))
const view = ref<'table' | 'grid'>('table')
const loadingMore = ref(false)
const dragging = ref(false)
const createKind = ref<'file' | 'directory' | null>(null)
const createName = ref('')
const createError = ref('')
const creating = ref(false)
const createInputEl = ref<HTMLInputElement | null>(null)
const renamePath = ref('')
const renameName = ref('')
const renameError = ref('')
const renaming = ref(false)
const renameInputEl = ref<HTMLInputElement | null>(null)
const notice = ref('')
const error = ref('')
const busy = ref(false)
const refreshing = ref(false)

function notifyError(message: string, title = '文件操作提示') {
  error.value = message
  void ElMessageBox.alert(message, title, { closeOnClickModal: false }).catch(() => {})
}
function notifyNotice(message: string, title = '文件操作提示') {
  notice.value = message
  void ElMessageBox.alert(message, title, { closeOnClickModal: false }).catch(() => {})
}
const columnWidths = ref([280, 100, 100, 180])
const columnMinimums = [160, 80, 80, 140]
const tableWidth = computed(() => columnWidths.value.reduce((sum, width) => sum + width, 0))
let resize: { index: number; start: number; width: number; pointer: number; target: HTMLElement } | null = null

const historyStack = ref<string[]>([])
const historyIndex = ref(-1)

const selected = computed(() => filteredEntries.value.find(entry => entry.path === selectedPath.value) || null)
const canWrite = computed(() => ownsDesktop.value && !busy.value && !refreshing.value && !!loadedPath.value && path.value === loadedPath.value && store.isConnected && !store.closePending && !creating.value)
const columns: { key: SortKey; label: string }[] = [
  { key: 'name', label: '名称' }, { key: 'kind', label: '类型' },
  { key: 'size', label: '大小' }, { key: 'mtime', label: '修改时间' }
]

const canGoBack = computed(() => !refreshing.value && historyIndex.value > 0)
const canGoForward = computed(() => !refreshing.value && historyIndex.value >= 0 && historyIndex.value < historyStack.value.length - 1)
const canGoUp = computed(() => !refreshing.value && Boolean(path.value && path.value !== '/'))
const pathSegments = computed(() => {
  const parts = path.value.split('/').filter(Boolean)
  return parts.map((name, index) => ({
    name,
    target: '/' + parts.slice(0, index + 1).join('/')
  }))
})

const primaryShortcuts = computed(() => shortcuts.value.filter((s) => s.kind !== 'root'))
const homeShortcut = computed(() => primaryShortcuts.value.find((s) => s.kind === 'home' || s.id === 'home') || null)
const childShortcuts = computed(() => primaryShortcuts.value.filter((s) => s.kind !== 'home' && s.id !== 'home'))
const homeChildrenExpanded = ref(true)
const pasteBlockedReason = computed(() => {
  if (!canWrite.value) return '当前目录暂不可写'
  if (!store.fileClipboard) return '文件剪贴板为空'
  if (store.fileClipboard.connectionId !== store.activeConnection?.connectionId) return '文件剪贴板内容来自其他连接'
  return undefined
})
const canPaste = computed(() => !pasteBlockedReason.value)
const directorySummary = computed(() => {
  if (busy.value) return '读取中…'
  if (!counts.value) return '统计待更新'
  const value = counts.value
  return `${value.totalCount}项 · 文件${value.fileCount} · 文件夹${value.directoryCount}${value.otherCount ? ` · 其他${value.otherCount}` : ''}${appliedFilter.value ? ` · 匹配${total.value}` : ''}`
})
const selectedSize = computed(() => selected.value?.kind === 'directory' ? '文件夹' : formatFileSize(selected.value?.size ?? null, selected.value?.kind).replace(/\s/g, ''))
const selectedMode = computed(() => selected.value ? formatFileMode(selected.value.mode, selected.value.kind, { compact: true }) : '')
const statusSummary = computed(() => `${directorySummary.value}${selected.value && !busy.value ? ` | ${selected.value.name} · ${selectedSize.value} · ${selectedMode.value}` : ''}`)

let requestSeq = 0
let disposed = false

watch(() => session.value?.peek(loadedPath.value), value => {
  snapshot.value = value || null
})

watch(
  () => store.filesShowHidden,
  (val) => {
    if (showHidden.value !== val) {
      showHidden.value = val
    }
  }
)

function formatTime(mtime: number | null): string {
  if (!mtime) return '—'
  try {
    return new Date(mtime).toLocaleString()
  } catch {
    return '—'
  }
}

async function loadShortcuts(): Promise<string | null> {
  const current = session.value
  if (!current) return null
  try {
    const res = await current.shortcuts()
    if (disposed || current !== session.value) return null
    return res.homePath
  } catch {
    return store.activeConnection?.homePath || null
  }
}

async function navigateShortcut(directory: ShortcutDirectoryDto) {
  if (refreshing.value) return
  if (directory.path) { await load(directory.path); return }
  await loadShortcuts()
  if (disposed) return
  const resolved = shortcuts.value.find(item => item.id === directory.id)
  if (resolved?.path) await load(resolved.path)
  else notifyError(resolved?.reason || session.value?.state.shortcutError || '目录不存在或尚未完成核验，请刷新重试')
}

function refreshDirectory() {
  if (busy.value || refreshing.value || !path.value || !store.isConnected || store.closePending) return Promise.resolve(false)
  void session.value?.shortcuts(true).catch(() => {})
  return load(path.value, false, false, undefined, true)
}

async function load(nextPath = path.value, more = false, recordHistory = true, targetHistoryIndex?: number, force = false) {
  if (!store.desktopId || !store.activeConnection || !canReadConnection()) return false
  if (more) { visibleLimit.value += 200; return true }
  if (nextPath && !nextPath.startsWith('/')) { notifyError('请输入绝对路径'); return false }
  const target = nextPath ? '/' + nextPath.split('/').filter(Boolean).reduce<string[]>((parts, part) => {
    if (part === '..') parts.pop()
    else if (part !== '.') parts.push(part)
    return parts
  }, []).join('/') : ''
  const request = ++requestSeq
  const connectionId = store.activeConnection.connectionId
  const desktopId = store.desktopId
  const currentSession = session.value
  if (!currentSession || !target) { notifyError('无法确定用户目录，请输入绝对路径'); return false }
  {
    refreshing.value = force && loadedPath.value === target
    busy.value = !refreshing.value && !currentSession.peek(target)
    loadingMore.value = false
    dragging.value = false
    path.value = target
    if (!editingPath.value) pathInput.value = target
  }
  error.value = ''
  try {
    const result = await currentSession.directory(target, force)
    if (!canReadConnection(connectionId) || request !== requestSeq || store.desktopId !== desktopId)
      return false
    const prevPath = loadedPath.value
    path.value = result.path
    loadedPath.value = result.path
    if (!editingPath.value) pathInput.value = result.path
    snapshot.value = result
    visibleLimit.value = 200
    if (prevPath !== result.path || !result.entries.some(entry => entry.path === selectedPath.value)) {
      selectedPath.value = null
    }
    if (targetHistoryIndex !== undefined) historyIndex.value = targetHistoryIndex
    else if (recordHistory && !more && result.path) {
      const currentAtIdx = historyStack.value[historyIndex.value]
      if (currentAtIdx !== result.path) {
        const nextStack = historyStack.value.slice(0, historyIndex.value + 1)
        nextStack.push(result.path)
        historyStack.value = nextStack
        historyIndex.value = nextStack.length - 1
      }
    }
    return true
  } catch (err) {
    if (canReadConnection(connectionId) && request === requestSeq) {
      notifyError(`无法读取 ${target || '用户主目录'}：${err instanceof Error ? err.message : '读取失败'}。${loadedPath.value ? '已保留上次成功目录。' : ''}`)
      if (!more) {
        path.value = loadedPath.value
      }
    }
    return false
  } finally {
    if (request === requestSeq) { busy.value = false; refreshing.value = false; loadingMore.value = false }
  }
}

async function goBack() {
  if (!canGoBack.value) return
  const index = historyIndex.value - 1
  const target = historyStack.value[index]
  if (target) await load(target, false, false, index)
}

async function goForward() {
  if (!canGoForward.value) return
  const index = historyIndex.value + 1
  const target = historyStack.value[index]
  if (target) await load(target, false, false, index)
}

async function goUp() {
  if (!canGoUp.value) return
  const parent = path.value.split('/').slice(0, -1).join('/') || '/'
  await load(parent)
}

async function startEditingPath() {
  if (refreshing.value) return
  pathInput.value = path.value
  editingPath.value = true
  await nextTick()
  pathInputEl.value?.focus()
  pathInputEl.value?.select()
}

function cancelEditingPath() {
  pathInput.value = path.value
  editingPath.value = false
}

async function submitPathInput() {
  if (refreshing.value) return
  const target = pathInput.value.trim()
  if (!target) {
    cancelEditingPath()
    return
  }
  editingPath.value = false
  await load(target)
}

function applyFilter() { appliedFilter.value = filter.value.trim(); visibleLimit.value = 200 }
function toggleSort(key: SortKey) {
  if (activeSort.value !== key) { activeSort.value = key; sort.value = key; order.value = 'asc' }
  else if (order.value === 'asc') order.value = 'desc'
  else { activeSort.value = null; sort.value = 'name'; order.value = 'asc' }
  visibleLimit.value = 200
}

function toggleHiddenChange() {
  store.setFilesShowHidden(showHidden.value)
}

function resizeStart(event: PointerEvent, index: number) {
  if (event.button !== 0 || !(event.currentTarget instanceof HTMLElement)) return
  event.preventDefault()
  event.stopPropagation()
  const measured = event.currentTarget.closest('table')?.querySelectorAll('th')
  if (measured?.length === columnWidths.value.length) columnWidths.value = Array.from(measured, cell => Math.round(cell.getBoundingClientRect().width))
  resize = { index, start: event.clientX, width: columnWidths.value[index], pointer: event.pointerId, target: event.currentTarget }
  event.currentTarget.setPointerCapture(event.pointerId)
}
function resizeMove(event: PointerEvent) {
  if (!resize || event.pointerId !== resize.pointer) return
  columnWidths.value[resize.index] = Math.min(4096, Math.max(columnMinimums[resize.index], Math.round(resize.width + event.clientX - resize.start)))
}
function resizeEnd(event?: PointerEvent) {
  if (!resize || (event && event.pointerId !== resize.pointer)) return
  const finished = resize
  resize = null
  if (finished.target.hasPointerCapture(finished.pointer)) finished.target.releasePointerCapture(finished.pointer)
}
function resizeKey(event: KeyboardEvent, index: number) {
  if (!['ArrowLeft', 'ArrowRight', 'Home'].includes(event.key)) return
  event.preventDefault(); event.stopPropagation()
  columnWidths.value[index] = event.key === 'Home' ? columnMinimums[index] : Math.min(4096, Math.max(columnMinimums[index], columnWidths.value[index] + (event.key === 'ArrowLeft' ? -16 : 16)))
}

function selectEntry(entry: FileEntryDto) {
  selectedPath.value = entry.path || entry.name
}

async function open(entry: FileEntryDto, forcedApp?: 'editor' | 'viewer' | 'properties') {
  if (!store.desktopId || !store.activeConnection || !canReadConnection() || entry.unsupportedName) return
  if (forcedApp === 'properties') { store.openAppWindow('properties', { path: entry.path, entry }); return }
  if (!forcedApp && entry.kind !== 'directory' && entry.kind !== 'symlink' && !fileViewer(entry.path)) return
  const connectionId = store.activeConnection.connectionId
  const navigationRequest = requestSeq
  try {
    const { entry: current, kind, path: target } = await statFileOpenTarget(store.desktopId, connectionId, entry.path, context)
    if (!canReadConnection(connectionId) || navigationRequest !== requestSeq) return
    if (kind === 'directory' && !forcedApp) {
      await load(target)
    } else if (kind === 'file') {
      const targetApp = forcedApp === 'editor' || forcedApp === 'viewer'
        ? forcedApp
        : await resolveFileOpen(store.desktopId, connectionId, target, context)
      if (!canReadConnection(connectionId) || navigationRequest !== requestSeq) return
      if (targetApp) store.openAppWindow(targetApp, { path: target, entry: current })
    }
  } catch (err) {
    if (canReadConnection(connectionId)) notifyError(err instanceof Error ? err.message : '无法打开')
  }
}

function triggerUploadPicker() {
  if (!canWrite.value) return
  uploadInputEl.value?.click()
}

function upload(event: Event) {
  const input = event.target as HTMLInputElement
  if (canWrite.value) enqueue(Array.from(input.files || []))
  input.value = ''
}

function enqueue(files: File[]) {
  if (!canWrite.value || !store.desktopId || !store.activeConnection) return
  uploads.enqueue(files, { desktopId: store.desktopId, connectionId: store.activeConnection.connectionId, directory: loadedPath.value })
}
function dragOver(event: DragEvent) {
  if (!event.dataTransfer?.types.includes('Files')) return
  event.preventDefault()
  event.stopPropagation()
  dragging.value = canWrite.value
  event.dataTransfer.dropEffect = canWrite.value ? 'copy' : 'none'
}
function dropFiles(event: DragEvent) {
  event.preventDefault()
  event.stopPropagation()
  dragging.value = false
  if (!canWrite.value || !event.dataTransfer) return
  // Inspect only files dropped inside this successful directory, never globally.
  const items = Array.from(event.dataTransfer.items || [])
  if (items.some(item => item.webkitGetAsEntry?.()?.isDirectory)) {
    notifyError('不支持上传文件夹，请选择普通文件')
    return
  }
  enqueue(Array.from(event.dataTransfer.files))
}
function nextDefaultCreateName(kind: 'file' | 'directory'): string {
  const existingNames = new Set((snapshot.value?.entries || []).map(entry => entry.name))
  if (kind === 'file') {
    const base = '新建文件.txt'
    if (!existingNames.has(base)) return base
    let index = 2
    while (existingNames.has(`新建文件 (${index}).txt`)) index++
    return `新建文件 (${index}).txt`
  }
  const base = '新建文件夹'
  if (!existingNames.has(base)) return base
  let index = 2
  while (existingNames.has(`新建文件夹 (${index})`)) index++
  return `新建文件夹 (${index})`
}
function cancelCreate() {
  if (creating.value) return
  createKind.value = null
  createName.value = ''
  createError.value = ''
}
async function beginCreate(kind: 'file' | 'directory') {
  if (!canWrite.value) return
  createKind.value = kind
  createName.value = nextDefaultCreateName(kind)
  createError.value = ''
  await nextTick()
  createInputEl.value?.focus()
  createInputEl.value?.select()
}
function blurCreate() {
  if (creating.value || !createKind.value) return
  void submitCreate()
}async function submitCreate() {
  if (!canWrite.value || !createKind.value) return
  const name = createName.value.trim()
  if (!name || /[/\u0000\uFFFD]/.test(name) || ['.', '..'].includes(name)) {
    createError.value = '请输入单个有效名称，不含 /'
    notifyError(createError.value)
    return
  }
  const directory = loadedPath.value
  const connectionId = store.activeConnection?.connectionId
  const currentSession = session.value
  creating.value = true
  createError.value = ''
  try {
    const op = await store.createFileEntry(props.windowId, { directory, name, kind: createKind.value })
    if (!canReadConnection(connectionId)) return
    const target = String(op.result?.path || `${directory.replace(/\/$/, '')}/${name}`)
    if (op.state !== 'succeeded') {
      createKind.value = null
      currentSession?.stalePaths.add(directory)
      notifyNotice(`创建结果未确认：${target}。请刷新核对，不要重复创建。`)
      return
    }
    notice.value = `已创建：${target}`
    const created = op.result?.entry as FileEntryDto | undefined
    try {
      const createdEntry = created || await statRemotePath(store.desktopId!, connectionId!, target, context)
      if (!canReadConnection(connectionId)) return
      if (currentSession && createdEntry && currentSession === session.value) currentSession.updateEntry(directory, createdEntry)
      else currentSession?.stalePaths.add(directory)
    } catch { currentSession?.stalePaths.add(directory) }
    createKind.value = null
    if (loadedPath.value === directory && path.value === directory) {
      await nextTick()
      const createdEntry = filteredEntries.value.find(entry => entry.path === target || entry.name === name)
      if (createdEntry) selectedPath.value = createdEntry.path
      else notifyNotice(`已创建：${target}（新项目未显示在当前页，请核对筛选、隐藏项或后续分页）`)
    }
  } catch (err) {
    if (canReadConnection(connectionId)) {
      createError.value = err instanceof Error ? err.message : '创建失败，请刷新核对'
      notifyError(createError.value)
    }
  } finally { creating.value = false }
}

const renamingEntry = computed(() => entries.value.find(entry => entry.path === renamePath.value) || null)
const visibleRows = computed(() => entries.value.filter(entry => entry.path !== renamePath.value))

function beginRename(entry: FileEntryDto) {
  if (!canWrite.value || entry.unsupportedName) return
  selectEntry(entry)
  renamePath.value = entry.path
  renameName.value = entry.name
  renameError.value = ''
  void nextTick(() => {
    renameInputEl.value?.focus()
    renameInputEl.value?.select()
  })
}
function cancelRename() {
  if (renaming.value) return
  renamePath.value = ''
  renameName.value = ''
  renameError.value = ''
}
function blurRename() {
  if (renaming.value || !renamePath.value) return
  void submitRename()
}
async function submitRename() {
  const entry = renamingEntry.value
  const parentDir = renamePath.value.slice(0, renamePath.value.lastIndexOf('/')) || '/'
  if (!entry || renaming.value) return
  const newName = renameName.value.trim()
  if (newName === entry.name) { cancelRename(); return }
  if (!newName || /[/\u0000\uFFFD]/.test(newName) || ['.', '..'].includes(newName)) {
    renameError.value = '请输入单个有效名称，不能包含 /'
    notifyError(renameError.value)
    return
  }
  const connectionId = store.activeConnection?.connectionId
  const currentSession = session.value
  renaming.value = true
  renameError.value = ''
  try {
    const op = await store.renameFileEntry(props.windowId, entry.path, parentDir, newName)
    if (!canReadConnection(connectionId)) return
    const newEntry = op.result?.entry as FileEntryDto | undefined
    if (currentSession && currentSession === session.value) {
      currentSession.removeEntry(parentDir, entry.path)
      if (newEntry) currentSession.updateEntry(parentDir, newEntry)
      else currentSession.stalePaths.add(parentDir)
    }
    renamePath.value = ''
    renameName.value = ''
    if (selectedPath.value === entry.path) selectedPath.value = String(op.result?.path || `${parentDir}/${newName}`)
    notice.value = `已重命名：${op.result?.path || `${parentDir}/${newName}`}`
  } catch (err) {
    if (canReadConnection(connectionId)) {
      renameError.value = err instanceof Error ? err.message : '重命名失败，请刷新核对'
      notifyError(renameError.value)
    }
    renaming.value = false
  }
}

async function download(entry: FileEntryDto) {
  if (!store.desktopId || !store.activeConnection || !canReadConnection())
    return
  const connectionId = store.activeConnection.connectionId
  try {
    const operation = await sharedDesktopRuntime.triggerBrowserDownload(store.desktopId, connectionId, entry.path)
    if (canReadConnection(connectionId)) store.upsertOperation(operation)
  } catch (err) {
    if (canReadConnection(connectionId)) notifyError(err instanceof Error ? err.message : '下载失败')
  }
}

function summarizeDeniedNames(names: string[]): string {
  const unique = [...new Set(names.filter(Boolean))]
  if (!unique.length) return '无权限操作'
  if (unique.length === 1) return `无权限操作：“${unique[0]}”`
  return `“${unique[0]}”等 ${unique.length} 个文件或目录无权限操作`
}

function checkLocalPermissions(entry: FileEntryDto, mode: 'copy' | 'cut' | 'delete'): string | null {
  const currentSession = session.value
  const denied: string[] = []
  const parentDir = entry.path.slice(0, entry.path.lastIndexOf('/')) || '/'
  if (mode === 'delete' || mode === 'cut') {
    const parentInParent = (() => {
      const grandParent = parentDir.slice(0, parentDir.lastIndexOf('/')) || '/'
      return currentSession?.peek(grandParent)?.entries.find((item) => item.path === parentDir)
    })()
    if (parentInParent && parentInParent.writable === false) {
      denied.push(entry.name)
    }
  }
  function walk(curr: FileEntryDto) {
    if (mode === 'copy' && curr.kind === 'file' && curr.readable === false) {
      denied.push(curr.name)
    }
    if (curr.kind === 'directory') {
      if (curr.readable === false || (mode === 'delete' && curr.writable === false)) {
        denied.push(curr.name)
        return
      }
      const cached = currentSession?.peek(curr.path)
      if (cached) {
        for (const child of cached.entries) {
          if ((mode === 'delete' || mode === 'cut') && curr.writable === false) {
            denied.push(child.name)
          }
          walk(child)
        }
      }
    }
  }
  walk(entry)
  return denied.length ? summarizeDeniedNames(denied) : null
}

function handleCopyEntry(entry: FileEntryDto) {
  if (!canReadConnection() || entry.unsupportedName) return
  error.value = ''
  notice.value = ''
  const deniedMsg = checkLocalPermissions(entry, 'copy')
  if (deniedMsg) {
    notifyError(deniedMsg)
    return
  }
  store.setFileClipboard('copy', entry)
  notice.value = `已复制：${entry.name}`
}

function handleCutEntry(entry: FileEntryDto) {
  if (!canWrite.value || entry.unsupportedName) return
  error.value = ''
  notice.value = ''
  const deniedMsg = checkLocalPermissions(entry, 'cut')
  if (deniedMsg) {
    notifyError(deniedMsg)
    return
  }
  store.setFileClipboard('cut', entry)
  notice.value = `已剪切：${entry.name}（粘贴后移动）`
}

async function handlePasteToDirectory(targetDir = loadedPath.value) {
  if (!canPaste.value || !targetDir || !store.fileClipboard) return
  error.value = ''
  notice.value = ''
  const clip = store.fileClipboard
  const deniedMsg = checkLocalPermissions(clip.entry, clip.mode)
  if (deniedMsg) {
    notifyError(deniedMsg)
    return
  }
  const connectionId = store.activeConnection?.connectionId
  const currentSession = session.value
  const srcParent = clip.entry.path.slice(0, clip.entry.path.lastIndexOf('/')) || '/'
  try {
    const op = await store.pasteFileClipboard(props.windowId, targetDir)
    if (!canReadConnection(connectionId)) return
    const destPath = String(op.result?.path || `${targetDir.replace(/\/$/, '')}/${clip.entry.name}`)
    const pastedEntry = op.result?.entry as FileEntryDto | undefined
    if (currentSession && currentSession === session.value) {
      if (pastedEntry) currentSession.updateEntry(targetDir, pastedEntry)
      else currentSession.stalePaths.add(targetDir)
      if (clip.mode === 'cut' && srcParent !== targetDir) {
        currentSession.removeEntry(srcParent, clip.entry.path)
      }
    }
    notice.value = `${clip.mode === 'cut' ? '已移动' : '已粘贴'}：${destPath}`
    if (targetDir === loadedPath.value) {
      await nextTick()
      selectedPath.value = destPath
    }
  } catch (err) {
    if (canReadConnection(connectionId)) notifyError(err instanceof Error ? err.message : '粘贴失败')
  }
}

async function handleDeleteEntry(entry: FileEntryDto) {
  if (!canWrite.value || entry.unsupportedName) return
  error.value = ''
  notice.value = ''
  const deniedMsg = checkLocalPermissions(entry, 'delete')
  if (deniedMsg) {
    notifyError(deniedMsg)
    return
  }
  const connectionId = store.activeConnection?.connectionId
  const currentSession = session.value
  try {
    await ElMessageBox.confirm(
      `确认删除${entry.kind === 'directory' ? '文件夹' : '文件'}“${entry.name}”吗？此操作不可撤销。`,
      '删除确认',
      {
        confirmButtonText: '删除',
        cancelButtonText: '取消',
        closeOnClickModal: false,
        // Confirm stays loading until the remote delete finished and the row
        // is gone from the cached listing; only then the dialog closes.
        beforeClose: (action, instance, done) => {
          if (action !== 'confirm') { done(); return }
          instance.confirmButtonLoading = true
          void (async () => {
            const parentDir = entry.path.slice(0, entry.path.lastIndexOf('/')) || '/'
            try {
              await store.deleteFileEntry(props.windowId, entry.path)
              if (!canReadConnection(connectionId)) { done(); return }
              if (currentSession && currentSession === session.value) {
                currentSession.removeEntry(parentDir, entry.path)
              }
              if (selectedPath.value === entry.path) selectedPath.value = null
              notice.value = `已删除：${entry.name}`
              done()
            } catch (err) {
              instance.confirmButtonLoading = false
              if (canReadConnection(connectionId)) notifyError(err instanceof Error ? err.message : '删除失败')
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

function openEntryContextMenu(event: MouseEvent | KeyboardEvent, entry: FileEntryDto) {
  event.preventDefault()
  event.stopPropagation()
  selectEntry(entry)
  const isDir = entry.kind === 'directory' || entry.targetKind === 'directory'
  const isFile = entry.kind === 'file' || entry.targetKind === 'file'
  const defaultApp = isFile ? fileViewer(entry.path) : null
  const canOpen = isDir || !!defaultApp || entry.kind === 'symlink'
  const items: DesktopContextMenuItem[] = canOpen ? [
    {
      id: 'entry-open',
      label: isDir ? '打开目录' : '打开',
      icon: isDir ? 'folder' : 'file',
      disabled: !!entry.unsupportedName,
      disabledReason: '文件名编码无法无损表示',
      dividerAfter: !isFile && !isDir,
      action: () => open(entry)
    }
  ] : []

  if (isDir && !entry.unsupportedName) {
    items.push({
      id: 'entry-open-terminal',
      label: '在此处打开终端',
      icon: 'terminal',
      dividerAfter: true,
      action: () => {
        store.openAppWindow('terminal', { path: entry.resolvedPath || entry.path }, true)
      }
    })
  } else if (isFile && !entry.unsupportedName) {
    items.push(fileOpenWithMenu(['editor', 'viewer'] as const, app => open(entry, app)))
    items.push({
      id: 'entry-download',
      label: '下载到本地',
      icon: 'download',
      dividerAfter: true,
      action: () => download(entry)
    })
  } else if (items.length) {
    items[items.length - 1].dividerAfter = true
  }

  const nameReason = entry.unsupportedName ? '文件名编码无法无损表示' : undefined
  const writeReason = nameReason || (!canWrite.value ? '当前目录暂不可写' : undefined)
  const quickActions: DesktopContextMenuQuickAction[] = [
    {
      id: 'entry-copy',
      label: '复制',
      icon: 'copy',
      disabled: !!nameReason,
      disabledReason: nameReason,
      action: () => handleCopyEntry(entry)
    },
    pasteMenuAction('entry-paste-into', entry.resolvedPath || entry.path, isDir ? nameReason : '只能粘贴到文件夹'),
    {
      id: 'entry-cut',
      label: '剪切',
      icon: 'cut',
      disabled: !!writeReason,
      disabledReason: writeReason,
      action: () => handleCutEntry(entry)
    },
    {
      id: 'entry-delete',
      label: '删除',
      icon: 'trash',
      danger: true,
      disabled: !!writeReason,
      disabledReason: writeReason,
      action: () => handleDeleteEntry(entry)
    },
    {
      id: 'entry-rename',
      label: '重命名',
      icon: 'rename',
      disabled: !!writeReason,
      disabledReason: writeReason,
      action: () => beginRename(entry)
    }
  ]
  items.push({
    id: 'entry-props',
    label: '属性',
    icon: 'viewer',
    disabled: !!entry.unsupportedName,
    action: () => {
      store.openAppWindow('properties', { path: entry.path, entry })
    }
  })

  openFileContextMenu({
    ...menuPoint(event),
    title: entry.name,
    quickActions,
    items,
    returnFocusEl: event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  })
}

async function openShortcutContextMenu(event: MouseEvent, dir: ShortcutDirectoryDto) {
  event.preventDefault()
  event.stopPropagation()
  const point = menuPoint(event)
  const returnFocusEl = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  const targetPath = dir.path
  const items: DesktopContextMenuItem[] = [
    {
      id: `shortcut-open-${dir.id}`,
      label: '打开目录',
      icon: 'folder',
      action: () => navigateShortcut(dir)
    },
    {
      id: `shortcut-open-terminal-${dir.id}`,
      label: '在此处打开终端',
      icon: 'terminal',
      disabled: !targetPath,
      dividerAfter: true,
      action: () => {
        if (targetPath) store.openAppWindow('terminal', { path: targetPath }, true)
      }
    },
    {
      id: `shortcut-props-${dir.id}`,
      label: '属性',
      icon: 'viewer',
      disabled: !targetPath || !store.desktopId || !store.activeConnection,
      action: () => openDirectoryProperties(targetPath)
    }
  ]
  openFileContextMenu({
    ...point,
    title: dir.label,
    quickActions: [pasteMenuAction(`shortcut-paste-${dir.id}`, targetPath, targetPath ? undefined : '目录路径不可用')],
    items,
    returnFocusEl
  })
}

function pasteMenuAction(id: string, targetPath: string, targetReason?: string): DesktopContextMenuQuickAction {
  const disabledReason = targetReason ?? pasteBlockedReason.value
  return { id, label: '粘贴', icon: 'paste', disabled: !!disabledReason, disabledReason, action: () => handlePasteToDirectory(targetPath) }
}

function menuPoint(event: MouseEvent | KeyboardEvent) {
  const target = event.currentTarget
  if (target instanceof HTMLElement && (!('clientX' in event) || (target.tagName === 'BUTTON' && event.type !== 'contextmenu'))) {
    const bounds = target.getBoundingClientRect()
    return { x: bounds.left, y: bounds.bottom }
  }
  return { x: 'clientX' in event ? event.clientX : 0, y: 'clientY' in event ? event.clientY : 0 }
}

function openFileContextMenu(options: Parameters<typeof openDesktopContextMenu>[0]) {
  const currentSession = session.value, request = requestSeq
  const current = () => canReadConnection() && currentSession === session.value && request === requestSeq
  const bindAction = (item: DesktopContextMenuItem) => item.action
    ? () => { if (current() && !item.disabled) return item.action?.() }
    : undefined
  const bind = (item: DesktopContextMenuItem): DesktopContextMenuItem => ({ ...item,
    children: item.children?.map(bind),
    action: bindAction(item)
  })
  openDesktopContextMenu({ ...options,
    quickActions: options.quickActions?.map(item => ({ ...item, action: bindAction(item) })),
    items: options.items.map(bind)
  })
}
async function openDirectoryProperties(targetPath: string | null) {
  if (!targetPath || !store.desktopId || !store.activeConnection || !canReadConnection()) return
  const id = store.activeConnection.connectionId
  try {
    const entry = await statRemotePath(store.desktopId, id, targetPath, context)
    if (canReadConnection(id)) store.openAppWindow('properties', { path: targetPath, entry })
  } catch (err) { if (canReadConnection(id)) notifyError(err instanceof Error ? err.message : '无法读取目录属性') }
}

function openBlankContextMenu(event: MouseEvent) {
  event.preventDefault()
  event.stopPropagation()
  const point = menuPoint(event)
  const returnFocusEl = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  const items: DesktopContextMenuItem[] = [
    {
      id: 'dir-refresh',
      label: '刷新当前目录',
      icon: 'refresh',
      disabled: busy.value || refreshing.value || !path.value || !store.isConnected || store.closePending,
      action: () => refreshDirectory()
    },
    {
      id: 'dir-open-terminal',
      label: '在此处打开终端',
      icon: 'terminal',
      disabled: !loadedPath.value || !store.isConnected || store.closePending,
      dividerAfter: true,
      action: () => {
        if (loadedPath.value) store.openAppWindow('terminal', { path: loadedPath.value }, true)
      }
    },
    { id: 'dir-new-file', label: '新建文件', icon: 'file', disabled: !canWrite.value, action: () => beginCreate('file') },
    { id: 'dir-new-folder', label: '新建文件夹', icon: 'folder', disabled: !canWrite.value, dividerAfter: true, action: () => beginCreate('directory') },
    { id: 'dir-upload', label: '选择待上传文件', icon: 'upload', disabled: !canWrite.value, dividerAfter: true, action: () => triggerUploadPicker() },
    {
      id: 'dir-props',
      label: '属性',
      icon: 'viewer',
      disabled: !loadedPath.value || !store.desktopId || !store.activeConnection,
      action: () => openDirectoryProperties(loadedPath.value)
    }
  ]

  openFileContextMenu({
    ...point,
    title: path.value || '文件管理器',
    quickActions: [pasteMenuAction('dir-paste', loadedPath.value)],
    items,
    returnFocusEl
  })
}

onMounted(async () => {
  showHidden.value = store.filesShowHidden
  const discovery = loadShortcuts()
  const initialTarget = props.path || resolvedHomePath.value
  const initialLoad = initialTarget ? load(initialTarget) : null
  const initialRequest = requestSeq
  const home = await discovery
  if (disposed) return
  if (!props.path && requestSeq === initialRequest && home && home !== initialTarget) await load(home)
  else if (initialLoad) await initialLoad
  else if (!home) notifyError('无法确定用户目录，请输入有权限访问的绝对路径')
})

watch(() => [store.configurationIdentity, store.desktopId, store.activeConnection?.connectionId], () => {
  requestSeq++
  busy.value = false
  loadingMore.value = false
  refreshing.value = false
  snapshot.value = null
  historyStack.value = []
  historyIndex.value = -1
  loadedPath.value = ''
  path.value = ''
  selectedPath.value = null
  createKind.value = null
  createName.value = ''; createError.value = ''; notice.value = ''; error.value = ''
}, { flush: 'sync' })

onBeforeUnmount(() => {
  disposed = true
  requestSeq++
  resizeEnd()
})
</script>

<template>
  <div class="files-app">
    <header class="explorer-topbar">
      <div class="nav-buttons">
        <button
          type="button"
          class="icon-btn"
          :disabled="!canGoBack"
          title="后退"
          aria-label="后退"
          @click="goBack"
        >
          ←
        </button>
        <button
          type="button"
          class="icon-btn"
          :disabled="!canGoForward"
          title="前进"
          aria-label="前进"
          @click="goForward"
        >
          →
        </button>
        <button
          type="button"
          class="icon-btn"
          :disabled="!canGoUp"
          title="上级目录"
          aria-label="上级目录"
          @click="goUp"
        >
          ↑
        </button>
        <button
          type="button"
          class="icon-btn"
          :disabled="refreshing || (!resolvedHomePath && !store.activeConnection?.homePath)"
          :title="resolvedHomePath || store.activeConnection?.homePath || '无法确定用户主目录'"
          aria-label="打开主目录"
          @click="load(resolvedHomePath || store.activeConnection?.homePath || '')"
        >
          <DesktopIcon name="home" :size="16" />
        </button>
      </div>

      <div class="address-area">
        <form v-if="editingPath" class="address-form" @submit.prevent="submitPathInput">
          <input
            ref="pathInputEl"
            v-model="pathInput"
            enterkeyhint="go"
            autocapitalize="off"
            :spellcheck="false"
            :disabled="refreshing"
            aria-label="目录路径"
            placeholder="输入绝对路径，如 /home/ubuntu"
            @keydown.esc.stop="cancelEditingPath"
            @blur="cancelEditingPath"
          />
        </form>
        <button v-else type="button" class="address-display" :disabled="refreshing" aria-label="目录路径，单击编辑" @click="startEditingPath">
          <template v-if="path">
            <span class="path-segment is-root" role="link" tabindex="0" title="跳转到 /" @click.stop="!refreshing && load('/')" @keydown.enter.stop.prevent="!refreshing && load('/')">/</span><template v-for="(seg, idx) in pathSegments" :key="seg.target"><span v-if="idx > 0" class="path-sep">/</span><span class="path-segment" role="link" tabindex="0" :title="`跳转到 ${seg.target}`" @click.stop="!refreshing && load(seg.target)" @keydown.enter.stop.prevent="!refreshing && load(seg.target)">{{ seg.name }}</span></template>
          </template>
          <span v-else class="path-placeholder">输入绝对路径</span>
        </button>
      </div>

      <form class="filter-form" @submit.prevent="applyFilter">
        <input
          v-model="filter"
          type="search"
          placeholder="筛选当前目录…"
          aria-label="过滤当前目录"
        />
        <button type="submit" class="icon-btn filter-submit" aria-label="应用当前目录筛选" title="筛选（Enter）">→</button>
      </form>

      <div class="top-actions">
        <button type="button" class="icon-btn" aria-label="文件操作菜单" title="文件操作" aria-haspopup="menu" @click="openBlankContextMenu">⋯</button>
        <button
          type="button"
          class="upload-btn"
          aria-label="上传文件"
          title="选择本地文件上传到当前目录"
          :disabled="!canWrite"
          @click="triggerUploadPicker"
        >
          <DesktopIcon name="upload" :size="15" />
          <span>上传文件</span>
        </button>
      </div>
    </header>
    <input ref="uploadInputEl" class="file-picker" type="file" multiple aria-label="选择待上传文件" :disabled="!canWrite" @change="upload" />

    <div class="explorer-body">
      <aside class="shortcut-sidebar" aria-label="快捷访问目录" @contextmenu.prevent.stop>
        <div class="shortcut-group">
          <span class="shortcut-heading">快捷目录</span>
          <div v-if="homeShortcut" class="shortcut-home-row">
            <button
              type="button"
              class="shortcut-expand-btn"
              :aria-expanded="homeChildrenExpanded"
              :aria-label="homeChildrenExpanded ? '收起用户目录子项' : '展开用户目录子项'"
              :title="homeChildrenExpanded ? '收起子目录' : '展开子目录'"
              @click.stop="homeChildrenExpanded = !homeChildrenExpanded"
            >
              <DesktopIcon
                name="chevron"
                :size="12"
                :class="{ 'is-collapsed': !homeChildrenExpanded }"
              />
            </button>
            <button
              type="button"
              class="shortcut-item is-home-root"
              :class="{ 'is-active': !!homeShortcut.path && path === homeShortcut.path }"
              :disabled="refreshing"
              :aria-current="homeShortcut.path && path === homeShortcut.path ? 'location' : undefined"
              :title="homeShortcut.path"
              @click="navigateShortcut(homeShortcut)"
              @contextmenu="openShortcutContextMenu($event, homeShortcut)"
            >
              <DesktopIcon name="home" :size="16" />
              <span class="shortcut-label">{{ homeShortcut.label }}</span>
              <span
                v-if="homeShortcut.availability === 'unknown'"
                class="shortcut-pending"
                :title="homeShortcut.reason || '目录待核验'"
                aria-label="目录待核验"
              >·</span>
            </button>
          </div>
          <div v-if="homeChildrenExpanded" class="shortcut-children">
            <button
              v-for="dir in childShortcuts"
              :key="dir.id"
              type="button"
              class="shortcut-item is-child"
              :class="{ 'is-active': !!dir.path && path === dir.path }"
              :disabled="refreshing"
              :aria-current="dir.path && path === dir.path ? 'location' : undefined"
              :title="dir.path"
              @click="navigateShortcut(dir)"
              @contextmenu="openShortcutContextMenu($event, dir)"
            >
              <DesktopIcon name="folder" :size="16" />
              <span class="shortcut-label">{{ dir.label }}</span>
              <span
                v-if="dir.availability === 'unknown'"
                class="shortcut-pending"
                :title="dir.reason || '目录待核验'"
                aria-label="目录待核验"
              >·</span>
            </button>
          </div>
        </div>

      </aside>

      <div class="file-list-pane" :class="{ 'is-drop-target': dragging }" :aria-busy="busy || refreshing" @contextmenu="openBlankContextMenu" @dragover="dragOver" @dragleave="dragging = false" @drop="dropFiles">
        <div v-if="refreshing" class="refresh-overlay" role="status" aria-live="polite">
          <span class="loading-spinner" aria-hidden="true">
            <DesktopIcon name="loader" :size="24" />
          </span>
          <span class="loading-text">正在刷新当前目录…</span>
        </div>
        <p v-if="dragging && !busy" class="drop-hint">放入待上传列表 · 目标：{{ loadedPath }}</p>
        <table v-if="view === 'table'" class="file-table">
          <colgroup><col v-for="(width, index) in columnWidths" :key="index" :style="{ width: `${width}px` }" /></colgroup>
          <thead>
            <tr>
              <th v-for="(column, index) in columns" :key="column.key" scope="col" :aria-sort="activeSort === column.key ? (order === 'asc' ? 'ascending' : 'descending') : 'none'">
                <button type="button" class="sort-button" @click="toggleSort(column.key)">{{ column.label }} <span aria-hidden="true">{{ activeSort === column.key ? (order === 'asc' ? '↑' : '↓') : '' }}</span></button>
                <span class="column-resizer" role="separator" tabindex="0" aria-orientation="vertical" :aria-label="`调整${column.label}列宽`" :aria-valuenow="columnWidths[index]" :aria-valuemin="columnMinimums[index]" :aria-valuemax="4096" @pointerdown="resizeStart($event, index)" @pointermove="resizeMove" @pointerup="resizeEnd" @pointercancel="resizeEnd" @lostpointercapture="resizeEnd" @keydown="resizeKey($event, index)" @click.stop @dblclick.stop />
              </th>
            </tr>
          </thead>
          <tbody v-if="!busy">
            <tr v-if="createKind" class="create-entry-row is-selected" @contextmenu.stop>
              <td class="name-cell">
                <form class="create-form" @submit.prevent="submitCreate">
                  <span class="create-entry-icon">
                    <DesktopIcon :name="createKind === 'directory' ? 'folder' : 'file'" :size="16" />
                    <span v-if="creating" class="icon-loading-overlay" aria-hidden="true">
                      <DesktopIcon name="loader" class="loading-spinner" :size="12" />
                    </span>
                  </span>
                  <input
                    :id="`create-${windowId || 'file'}`"
                    ref="createInputEl"
                    v-model="createName"
                    class="create-inline-input"
                    required
                    :disabled="creating"
                    :aria-label="createKind === 'file' ? '新建文件名' : '新建文件夹名'"
                    :aria-invalid="!!createError"
                    @blur="blurCreate"
                    @keydown.esc.stop.prevent="cancelCreate"
                  />
                </form>
              </td>
              <td>{{ createKind === 'directory' ? '文件夹' : '文件' }}</td>
              <td class="num-cell">—</td>
              <td class="num-cell">{{ creating ? '正在创建…' : '新建中' }}</td>
            </tr>
            <tr v-if="renamePath" class="create-entry-row is-selected" @contextmenu.stop>
              <td class="name-cell">
                <form class="create-form" @submit.prevent="submitRename">
                  <span class="create-entry-icon">
                    <DesktopIcon
                      :name="renamingEntry && (renamingEntry.kind === 'directory' || renamingEntry.targetKind === 'directory') ? 'folder' : 'file'"
                      :size="16"
                    />
                    <span v-if="renaming" class="icon-loading-overlay" aria-hidden="true">
                      <DesktopIcon name="loader" class="loading-spinner" :size="12" />
                    </span>
                  </span>
                  <input
                    ref="renameInputEl"
                    v-model="renameName"
                    class="create-inline-input"
                    required
                    :disabled="renaming"
                    :aria-label="`重命名：${renameName}`"
                    :aria-invalid="!!renameError"
                    @blur="blurRename"
                    @keydown.esc.stop.prevent="cancelRename"
                  />
                </form>
              </td>
              <td>{{ renamingEntry && (renamingEntry.kind === 'directory' || renamingEntry.targetKind === 'directory') ? '文件夹' : '文件' }}</td>
              <td class="num-cell">—</td>
              <td class="num-cell">{{ renaming ? '正在重命名…' : '重命名中' }}</td>
            </tr>
            <tr
              v-for="entry in visibleRows"
              :key="entry.path || entry.name"
              data-entry-row
              tabindex="0"
              :class="{ 'is-selected': selectedPath === (entry.path || entry.name) }"
              :aria-selected="selectedPath === (entry.path || entry.name)"
              @click="selectEntry(entry)"
              @dblclick="open(entry)"
              @keydown.enter.prevent="open(entry)"
              @keydown.space.prevent="selectEntry(entry)"
              @keydown.shift.f10.prevent="openEntryContextMenu($event, entry)"
              @contextmenu="openEntryContextMenu($event, entry)"
            >
              <td class="name-cell" :title="entry.name"><div class="name-content">
                <DesktopIcon :name="fileIcon(entry)" :size="16" />
                <span class="entry-name">{{ entry.name }}</span>
                <span v-if="entry.unsupportedName" class="unsupported-hint">
                  文件名无法无损表示，请用终端
                </span>
              </div></td>
              <td>{{ fileKindLabel(entry.kind) }}</td>
              <td class="num-cell">{{ formatFileSize(entry.size, entry.kind) }}</td>
              <td class="num-cell">{{ formatTime(entry.mtime) }}</td>
            </tr>
          </tbody>
        </table>
        <div v-if="busy" class="content-state is-loading" role="status">
          <span class="loading-spinner" aria-hidden="true">
            <DesktopIcon name="loader" :size="24" />
          </span>
          <span class="loading-text">正在翻箱倒柜找文件中，马上就好…</span>
        </div>
        <template v-else>
        <ul v-if="view === 'grid' && (entries.length || createKind)" class="file-grid" aria-label="类型图标与文件名">
          <li v-if="createKind" class="create-grid-item" @contextmenu.stop>
            <form class="file-tile is-selected create-form" @submit.prevent="submitCreate">
              <DesktopIcon :name="createKind === 'directory' ? 'folder' : 'file'" :size="40" />
              <input
                :id="`create-${windowId || 'file'}`"
                ref="createInputEl"
                v-model="createName"
                class="create-inline-input"
                required
                :disabled="creating"
                :aria-label="createKind === 'file' ? '新建文件名' : '新建文件夹名'"
                :aria-invalid="!!createError"
                @blur="blurCreate"
                @keydown.esc.stop.prevent="cancelCreate"
              />
            </form>
          </li>
          <li v-for="entry in entries" :key="entry.path">
            <button type="button" class="file-tile" :class="{ 'is-selected': selectedPath === entry.path }" :aria-pressed="selectedPath === entry.path" @click="selectEntry(entry)" @dblclick="open(entry)" @keydown.enter.prevent="open(entry)" @keydown.shift.f10.prevent="openEntryContextMenu($event, entry)" @contextmenu="openEntryContextMenu($event, entry)">
              <DesktopIcon :name="fileIcon(entry)" :size="40" />
              <span class="entry-name">{{ entry.name }}</span>
            </button>
          </li>
        </ul>
        <div v-if="!entries.length && !createKind && loadedPath && !appliedFilter && !error" class="content-state empty-folder" role="img" aria-label="空文件夹">
          <DesktopIcon name="folder" :size="48" />
        </div>
        <p v-else-if="!entries.length && !createKind" class="content-state">{{ error ? '目录读取失败，请重试' : appliedFilter ? '当前目录没有匹配条目' : '请选择目录或输入绝对路径' }}</p>
        <div v-if="cursor" class="more-row">
          <button type="button" :disabled="loadingMore" @click="load(path, true)">{{ loadingMore ? '正在加载…' : '加载更多' }}</button>
        </div>
        </template>
      </div>
    </div>
    <footer class="file-statusbar">
      <div class="status-details">
        <div class="status-text" :title="statusSummary">
          <span class="directory-summary">{{ directorySummary }}</span><div v-if="selected && !busy" class="selected-details"><strong class="selected-name">{{ selected.name }}</strong><span class="status-tag">{{ selectedSize }}</span><code class="status-tag">{{ selectedMode }}</code></div><span v-if="refreshing" role="status">刷新中…</span><span v-else-if="stale" class="status-tag" role="status">内容可能已变，请刷新</span>
        </div>
        <button v-if="selected && !busy && !selected.unsupportedName && (selected.kind === 'directory' || selected.kind === 'symlink' || fileViewer(selected.path))"
          type="button" class="open-selection" :disabled="!canReadConnection()" @click="open(selected)">打开</button>
        <button v-if="selected && !busy" type="button" class="icon-btn" aria-label="选中项操作菜单" title="选中项操作" @click="openEntryContextMenu($event, selected)">⋯</button>
      </div>
      <div class="status-actions">
        <button type="button" class="icon-btn" aria-label="表格视图" title="表格" :aria-pressed="view === 'table'" @click="view = 'table'"><DesktopIcon name="tasks" :size="16" /></button>
        <button type="button" class="icon-btn" aria-label="缩略图视图（类型图标）" title="缩略图（类型图标）" :aria-pressed="view === 'grid'" @click="view = 'grid'"><DesktopIcon name="start" :size="16" /></button>
        <button type="button" class="icon-btn status-refresh" aria-label="强制刷新当前目录" title="重新读取远端当前目录" :disabled="busy || refreshing || !path || !store.isConnected || store.closePending" @click="refreshDirectory"><DesktopIcon name="refresh" :size="16" /></button>
        <button
          type="button"
          class="status-hidden-toggle"
          aria-label="显示隐藏文件"
          :title="showHidden ? '隐藏以 . 开头的文件' : '显示以 . 开头的文件'"
          :aria-pressed="showHidden"
          @click="showHidden = !showHidden; toggleHiddenChange()"
        >
          <span>显示隐藏文件</span>
        </button>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.files-app {
  container-type:inline-size;
  user-select: none;
  -webkit-user-select: none;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--color-surface);
  color: var(--color-text);
}
.files-app input, .files-app textarea { user-select: text; -webkit-user-select: text; }

.explorer-topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background: var(--color-panel-header);
  border-bottom: 1px solid var(--color-border);
}

.nav-buttons,
.top-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.address-area {
  flex: 1;
  min-width: 160px;
}

.address-form {
  display: flex;
  gap: 4px;
}

.address-form input {
  flex: 1;
  min-width: 0;
  min-height: 32px;
  padding: 4px 8px;
  border: 1px solid var(--color-border-hover);
  border-radius: 4px;
  background: var(--color-background);
  color: var(--color-text);
}

.address-display {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  width: 100%;
  overflow-x: auto;
  white-space: nowrap;
  text-align: left;
  min-height: 32px;
  padding: 4px 8px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-background);
}

.path-segment {
  display: inline-block;
  padding: 1px 3px;
  border-radius: 3px;
  color: var(--color-text);
  font-weight: 500;
  cursor: pointer;
  transition: color 0.12s ease, background-color 0.12s ease;
}

.path-segment:hover,
.path-segment:focus-visible {
  color: var(--color-accent);
  background: var(--color-accent-soft);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.path-sep {
  color: var(--color-text-muted);
  padding: 0 1px;
}

.path-placeholder {
  color: var(--color-text-muted);
}

.filter-form {
  position: relative;
  display: flex;
  align-items: center;
  width: 186px;
  max-width: 100%;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-background);
}

.filter-form input {
  width: 100%;
  min-width: 0;
  min-height: 32px;
  padding: 4px 40px 4px 8px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--color-text);
  font-size: 13px;
}

.filter-form .filter-submit {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  border: 0;
  background: transparent;
}

.banner-notice,
.banner-error {
  margin: 0;
  padding: 8px 12px;
  font-size: 12px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-background-soft);
}

.banner-error {
  font-weight: 600;
}

.explorer-body {
  flex: 1;
  min-height: 0;
  display: flex;
}

.shortcut-sidebar {
  width: 196px;
  flex-shrink: 0;
  padding: 8px;
  background: var(--color-background-soft);
  border-right: 1px solid var(--color-border);
  display: flex;
  flex-direction: column;
  gap: 16px;
  overflow-y: auto;
}

.shortcut-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.shortcut-heading {
  padding: 2px 8px 6px;
  font-size: 11px;
  font-weight: 600;
  color: var(--color-text-muted);
  text-align: left;
}

.shortcut-home-row {
  display: flex;
  align-items: center;
  gap: 2px;
}

.shortcut-expand-btn {
  width: 24px;
  min-width: 24px;
  min-height: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid transparent;
  background: transparent;
  color: var(--color-text-secondary);
  flex: none;
}

.shortcut-expand-btn :deep(svg) {
  transition: transform 0.15s ease;
}

.shortcut-expand-btn :deep(.is-collapsed) {
  transform: rotate(-90deg);
}

.shortcut-children {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-left: 14px;
  margin-left: 11px;
  border-left: 1px solid var(--color-border);
}

.shortcut-item {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
  width: 100%;
  min-height: 34px;
  padding: 6px 10px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--color-text);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.shortcut-item.is-home-root {
  flex: 1;
  min-width: 0;
  padding-left: 6px;
}

.shortcut-item:hover {
  background: var(--color-accent-soft);
}

.shortcut-item.is-active,
.shortcut-item.is-active:hover {
  background: var(--color-accent);
  color: var(--color-on-accent);
  font-weight: 600;
}

.shortcut-label {
  flex: 1;
  min-width: 0;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.upload-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  font-weight: 500;
  white-space: nowrap;
}

.status-hidden-toggle {
  margin-left: 4px;
  padding: 2px 8px;
  min-height: 28px;
  font-size: 12px;
  white-space: nowrap;
}

.file-list-pane {
  position: relative;
  flex: 1;
  min-width: 0;
  overflow: auto;
  padding: 0;
  display: flex;
  flex-direction: column;
}

.refresh-overlay {
  position: sticky;
  top: 0;
  left: 0;
  right: 0;
  min-height: 100%;
  margin-bottom: -100%;
  z-index: 4;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 16px;
  background: color-mix(in srgb, var(--color-surface) 78%, transparent);
  backdrop-filter: blur(1px);
  color: var(--color-text-secondary);
  pointer-events: auto;
}

.file-table {
  flex: none;
  width: 100%;
  min-width: 100%;
  table-layout: fixed;
  border-collapse: collapse;
  font-size: 13px;
}

.file-table th,
.file-table td {
  text-align: left;
  padding: 4px 8px;
  border-bottom: 1px solid var(--color-border);
  height: 32px;
  box-sizing: border-box;
}

.file-table th {
  position: relative;
  font-size: 12px;
  font-weight: 600;
  color: var(--color-text-secondary);
  background: transparent;
}

.file-table tbody tr {
  cursor: pointer;
}

.file-table tbody tr:hover {
  background: var(--color-background-soft);
}

.file-table tbody tr.is-selected,
.file-table tbody tr.is-selected:hover {
  background: var(--color-accent-soft);
  color: var(--color-text);
}

.name-cell {
  overflow: hidden;
}
.name-content {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.name-content :deep(svg) { flex: none; }
.name-content .entry-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.column-resizer { position: absolute; top: 0; right: 0; bottom: 0; width: 8px; z-index: 1; cursor: col-resize; touch-action: none; }
.column-resizer::after { content: ''; position: absolute; top: 6px; bottom: 6px; right: 0; width: 1px; background: var(--color-border); }
.column-resizer:hover::after, .column-resizer:focus-visible::after { background: var(--color-border-hover); }
.column-resizer:focus-visible { outline: 2px solid var(--color-border-hover); outline-offset: -2px; }
.shortcut-pending { margin-left: auto; color: var(--color-text-muted); }

.entry-name {
  overflow-wrap: anywhere;
}

.unsupported-hint {
  font-size: 11px;
  color: var(--color-text-muted);
}

.num-cell {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  font-size: 12px;
  color: var(--color-text-secondary);
}

button {
  min-height: 32px;
  padding: 4px 10px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-surface);
  color: var(--color-text);
  font-size: 12px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

button:hover:not(:disabled):not(.sort-button):not(.is-active) {
  background: var(--color-accent-soft);
  border-color: var(--color-border-hover);
}

button:disabled {
  cursor: not-allowed;
  border-style: dashed;
  color: var(--color-text-muted);
}

.file-picker {
  display: none;
}

.icon-btn { width: 32px; flex: 0 0 32px; padding: 4px; }
button:focus-visible, input:focus-visible, tr:focus-visible { outline: 2px solid var(--color-border-hover); outline-offset: -2px; }
.sort-button { border: 0; background: transparent; padding: 0; width: 100%; justify-content: flex-start; font-weight: 600; }
.file-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(112px, 1fr)); gap: 8px; list-style: none; margin: 0; padding: 8px; }
.file-tile { position: relative; flex-direction: column; justify-content: flex-start; gap: 8px; width: 100%; height: 100%; padding: 8px; border-color: transparent; text-align: center; }
.file-tile.is-selected, button[aria-pressed='true'] { background: var(--color-accent-soft); border-color: var(--color-border-hover); }
.content-state { flex: 1; display: flex; align-items: center; justify-content: center; min-height: 0; margin: 0; padding: 16px; color: var(--color-text-secondary); overflow-wrap: anywhere; text-align: center; }
.content-state.is-loading { flex-direction: column; gap: 10px; }
.loading-spinner { display: inline-flex; color: var(--color-accent); animation: files-spin 1s linear infinite; }
.loading-text { font-size: 13px; color: var(--color-text-secondary); }
@keyframes files-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
.is-drop-target { outline: 2px dashed var(--color-border-hover); outline-offset: -4px; }
.drop-hint { margin: 8px; padding: 8px; background: var(--color-accent-soft); overflow-wrap: anywhere; }
.file-statusbar { display: flex; flex-wrap: nowrap; align-items: center; flex-shrink: 0; gap: 8px; padding: 4px 8px; border-top: 1px solid var(--color-border); background: var(--color-background-soft); font-size: 12px; }
.status-details { flex: 1; min-width: 0; display: flex; flex-wrap: nowrap; align-items: center; gap: 8px; }
.status-text { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }
.directory-summary { min-width: 0; overflow: hidden; text-overflow: ellipsis; flex-shrink: 2; }
.selected-details { min-width: 0; display: flex; align-items: center; gap: 8px; padding-left: 8px; border-left: 1px solid var(--color-border-hover); }
.status-tag { flex: none; padding: 2px 4px; border: 1px solid var(--color-border); border-radius: 4px; background: var(--color-surface); color: var(--color-text-secondary); font-size: 12px; }
.selected-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; font-weight: 500; }
.status-actions { display: flex; flex: none; align-items: center; gap: 4px; }
.status-refresh { margin-left: 8px; }
.create-form { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; width: 100%; min-width: 0; font-size: 12px; }
.create-entry-icon { position: relative; display: inline-flex; flex-shrink: 0; color: var(--color-accent); }
.create-entry-icon .icon-loading-overlay { position: absolute; inset: -3px; display: flex; align-items: center; justify-content: center; background: color-mix(in srgb, var(--color-surface) 72%, transparent); border-radius: 4px; }
.file-tile.create-form { display: flex; flex-direction: column; justify-content: flex-start; padding: 8px; border: 1px solid var(--color-border-hover); border-radius: 4px; background: var(--color-accent-soft); }
.create-inline-input { flex: 1; min-width: 80px; width: 100%; min-height: 26px; color: var(--color-text); background: var(--color-background); border: 1px solid var(--color-border-hover); border-radius: 4px; padding: 2px 6px; font-size: 13px; }
.create-inline-error { flex-basis: 100%; color: var(--color-danger, #dc2626); font-size: 11px; text-align: left; }
@media (pointer: coarse) {
  button, .icon-btn, .file-table tr, input { min-height: 44px; }
  .icon-btn { width: 44px; flex-basis: 44px; }
  .filter-form input { padding-right: 52px; }
  .file-table td { height: 44px; }
}

.more-row {
  padding: 12px 0;
  text-align: center;
}

.open-selection { display:none; flex:none; }
@media (any-pointer:coarse) {
  .open-selection { display:inline-flex; }
  .files-app input { font-size:16px; min-height:44px; }
}
@container (max-width: 640px) {
  .explorer-topbar { flex-wrap:nowrap; flex:none; overflow-x:auto; padding:4px; gap:4px; }
  .filter-form,.top-actions,.nav-buttons { flex:none; }
  .address-area { min-width:148px; }
  .open-selection { display:inline-flex; }
  .file-statusbar { padding:4px; gap:4px; overflow-x:auto; }
  .status-details { min-width:max-content; gap:4px; }
  .status-text { min-width:0; max-width:16vw; }
  .status-details:has(.icon-btn) .status-text { display:none; }
  .status-hidden-toggle { white-space:nowrap; }
  .status-refresh { margin-left:0; }
  .explorer-body {
    flex-direction: column;
  }
  .shortcut-sidebar {
    width: 100%;
    flex-direction: row;
    overflow-x: auto;
    border-right: 0;
    border-bottom: 1px solid var(--color-border);
    padding: 6px 8px;
  }
  .shortcut-group,
  .shortcut-children {
    flex-direction: row;
    border-top: 0;
    border-left: 0;
    margin-left: 0;
    padding-top: 0;
    padding-left: 0;
  }
  .shortcut-heading {
    display: none;
  }
  .shortcut-item {
    white-space: nowrap;
  }
}
@media (max-height:420px) {
  .explorer-topbar { flex-wrap:nowrap; overflow-x:auto; padding-block:2px; flex:none; }
  .explorer-body { flex-direction:row; }
  .shortcut-sidebar { width:min(32%,196px); flex-direction:column; padding:4px; }
  .shortcut-group,.shortcut-children { flex-direction:column; }
}
</style>
