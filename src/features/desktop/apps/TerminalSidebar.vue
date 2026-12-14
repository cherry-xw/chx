<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, shallowReactive, shallowRef, watch } from 'vue'
import DesktopIcon from '../shell/DesktopIcon.vue'
import { openDesktopContextMenu, type DesktopContextMenuItem, type DesktopContextMenuQuickAction } from '../shell/contextMenu'
import { desktopMessageBox } from '../shell/desktopDialogs'
import { useDesktopStore, type TerminalFileWrite } from '@/stores/desktop'
import { fileOpenWithMenu, type FileOpenApp } from './fileMenu'
import { fileSessionFor, sortFileEntries } from './fileSession'
import { fileViewer, resolveFileOpen, statFileOpenTarget } from './fileTypes'
import { gitAbsolutePath, gitRows, gitStatusSymbol, gitStatusText, type GitGroup, type GitTreeRow } from './terminalSidebarTree'
import {
  DesktopClientError, getTerminalGitCommitFiles, getTerminalGitHistory, getTerminalGitStatus, updateTerminalGitIndex,
  type DesktopRequestContext, type FileEntryDto, type TerminalGitCommit, type TerminalGitCommitFile, type TerminalGitEntry, type TerminalGitRepository, type TerminalGitScope
} from '@/api/desktop'

const props = defineProps<{
  windowId: string; desktopId: string; connectionId: string; context: DesktopRequestContext;
  visible: boolean; connected: boolean; cwd: string; reading: boolean; readError: string;
  canRead: boolean; isCurrent: () => boolean
}>()
const emit = defineEmits<{ close: []; readDirectory: [] }>()
type Section = GitGroup | 'history'
type CommitFilesState = { kind: 'loading' } | { kind: 'loaded'; files: TerminalGitCommitFile[] } | { kind: 'error'; message: string }
type FileClip = { mode: 'copy' | 'cut'; entry: FileEntryDto }
type FileDraft = {
  kind: 'file' | 'directory' | 'rename'; directory: string; anchor: string; entry?: FileEntryDto; name: string; error: string
}
const store = useDesktopStore()
const tab = ref<'directory' | 'git'>('directory')
const files = fileSessionFor(props.desktopId, props.connectionId)
const root = ref('')
const pendingPath = ref('')
const directoryError = ref('')
const expanded = reactive(new Set<string>())
const loadingDirs = reactive(new Set<string>())
const dirErrors = reactive(new Map<string, string>())
const refreshingDirectory = ref(false)
const showHidden = ref(false)
const dirSelection = ref('')
const fileClipboard = shallowRef<FileClip | null>(null)
const fileDraft = ref<FileDraft | null>(null)
const nameInputs = ref<HTMLInputElement[]>([])
const rootMenuButton = ref<HTMLButtonElement | null>(null)
const fileWrite = ref('')
const confirmingDelete = ref(false)
const fileFeedback = ref<{ text: string; error: boolean } | null>(null)
let editReturnFocus: HTMLElement | null = null
let fileEpoch = 0
const repo = shallowRef<TerminalGitRepository | null>(null)
const checkedGit = ref(false)
const gitLoading = ref(false)
const writingGroup = ref<GitGroup | null>(null)
const gitError = ref('')
const indexError = ref<{ group: GitGroup; message: string } | null>(null)
const statusStale = ref(false)
const treeMode = ref(false)
const selected = reactive({ staged: new Set<string>(), unstaged: new Set<string>() })
const anchored = reactive<Record<GitGroup, string>>({ staged: '', unstaged: '' })
const closedFolders = reactive({ staged: new Set<string>(), unstaged: new Set<string>() })
const collapsed = reactive<Record<Section, boolean>>({ staged: false, unstaged: false, history: true })
const weights = reactive<Record<Section, number>>({ staged: 1, unstaged: 1, history: 1 })
const bodyEls: Partial<Record<Section, HTMLElement>> = {}
const commits = shallowRef<TerminalGitCommit[]>([])
const nextOffset = ref<number | null>(0)
const historyLoading = ref(false)
const historyError = ref('')
const openCommits = reactive(new Set<string>())
const commitFiles = shallowReactive(new Map<string, CommitFilesState>())
const historyRows = computed(() => commits.value.map(commit => ({
  commit, open: openCommits.has(commit.hash), change: commitFiles.get(commit.hash)
})))
let pathRevision = 0
let gitRevision = 0
let historyRevision = 0
let disposed = false
let resize: { pointer: number; y: number; before: Section; after: Section; a: number; b: number } | null = null
const folderLabel = '读取终端目录：在当前终端执行一次 pwd，并将左侧切换到该路径。请在空白命令提示符下使用。'

const available = computed(() => props.connected && props.isCurrent())
const canReadCommitFiles = computed(() => available.value && props.visible && !pendingPath.value)
const directoryActive = computed(() => props.visible && available.value && tab.value === 'directory' && !pendingPath.value)
const canEditFiles = computed(() => directoryActive.value && !refreshingDirectory.value && !props.reading && !fileWrite.value && !confirmingDelete.value)
watch(available, () => { fileEpoch++; fileClipboard.value = null }, { flush: 'sync' })
const entries = computed(() => {
  const result: Record<GitGroup, TerminalGitEntry[]> = { staged: [], unstaged: [] }
  for (const entry of repo.value?.entries || []) {
    if (entry.staged) result.staged.push(entry)
    if (entry.unstaged) result.unstaged.push(entry)
  }
  return result
})
const sections = computed<Section[]>(() => entries.value.staged.length || writingGroup.value === 'unstaged'
  ? ['staged', 'unstaged', 'history'] : ['unstaged', 'history'])
const rows = computed(() => ({
  staged: gitRows(entries.value.staged, treeMode.value, closedFolders.staged),
  unstaged: gitRows(entries.value.unstaged, treeMode.value, closedFolders.unstaged)
}))
const statusByFile = computed(() => {
  const repository = repo.value
  return new Map(repository?.entries.map(entry => [gitAbsolutePath(repository.root, entry.path), entry]))
})
const directoryRows = computed(() => {
  const result: { entry: FileEntryDto; depth: number }[] = []
  const visit = (path: string, depth: number) => {
    for (const entry of sortFileEntries(files.peek(path)?.entries || [], 'name', 'asc')) {
      if (!showHidden.value && entry.name.startsWith('.')) continue
      result.push({ entry, depth })
      if (entry.kind === 'directory' && expanded.has(entry.path)) visit(entry.path, depth + 1)
    }
  }
  if (root.value) visit(root.value, 0)
  return result
})
const directoryBusy = computed(() => props.reading || !!pendingPath.value || refreshingDirectory.value || !!fileWrite.value)
const rootError = computed(() => !directoryBusy.value && (props.readError || directoryError.value || dirErrors.get(root.value)))
const directorySummary = computed(() => {
  if (props.reading) return '正在读取终端路径…'
  if (pendingPath.value) return '正在加载目录…'
  if (refreshingDirectory.value) return '正在刷新目录…'
  if (fileWrite.value) return `正在${fileWrite.value}…`
  if (fileFeedback.value) return fileFeedback.value.text
  if (rootError.value) return rootError.value
  if (!root.value) return '点击「读取终端目录」开始浏览。'
  let folders = 0, files = 0
  for (const { entry, depth } of directoryRows.value) {
    if (depth) continue
    if (entry.kind === 'directory') folders++
    else files++
  }
  return `${folders} 个文件夹 · ${files} 个文件`
})
const gitOverview = computed(() => {
  if (gitError.value) return gitError.value
  if (repo.value) return ''
  if (pendingPath.value) return '正在等待目录路径…'
  if (gitLoading.value) return '正在读取 Git 状态…'
  return checkedGit.value ? '当前目录不在 Git 仓库中。' : '请先在「目录」中读取当前路径。'
})

function message(error: unknown) { return error instanceof Error ? error.message : '请求失败' }
function gitErrorMessage(error: unknown) {
  if (error instanceof DesktopClientError) {
    if (error.status === 404 && (error.code === 'HTTP_404' ||
      (error.code === 'RESOURCE_NOT_FOUND' && error.message === '桌面接口不存在'))) {
      return '当前桌面服务未匹配 Git 接口，请检查请求是否转发到已更新的桌面服务或本机宿主。'
    }
    if (error.code === 'BRIDGE_ROUTE_DENIED' && error.message === '不允许的业务方法或内容类型') {
      return '当前浏览器扩展未放行 Git 接口，请检查扩展版本。'
    }
  }
  return message(error)
}
function current() { return !disposed && props.isCurrent() }
function openAppFor(entry: FileEntryDto): FileOpenApp | null {
  if (entry.unsupportedName || entry.brokenLink) return null
  const kind = entry.targetKind || entry.kind
  return kind === 'directory' ? 'files' : kind === 'file' ? fileViewer(entry.resolvedPath || entry.path) : null
}

function parentPath(path: string) { return path.slice(0, path.lastIndexOf('/')) || '/' }
function childPath(directory: string, name: string) { return `${directory.replace(/\/$/, '')}/${name}` }
function inSubtree(path: string, root: string) { return path === root || path.startsWith(`${root}/`) }
function copyTargetName(clip: FileClip, directory: string) {
  const { mode, entry } = clip
  if (mode !== 'copy' || entry.kind !== 'directory' || parentPath(entry.path) !== directory) return undefined
  // An implicit directory destination resolves to the source before the server
  // applies a copy suffix. Give the sibling copy an explicit, non-overwriting name.
  const used = new Set(files.peek(directory)?.entries.map(item => item.name))
  const base = `${entry.name} - 副本`
  let name = base
  for (let suffix = 2; used.has(name); suffix++) name = `${base} (${suffix})`
  return name
}
function isMenuKey(event: KeyboardEvent) {
  return !event.isComposing && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))
}

function directoryContextMenu(entry: FileEntryDto | null, event: MouseEvent | KeyboardEvent) {
  const directory = root.value
  if (!directoryActive.value || !current() || !directory) return
  const source = event.currentTarget as HTMLElement
  const target = source.closest('.tree-row')?.querySelector<HTMLElement>('.row-main') || source
  const revision = pathRevision
  const epoch = fileEpoch
  const valid = () => current() && directoryActive.value && revision === pathRevision && epoch === fileEpoch &&
    (entry ? directoryRows.value.some(row => row.entry === entry) : root.value === directory)
  const app = entry && openAppFor(entry)
  const items: DesktopContextMenuItem[] = entry && app ? [fileOpenWithMenu([app], async app => {
    if (!valid()) return
    fileFeedback.value = null
    try {
      const target = await statFileOpenTarget(props.desktopId, props.connectionId, entry.path, props.context)
      if (!valid()) return
      const resolved = target.kind === 'directory' ? 'files' : target.kind === 'file'
        ? await resolveFileOpen(props.desktopId, props.connectionId, target.path, props.context) : null
      if (valid()) {
        if (resolved !== app) throw new Error('当前条目不支持此打开方式，请刷新目录核对')
        store.openAppWindow(app, { path: target.path, entry: target.entry })
      }
    } catch (error) {
      if (valid()) fileFeedback.value = { text: message(error), error: true }
    }
  })] : []
  const nameReason = entry?.unsupportedName ? '文件名编码无法无损表示' : undefined
  const busy = canEditFiles.value ? undefined : '目录正在处理其他操作'
  const into = entry?.path ?? directory
  const folderReason = nameReason || (entry && entry.kind !== 'directory' ? '只能粘贴到文件夹'
    : entry?.writable === false ? '没有文件夹写入权限' : undefined)
  const clip = fileClipboard.value
  const pasteReason = busy || folderReason || (!clip ? '此终端的文件剪贴板为空'
    : clip.entry.kind === 'directory' && inSubtree(into, clip.entry.path) ? '不能粘贴到自身或子目录'
    : clip.mode === 'cut' && parentPath(clip.entry.path) === into ? '已在此文件夹中' : undefined)
  const quick = (id: string, label: string, icon: string, reason: string | undefined, action: () => unknown): DesktopContextMenuQuickAction => ({
    id, label, icon, danger: icon === 'trash', disabled: !!reason, disabledReason: reason,
    action: () => { if (!reason && valid() && canEditFiles.value) return action() }
  })
  const paste = quick('entry-paste-into', '粘贴', 'paste', pasteReason, () => {
    if (clip && fileClipboard.value === clip) {
      target.focus({ preventScroll: true })
      const targetName = copyTargetName(clip, into)
      return performFileWrite({ action: 'transfer', sourcePath: clip.entry.path, targetDirectory: into, mode: clip.mode,
        ...(targetName && { targetName }) }, '粘贴', clip.entry)
    }
  })
  let quickActions: DesktopContextMenuQuickAction[] = [paste]
  if (entry) {
    const parent = parentPath(entry.path)
    const writeReason = busy || nameReason || (directoryRows.value.find(row => row.entry.path === parent)?.entry.writable === false ? '没有父目录写入权限' : undefined)
    const copyReason = busy || nameReason || (entry.kind !== 'file' && entry.kind !== 'directory' ? '不支持复制此类型'
      : entry.readable === false ? '没有读取权限' : undefined)
    const clipAction = (mode: FileClip['mode']) => {
      fileClipboard.value = { mode, entry: { ...entry } }
      fileFeedback.value = { text: `已${mode === 'cut' ? '剪切' : '复制'}：${entry.name}。请选择目标文件夹粘贴。`, error: false }
      target.focus({ preventScroll: true })
    }
    quickActions = [
      quick('entry-copy', '复制', 'copy', copyReason, () => clipAction('copy')),
      paste,
      quick('entry-cut', '剪切', 'cut', writeReason, () => clipAction('cut')),
      quick('entry-delete', '删除', 'trash', writeReason, () => confirmDelete(entry, target, valid)),
      quick('entry-rename', '重命名', 'rename', writeReason, () => beginFileEdit(entry, target, 'rename'))
    ]
    if (entry.kind === 'directory') for (const [kind, label, icon] of [['file', '新建文件', 'file'], ['directory', '新建文件夹', 'folder']] as const) {
      const reason = busy || folderReason
      items.push({ id: kind === 'file' ? 'entry-new-file' : 'entry-new-folder', label, icon, disabled: !!reason, disabledReason: reason,
        action: () => { if (valid() && !reason) beginFileEdit(entry, target, kind) } })
    }
  }
  event.preventDefault()
  event.stopPropagation()
  if (entry) dirSelection.value = entry.path
  const bounds = event.type === 'contextmenu' && 'clientX' in event && (event.clientX || event.clientY) ? null : target.getBoundingClientRect()
  openDesktopContextMenu({ x: bounds?.left ?? (event as MouseEvent).clientX, y: bounds?.bottom ?? (event as MouseEvent).clientY,
    title: entry?.name ?? directory, items, quickActions, returnFocusEl: target })
}

function onDirectoryRowKey(entry: FileEntryDto | null, event: KeyboardEvent) {
  if (isMenuKey(event)) directoryContextMenu(entry, event)
}

function restoreDirectoryFocus(target: HTMLElement | null) {
  void nextTick(() => {
    if (directoryActive.value) (target?.isConnected ? target : rootMenuButton.value)?.focus({ preventScroll: true })
  })
}

function cancelFileEdit(restoreFocus = false) {
  const target = editReturnFocus
  fileDraft.value = null
  editReturnFocus = null
  if (restoreFocus) restoreDirectoryFocus(target)
}

function beginFileEdit(entry: FileEntryDto, target: HTMLElement, kind: FileDraft['kind']) {
  if (!canEditFiles.value) return
  if (kind !== 'rename') {
    expanded.add(entry.path)
    void loadDirectory(entry.path, files.stalePaths.has(entry.path))
  }
  fileFeedback.value = null
  fileDraft.value = { kind, anchor: entry.path, directory: kind === 'rename' ? parentPath(entry.path) : entry.path,
    entry: kind === 'rename' ? entry : undefined, name: kind === 'rename' ? entry.name : '', error: '' }
  editReturnFocus = target
  void nextTick(() => {
    const input = nameInputs.value[0]
    input?.focus()
    if (kind === 'rename') input?.select()
  })
}

watch([directoryActive, directoryRows], ([active, rows]) => {
  const draft = fileDraft.value
  if (draft && (!active || !rows.some(({ entry }) => entry.path === draft.anchor))) cancelFileEdit()
})

async function submitFileEdit() {
  const draft = fileDraft.value
  if (!draft || !canEditFiles.value || !current()) return
  const { directory, kind, entry } = draft
  const name = draft.name.trim()
  if (!name || /[/\u0000\uFFFD]/.test(name) || name === '.' || name === '..') {
    draft.error = '请输入单个有效名称，不含 /'
    return
  }
  if (kind === 'rename' && name === entry?.name) { cancelFileEdit(true); return }
  draft.error = ''
  if (kind === 'rename' && entry) {
    await performFileWrite({ action: 'transfer', sourcePath: entry.path, targetDirectory: directory, targetName: name, mode: 'cut' }, '重命名', entry, draft)
  } else if (kind !== 'rename') {
    await performFileWrite({ action: 'create', directory, name, kind }, '创建', undefined, draft)
  }
}

async function confirmDelete(entry: FileEntryDto, target: HTMLElement, valid: () => boolean) {
  confirmingDelete.value = true
  try {
    const detail = entry.kind === 'directory' ? '此文件夹及其所有子项将被永久删除。' : '此条目将被永久删除。'
    await desktopMessageBox.confirm(`${entry.path}：${detail}`, '确认删除', {
      type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消', autofocus: false, closeOnClickModal: false
    })
  } catch { return }
  finally { confirmingDelete.value = false; if (valid()) restoreDirectoryFocus(target) }
  if (valid() && canEditFiles.value) await performFileWrite({ action: 'delete', path: entry.path }, '删除', entry)
}

async function performFileWrite(write: TerminalFileWrite, verb: string, source?: FileEntryDto, draft?: FileDraft) {
  const revision = pathRevision, epoch = fileEpoch, clip = fileClipboard.value
  const removed = write.action === 'delete' || (write.action === 'transfer' && write.mode === 'cut') ? source : undefined
  const destination = write.action === 'create' ? write.directory : write.action === 'transfer' ? write.targetDirectory : undefined
  const target = write.action === 'delete' ? write.path : write.action === 'create' ? childPath(write.directory, write.name)
    : childPath(write.targetDirectory, write.targetName ?? write.sourcePath.slice(write.sourcePath.lastIndexOf('/') + 1))
  if (!draft) cancelFileEdit()
  fileFeedback.value = null
  fileWrite.value = verb
  const sameView = () => revision === pathRevision
  const report = (text: string, error: boolean) => {
    if (draft && fileDraft.value === draft) cancelFileEdit(true)
    if (sameView()) fileFeedback.value = { text, error }
  }
  const dropSubtree = (path: string) => {
    files.invalidateSubtree(path)
    for (const key of expanded) if (inSubtree(key, path)) expanded.delete(key)
    for (const key of dirErrors.keys()) if (inSubtree(key, path)) dirErrors.delete(key)
    if (inSubtree(dirSelection.value, path)) dirSelection.value = ''
  }
  const clearAffectedClip = (uncertain: boolean) => {
    if (!clip || fileClipboard.value !== clip) return
    if ((removed && inSubtree(clip.entry.path, removed.path)) || (uncertain && verb === '粘贴')) fileClipboard.value = null
  }
  const stale = (path: string) => {
    if (destination) {
      files.markDirectoryStale(destination)
      const actualParent = parentPath(path)
      if (actualParent !== destination) files.markDirectoryStale(actualParent)
      if (write.action === 'transfer' && source?.kind === 'directory') dropSubtree(path)
    }
    if (removed) {
      files.markDirectoryStale(parentPath(removed.path))
      if (removed.kind === 'directory') dropSubtree(removed.path)
    }
    clearAffectedClip(true)
  }
  try {
    const op = await store.writeTerminalFile({ windowId: props.windowId, desktopId: props.desktopId, connectionId: props.connectionId, context: props.context }, write)
    if (!current()) return
    const path = typeof op.result?.path === 'string' ? op.result.path : target
    if (op.state !== 'succeeded') {
      stale(path)
      report(`${verb}结果未确认：${path}。请刷新核对，不要直接重复操作。`, true)
      return
    }
    if (epoch !== fileEpoch || !available.value) {
      stale(path)
      report(`已${verb}：${path}。连接已变化，请刷新目录核对。`, false)
      return
    }
    if (removed && (write.action === 'delete' || removed.path !== path)) {
      files.removeEntry(parentPath(removed.path), removed.path)
      if (removed.kind === 'directory') dropSubtree(removed.path)
    }
    clearAffectedClip(false)
    const entry = op.result?.entry as FileEntryDto | undefined
    let needsRefresh = false
    if (destination) {
      if (entry?.kind === 'directory' || (write.action === 'create' && write.kind === 'directory') || source?.kind === 'directory') dropSubtree(path)
      const parent = parentPath(path)
      if (parent !== destination) { files.markDirectoryStale(destination); needsRefresh = true }
      if (entry?.path === path && files.peek(parent)) files.updateEntry(parent, entry)
      else { files.markDirectoryStale(parent); needsRefresh ||= !!files.peek(parent) || expanded.has(destination) || destination === root.value }
      if (sameView() && directoryRows.value.some(row => row.entry.path === path)) dirSelection.value = path
    }
    report(`已${verb}：${path}${entry?.name.startsWith('.') && !showHidden.value ? '（当前隐藏）' : ''}${needsRefresh ? '。请刷新目录查看。' : ''}`, false)
  } catch (error) {
    if (!current()) return
    const rejected = error instanceof DesktopClientError && error.status >= 400 && error.status < 500 &&
      (write.action === 'create' || error.code === 'FILE_CONFLICT' || error.code === 'INVALID_STATE')
    if (rejected) {
      if (draft && fileDraft.value === draft && directoryActive.value) draft.error = message(error)
      else report(message(error), true)
    } else {
      stale(target)
      report(`${verb}结果未确认：${target}。${message(error)}。可能已部分完成，请刷新核对，不要直接重复操作。`, true)
    }
  } finally { fileWrite.value = '' }
}

function onNameKey(event: KeyboardEvent) {
  if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return
  event.preventDefault()
  event.stopPropagation()
  if (event.key === 'Enter') void submitFileEdit()
  else if (!fileWrite.value) cancelFileEdit(true)
}
function setBody(section: Section, el: unknown) { if (el instanceof HTMLElement) bodyEls[section] = el; else delete bodyEls[section] }
function clearHistory() {
  historyRevision++
  historyLoading.value = false
  historyError.value = ''
  commits.value = []
  nextOffset.value = 0
  openCommits.clear()
  commitFiles.clear()
}

function setRepository(next: TerminalGitRepository | null, reset = false) {
  const prior = repo.value
  repo.value = next
  checkedGit.value = true
  statusStale.value = false
  if (reset || prior?.root !== next?.root || prior?.head !== next?.head) clearHistory()
  if (prior?.root !== next?.root) {
    for (const group of ['staged', 'unstaged'] as const) {
      selected[group].clear()
      closedFolders[group].clear()
      anchored[group] = ''
    }
  } else {
    for (const group of ['staged', 'unstaged'] as const) {
      const existing = new Set(entries.value[group].map(entry => entry.path))
      for (const path of selected[group]) if (!existing.has(path)) selected[group].delete(path)
    }
  }
  if (next && nextOffset.value === 0 && !historyError.value) void loadHistory()
}

async function refreshGit(reset = false) {
  if (!root.value || !available.value || gitLoading.value || writingGroup.value || pendingPath.value) return
  const revision = ++gitRevision, cwd = root.value
  gitError.value = ''
  indexError.value = null
  gitLoading.value = true
  try {
    const result = await getTerminalGitStatus(props.desktopId, props.connectionId, cwd, props.context)
    if (current() && revision === gitRevision) setRepository(result.repository, reset)
  } catch (error) {
    if (current() && revision === gitRevision) {
      gitError.value = gitErrorMessage(error)
      statusStale.value = true
    }
  } finally {
    if (revision === gitRevision) gitLoading.value = false
  }
}

watch(() => [props.cwd, props.visible, available.value] as const, async ([cwd, visible, connected]) => {
  if (!visible || !connected || !cwd || cwd === root.value || cwd === pendingPath.value) return
  const revision = ++pathRevision
  pendingPath.value = cwd
  gitRevision++
  historyRevision++
  gitLoading.value = false
  historyLoading.value = false
  directoryError.value = ''
  try {
    const page = await files.directory(cwd, true)
    if (!current() || revision !== pathRevision) return
    const changedRoot = root.value !== page.path
    root.value = page.path
    if (changedRoot) {
      expanded.clear()
      dirErrors.clear()
      dirSelection.value = ''
      fileFeedback.value = null
      repo.value = null
      checkedGit.value = false
      gitError.value = ''
      indexError.value = null
      clearHistory()
      for (const group of ['staged', 'unstaged'] as const) { selected[group].clear(); closedFolders[group].clear(); anchored[group] = '' }
    }
  } catch (error) {
    if (current() && revision === pathRevision) directoryError.value = message(error)
  } finally {
    if (revision === pathRevision) {
      pendingPath.value = ''
      if (current()) void refreshGit()
    }
  }
}, { immediate: true })

async function loadDirectory(path: string, force = false) {
  if (!available.value || !root.value || pendingPath.value || loadingDirs.has(path)) return
  const revision = pathRevision
  loadingDirs.add(path)
  dirErrors.delete(path)
  try { await files.directory(path, force) }
  catch (error) { if (current() && revision === pathRevision) dirErrors.set(path, message(error)) }
  finally { loadingDirs.delete(path) }
}

function selectDirectory(entry: FileEntryDto) {
  dirSelection.value = entry.path
  if (entry.kind !== 'directory' || entry.unsupportedName) return
  if (expanded.delete(entry.path)) {
    const draft = fileDraft.value
    if (draft && (draft.kind === 'rename' ? draft.anchor.startsWith(`${entry.path}/`) : inSubtree(draft.anchor, entry.path))) cancelFileEdit()
    return
  }
  expanded.add(entry.path)
  void loadDirectory(entry.path, files.stalePaths.has(entry.path))
}

async function refreshDirectory() {
  if (refreshingDirectory.value || fileWrite.value || confirmingDelete.value) return
  fileFeedback.value = null
  refreshingDirectory.value = true
  const revision = pathRevision, cwd = root.value
  const visible = directoryRows.value.filter(({ entry }) => expanded.has(entry.path)).map(({ entry }) => entry.path)
  try {
    void refreshGit()
    await loadDirectory(cwd, true)
    for (const path of visible) {
      if (!current() || pathRevision !== revision || !props.visible) break
      if (expanded.has(path)) await loadDirectory(path, true)
    }
  } finally { refreshingDirectory.value = false }
}

function selectTab(next: 'directory' | 'git') {
  if (tab.value === next) return
  tab.value = next
  if (next === 'git') void refreshGit()
}

function onTabKey(event: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  selectTab(event.key === 'Home' ? 'directory' : event.key === 'End' ? 'git' : tab.value === 'git' ? 'directory' : 'git')
  const parent = (event.target as HTMLElement).parentElement
  void nextTick(() => parent?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus())
}

function selectGit(group: GitGroup, row: GitTreeRow, event: MouseEvent | KeyboardEvent) {
  if (!row.entry) {
    if (!closedFolders[group].delete(row.path)) closedFolders[group].add(row.path)
    return
  }
  const target = selected[group]
  if (event.shiftKey && anchored[group]) {
    const visible = rows.value[group].filter(item => item.entry?.actionable).map(item => item.path)
    const a = visible.indexOf(anchored[group]), b = visible.indexOf(row.path)
    if (a !== -1 && b !== -1) {
      if (!event.ctrlKey && !event.metaKey) target.clear()
      for (const path of visible.slice(Math.min(a, b), Math.max(a, b) + 1)) target.add(path)
      return
    }
  }
  if (!event.ctrlKey && !event.metaKey) target.clear()
  if (row.entry.actionable) {
    if (!target.delete(row.path)) target.add(row.path)
    anchored[group] = row.path
  }
}

const actionable = computed(() => available.value && !!repo.value && !writingGroup.value && !gitLoading.value && !statusStale.value && !pendingPath.value)
async function changeIndex(group: GitGroup, scope: TerminalGitScope) {
  const repository = repo.value, cwd = root.value, revision = gitRevision
  if (!actionable.value || !repository || !cwd) return
  writingGroup.value = group
  indexError.value = null
  try {
    const result = await updateTerminalGitIndex(props.desktopId, props.connectionId, {
      cwd, root: repository.root, version: repository.version, action: group === 'staged' ? 'unstage' : 'stage', scope
    }, props.context)
    if (current() && revision === gitRevision) setRepository(result.repository)
  } catch (error) {
    if (current() && revision === gitRevision) {
      indexError.value = { group, message: `${gitErrorMessage(error).replace(/。$/, '')}。请刷新后核对暂存区。` }
      statusStale.value = true
    }
  } finally {
    writingGroup.value = null
    if (current() && revision !== gitRevision) void refreshGit()
  }
}

const names: Record<Section, string> = { staged: '暂存区', unstaged: '更改', history: 'Commit' }
const verbs: Record<GitGroup, string> = { staged: '取消暂存', unstaged: '暂存' }
function sectionBusy(section: Section) {
  return section === 'history' ? historyLoading.value : !!writingGroup.value || gitLoading.value
}
function sectionError(section: Section) {
  return section === 'history' ? historyError.value : indexError.value?.group === section ? indexError.value.message : ''
}
function sectionSummary(section: Section) {
  const error = sectionError(section)
  if (error) return error
  if (section === 'history') {
    if (historyLoading.value) return commits.value.length ? '正在加载更早的提交…' : '正在读取提交历史…'
    if (nextOffset.value === 0) return collapsed.history ? '展开后读取提交历史' : '尚未读取提交历史'
    if (!commits.value.length) return '没有提交记录'
    return nextOffset.value === null ? `共 ${commits.value.length} 条提交` : `已加载 ${commits.value.length} 条提交`
  }
  if (writingGroup.value === section) return `正在${verbs[section]}…`
  if (writingGroup.value) return `正在更新${names[section]}…`
  if (gitLoading.value) return '正在刷新状态…'
  const selection = selected[section].size
  return `${entries.value[section].length} 个文件${selection > 1 ? ` · 已选 ${selection} 项` : ''}`
}
function actionIcon(group: GitGroup) { return group === 'staged' ? 'undo' : 'plus' }
function toggleSection(section: Section) {
  collapsed[section] = !collapsed[section]
  if (section === 'history' && !collapsed.history && nextOffset.value === 0) void loadHistory()
}

async function loadHistory() {
  const offset = nextOffset.value, repository = repo.value
  if (!repository || !available.value || !props.visible || tab.value !== 'git' || collapsed.history || offset === null || historyLoading.value || pendingPath.value) return
  const revision = historyRevision
  historyLoading.value = true
  historyError.value = ''
  try {
    const result = await getTerminalGitHistory(props.desktopId, props.connectionId,
      { cwd: root.value, root: repository.root, head: repository.head, offset }, props.context)
    if (!current() || revision !== historyRevision) return
    commits.value = [...commits.value, ...result.commits]
    nextOffset.value = result.nextOffset
  } catch (error) {
    if (current() && revision === historyRevision) historyError.value = gitErrorMessage(error)
  } finally {
    if (revision === historyRevision) historyLoading.value = false
  }
}

function scrollHistory(event: Event) {
  const body = event.currentTarget as HTMLElement
  if (!historyError.value && body.scrollHeight - body.scrollTop - body.clientHeight < 64) void loadHistory()
}
function toggleCommit(hash: string) {
  if (openCommits.delete(hash)) return
  openCommits.add(hash)
  if (!commitFiles.has(hash)) void loadCommitFiles(hash)
}
async function loadCommitFiles(hash: string) {
  const repository = repo.value, state = commitFiles.get(hash)
  if (!repository || !canReadCommitFiles.value || state?.kind === 'loading' || state?.kind === 'loaded') return
  const revision = historyRevision, pending: CommitFilesState = { kind: 'loading' }
  commitFiles.set(hash, pending)
  try {
    const result = await getTerminalGitCommitFiles(props.desktopId, props.connectionId,
      { cwd: root.value, root: repository.root, commit: hash }, props.context)
    if (current() && revision === historyRevision) commitFiles.set(hash, { kind: 'loaded', files: result.files })
  } catch (error) {
    if (current() && revision === historyRevision) commitFiles.set(hash, { kind: 'error', message: gitErrorMessage(error) })
  } finally {
    if (commitFiles.get(hash) === pending) commitFiles.delete(hash)
  }
}
function retryCommitFiles(hash: string, event: MouseEvent) {
  // The retry button is replaced by the loading state; return focus to its disclosure.
  const button = event.currentTarget as HTMLButtonElement
  button.closest('.commit-item')?.querySelector('button')?.focus()
  void loadCommitFiles(hash)
}
const commitTimeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' })
function commitTime(time: string) { return commitTimeFormat.format(new Date(time)) }

function beforeSection(section: Section): Section | undefined {
  const index = sections.value.indexOf(section)
  const before = index > 0 ? sections.value[index - 1] : undefined
  return before && !collapsed[before] && !collapsed[section] ? before : undefined
}

function measuredWeights() {
  for (const section of sections.value) if (!collapsed[section]) weights[section] = Math.max(1, bodyEls[section]?.clientHeight || 1)
}
function adjust(before: Section, after: Section, a: number, b: number, distance: number) {
  const total = a + b
  const min = Math.min(40, total / 2)
  weights[before] = Math.max(min, Math.min(total - min, a + distance))
  weights[after] = total - weights[before]
}
function startResize(section: Section, event: PointerEvent) {
  const before = beforeSection(section)
  if (!before || event.button !== 0) return
  event.preventDefault()
  measuredWeights()
  resize = { pointer: event.pointerId, y: event.clientY, before, after: section, a: weights[before], b: weights[section] }
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}
function moveResize(event: PointerEvent) {
  if (resize?.pointer === event.pointerId) adjust(resize.before, resize.after, resize.a, resize.b, event.clientY - resize.y)
}
function endResize() { resize = null }
function resizeByKey(section: Section, event: KeyboardEvent) {
  const before = beforeSection(section)
  if (!before || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
  event.preventDefault()
  measuredWeights()
  adjust(before, section, weights[before], weights[section], event.key === 'ArrowUp' ? -16 : 16)
}
function sectionPercent(section: Section) {
  const before = beforeSection(section)
  return before ? Math.round(100 * weights[before] / (weights[before] + weights[section])) : 50
}
onBeforeUnmount(() => { disposed = true; pathRevision++; gitRevision++; historyRevision++ })
</script>

<template>
  <aside class="terminal-sidebar" aria-label="终端目录与 Git">
    <div class="sidebar-tabs">
      <div class="sidebar-tablist" role="tablist" aria-label="终端侧栏" @keydown="onTabKey">
        <button v-for="name in (['directory', 'git'] as const)" :id="`${windowId}-${name}-tab`" :key="name" type="button" role="tab" :aria-selected="tab === name" :aria-controls="`${windowId}-${name}`" :tabindex="tab === name ? 0 : -1" @click="selectTab(name)">
          {{ name === 'directory' ? '目录' : 'Git' }}
        </button>
      </div>
      <button type="button" class="icon-button" title="关闭侧栏" aria-label="关闭侧栏" @click="emit('close')"><DesktopIcon name="close" :size="16" /></button>
    </div>

    <div v-show="tab === 'directory'" :id="`${windowId}-directory`" role="tabpanel" :aria-labelledby="`${windowId}-directory-tab`" class="tab-panel">
      <div class="toolbar">
        <button v-if="root" ref="rootMenuButton" type="button" class="path clip root-menu" :title="root" :aria-label="`根目录操作：${root}`" aria-haspopup="menu" :disabled="!directoryActive"
          @click="directoryContextMenu(null, $event)" @contextmenu="directoryContextMenu(null, $event)" @keydown="onDirectoryRowKey(null, $event)">{{ root }}</button>
        <span v-else class="path clip">终端目录</span>
        <button type="button" class="icon-button" :title="folderLabel" :aria-label="folderLabel" :disabled="!canRead || reading || !!pendingPath || !!writingGroup || !!fileWrite || confirmingDelete" @click="emit('readDirectory')"><DesktopIcon name="terminal" :size="16" /></button>
        <button type="button" class="icon-button" title="全部折叠" aria-label="全部折叠" :disabled="!expanded.size" @click="expanded.clear(); cancelFileEdit()"><DesktopIcon name="collapse" :size="16" /></button>
        <button type="button" class="icon-button" title="显示隐藏项" aria-label="显示隐藏项" :aria-pressed="showHidden" @click="showHidden = !showHidden"><DesktopIcon name="eye" :size="16" /></button>
        <button type="button" class="icon-button" title="刷新目录与 Git 状态" aria-label="刷新目录与 Git 状态" :disabled="!available || !root || !!pendingPath || refreshingDirectory || loadingDirs.size > 0 || !!fileWrite || confirmingDelete" @click="refreshDirectory"><DesktopIcon name="refresh" :size="16" /></button>
      </div>
      <p :id="`${windowId}-directory-status`" class="status-strip" :class="{ 'is-busy': directoryBusy, error: !directoryBusy && (fileFeedback ? fileFeedback.error : rootError) }" :title="directorySummary" role="status">{{ directorySummary }}</p>
      <div class="scroll-body" :aria-busy="directoryBusy">
        <ul v-if="directoryRows.length" class="tree-list" aria-label="目录树">
          <li v-for="{ entry, depth } in directoryRows" :key="entry.path">
            <div class="row tree-row" :class="{ selected: dirSelection === entry.path }" :style="{ paddingInlineStart: `${8 + depth * 12}px` }" @contextmenu="directoryContextMenu(entry, $event)">
              <button v-show="fileDraft?.kind !== 'rename' || fileDraft.anchor !== entry.path" type="button" class="row-main" :aria-expanded="entry.kind === 'directory' ? expanded.has(entry.path) : undefined" :title="entry.name" @click="selectDirectory(entry)" @keydown="onDirectoryRowKey(entry, $event)">
                <DesktopIcon v-if="entry.kind === 'directory'" name="chevron" :size="12" :class="{ side: !expanded.has(entry.path) }" />
                <DesktopIcon :name="entry.kind === 'directory' ? 'folder' : 'file'" :size="15" />
                <span class="clip">{{ entry.name }}</span>
              </button>
              <template v-if="fileDraft?.kind === 'rename' && fileDraft.anchor === entry.path">
                <DesktopIcon :name="entry.kind === 'directory' ? 'folder' : 'file'" :size="15" />
                <input ref="nameInputs" class="edit-name" type="text" aria-label="重命名" :value="fileDraft.name" :readonly="!!fileWrite"
                  :aria-invalid="!!fileDraft.error" :aria-describedby="fileDraft.error ? `${windowId}-edit-error` : undefined"
                  @input="fileDraft.name = ($event.target as HTMLInputElement).value; fileDraft.error = ''" @keydown="onNameKey" @contextmenu.stop />
              </template>
              <button v-else type="button" class="icon-button row-action" :aria-label="`${entry.name}的更多操作`" title="更多操作" aria-haspopup="menu" :disabled="!directoryActive" @click="directoryContextMenu(entry, $event)"><DesktopIcon name="more" :size="14" /></button>
              <template v-for="group in (['staged', 'unstaged'] as const)" :key="group">
                <span v-if="statusByFile.get(entry.path)?.[group]" class="status-letter" :data-status="statusByFile.get(entry.path)?.[group]" :title="`${names[group]}：${gitStatusText(statusByFile.get(entry.path)?.[group] || '')}`">
                  <span aria-hidden="true">{{ gitStatusSymbol(statusByFile.get(entry.path)?.[group]) }}</span>
                  <span class="sr-only">{{ names[group] }}：{{ gitStatusText(statusByFile.get(entry.path)?.[group] || '') }}</span>
                </span>
              </template>
              <span v-if="loadingDirs.has(entry.path) && !refreshingDirectory" class="folder-loading" title="正在读取文件夹">
                <DesktopIcon name="loader" :size="14" />
              </span>
            </div>
            <template v-if="fileDraft?.anchor === entry.path">
              <div v-if="fileDraft.kind !== 'rename'" class="row create-row" :style="{ paddingInlineStart: `${20 + depth * 12}px` }" :aria-busy="!!fileWrite">
                <DesktopIcon :name="fileDraft.kind === 'directory' ? 'folder' : 'file'" :size="15" />
                <input ref="nameInputs" class="edit-name" type="text" :aria-label="fileDraft.kind === 'directory' ? '新建文件夹名' : '新建文件名'" :placeholder="fileDraft.kind === 'directory' ? '文件夹名' : '文件名'" :value="fileDraft.name" :readonly="!!fileWrite"
                  :aria-invalid="!!fileDraft.error" :aria-describedby="fileDraft.error ? `${windowId}-edit-error` : undefined"
                  @input="fileDraft.name = ($event.target as HTMLInputElement).value; fileDraft.error = ''" @keydown="onNameKey" @contextmenu.stop />
                <span v-if="fileWrite" class="folder-loading" title="正在创建"><DesktopIcon name="loader" :size="14" /></span>
              </div>
              <p v-if="fileDraft.error" :id="`${windowId}-edit-error`" class="note error" role="status">{{ fileDraft.error }}</p>
            </template>
            <span v-if="entry.kind === 'directory'" class="sr-only" role="status">{{ loadingDirs.has(entry.path) && !refreshingDirectory ? `正在读取文件夹 ${entry.name}` : '' }}</span>
            <p v-if="expanded.has(entry.path) && dirErrors.has(entry.path)" class="note error" role="status">{{ dirErrors.get(entry.path) }}</p>
          </li>
        </ul>
      </div>
    </div>

    <div v-show="tab === 'git'" :id="`${windowId}-git`" role="tabpanel" :aria-labelledby="`${windowId}-git-tab`" class="tab-panel git-panel">
      <div class="toolbar">
        <span class="clip path" :title="repo?.root">{{ repo?.branch || 'Git' }}</span>
        <button type="button" class="icon-button" :title="treeMode ? '切换列表' : '切换目录树'" :aria-label="treeMode ? '切换列表' : '切换目录树'" :aria-pressed="treeMode" @click="treeMode = !treeMode"><DesktopIcon :name="treeMode ? 'list' : 'tree'" :size="16" /></button>
        <button type="button" class="icon-button" title="刷新 Git 状态与历史" aria-label="刷新 Git 状态与历史" :disabled="!available || !root || !!pendingPath || gitLoading || !!writingGroup" @click="refreshGit(true)"><DesktopIcon name="refresh" :size="16" /></button>
      </div>
      <p v-show="gitOverview" :id="`${windowId}-git-status`" class="status-strip" :class="{ 'is-busy': gitLoading || pendingPath, error: gitError }" :title="gitOverview" role="status">{{ gitOverview }}</p>
      <div v-if="repo" class="git-sections">
        <section v-for="section in sections" :key="section" class="git-section" :aria-label="names[section]" :style="{ flexGrow: collapsed[section] ? 0 : weights[section] }">
          <div class="group-heading">
            <div v-if="beforeSection(section)" class="group-resize" role="separator" aria-orientation="horizontal" aria-label="调整相邻 Git 区块高度" :aria-valuenow="sectionPercent(section)" tabindex="0" @pointerdown="startResize(section, $event)" @pointermove="moveResize" @pointerup="endResize" @pointercancel="endResize" @lostpointercapture="endResize" @keydown="resizeByKey(section, $event)" />
            <button type="button" class="group-toggle" :aria-expanded="!collapsed[section]" :aria-controls="`${windowId}-git-${section}`" @click="toggleSection(section)">
              <DesktopIcon name="chevron" :size="14" :class="{ side: collapsed[section] }" />
              {{ names[section] }}
            </button>
            <template v-if="section !== 'history'">
              <button v-if="selected[section].size > 1" type="button" class="icon-button" :title="`${verbs[section]}选中项`" :aria-label="`${verbs[section]}选中项`" :disabled="!actionable" @click="changeIndex(section, { kind: 'files', paths: [...selected[section]] })"><DesktopIcon name="check" :size="16" /></button>
              <button type="button" class="icon-button" :title="`${verbs[section]}全部`" :aria-label="`${verbs[section]}全部`" :disabled="!actionable || !entries[section].some(entry => entry.actionable)" @click="changeIndex(section, { kind: 'group' })"><DesktopIcon :name="actionIcon(section)" :size="16" /></button>
            </template>
          </div>
          <p :id="`${windowId}-git-${section}-status`" class="status-strip" :class="{ 'is-busy': sectionBusy(section), error: sectionError(section) }" role="status">{{ sectionSummary(section) }}</p>
          <div v-show="!collapsed[section]" :id="`${windowId}-git-${section}`" :ref="el => setBody(section, el)" class="scroll-body group-body" :aria-busy="sectionBusy(section)" @scroll.passive="section === 'history' && scrollHistory($event)">
            <template v-if="section === 'history'">
              <ul class="tree-list" aria-label="提交历史">
                <li v-for="{ commit, open, change } in historyRows" :key="commit.hash" class="commit-item">
                  <button type="button" class="row commit-row" :title="commit.title || '无标题提交'" :aria-expanded="open" :aria-controls="`${windowId}-commit-${commit.hash}`" @click="toggleCommit(commit.hash)">
                    <DesktopIcon name="chevron" :size="12" :class="{ side: !open }" />
                    <span class="clip">{{ commit.title || '无标题提交' }}</span><time :datetime="commit.time">{{ commitTime(commit.time) }}</time>
                  </button>
                  <div v-show="open" :id="`${windowId}-commit-${commit.hash}`" class="commit-detail">
                    <template v-if="open">
                      <div class="commit-meta">{{ commit.author }} · <time :datetime="commit.time">{{ commit.time }}</time> · <code>{{ commit.hash }}</code></div>
                      <p v-if="change?.kind === 'loading'" class="commit-status" role="status">正在读取变更文件…</p>
                      <template v-else-if="change?.kind === 'loaded'">
                        <p class="commit-status" role="status">{{ change.files.length ? `${change.files.length} 个变更文件` : '该提交没有文件变更' }}</p>
                        <ul v-if="change.files.length" class="tree-list" aria-label="变更文件">
                          <li v-for="file in change.files" :key="`${file.status}:${file.path}`" class="commit-file">
                            <DesktopIcon name="file" :size="14" />
                            <span class="commit-file-path">{{ file.path }}</span>
                            <span class="status-letter" :data-status="file.status" :title="gitStatusText(file.status)">
                              <span aria-hidden="true">{{ file.status }}</span><span class="sr-only">{{ gitStatusText(file.status) }}</span>
                            </span>
                          </li>
                        </ul>
                      </template>
                      <template v-else>
                        <p v-if="change?.kind === 'error'" class="commit-status error" role="status">{{ change.message }}</p>
                        <div class="history-footer">
                          <button type="button" :disabled="!canReadCommitFiles" @click="retryCommitFiles(commit.hash, $event)">{{ change?.kind === 'error' ? '重试读取变更文件' : '读取变更文件' }}</button>
                        </div>
                      </template>
                      <pre v-if="commit.message.trim() !== commit.title">{{ commit.message }}</pre>
                    </template>
                  </div>
                </li>
              </ul>
              <div v-if="nextOffset !== null" class="history-footer">
                <button type="button" :disabled="!available || historyLoading || !!pendingPath" @click="loadHistory">{{ historyError ? '重试' : commits.length ? '加载更多' : '加载历史' }}</button>
              </div>
            </template>
            <template v-else>
              <ul v-if="rows[section].length" class="tree-list" :aria-label="names[section]">
                <li v-for="row in rows[section]" :key="`${row.entry ? 'file' : 'dir'}:${row.path}`" class="row git-row" :class="{ selected: selected[section].has(row.path) }" :style="{ paddingInlineStart: `${8 + row.depth * 12}px` }">
                  <button type="button" class="row-main" :title="gitAbsolutePath(repo.root, row.path)" :aria-expanded="row.entry ? undefined : !closedFolders[section].has(row.path)" :aria-pressed="row.entry ? selected[section].has(row.path) : undefined" @click="selectGit(section, row, $event)">
                    <DesktopIcon v-if="!row.entry" name="chevron" :size="12" :class="{ side: closedFolders[section].has(row.path) }" />
                    <DesktopIcon v-if="treeMode" :name="row.entry ? 'file' : 'folder'" :size="15" />
                    <span class="git-file-label">
                      <span class="clip">{{ row.name }}</span>
                      <span v-if="row.parentName" class="clip git-parent-name">{{ row.parentName }}</span>
                    </span>
                    <span v-if="row.entry" class="sr-only">{{ gitStatusText(row.entry[section] || '') }}</span>
                  </button>
                  <button type="button" class="icon-button row-action" :title="row.actionable ? `${verbs[section]} ${row.name}` : '冲突、子模块或嵌套仓库请在终端处理'" :aria-label="`${verbs[section]} ${row.name}`" :disabled="!actionable || !row.actionable" @click="changeIndex(section, row.entry ? { kind: 'files', paths: [row.path] } : { kind: 'folder', path: row.path })"><DesktopIcon :name="actionIcon(section)" :size="14" /></button>
                  <span v-if="row.entry" class="status-letter" :data-status="row.entry[section]" :title="gitStatusText(row.entry[section] || '')" aria-hidden="true">{{ gitStatusSymbol(row.entry[section]) }}</span>
                </li>
              </ul>
            </template>
          </div>
        </section>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.terminal-sidebar {
  --heading-height: 32px;
  --status-height: 24px;
  --row-min-height: 24px;
  --section-border: color-mix(in srgb, var(--color-border), var(--color-text-secondary) 60%);
  --git-add-fg: #00551e;
  --git-modify-fg: #812d00;
  --git-delete-fg: #970021;
  --git-type-fg: #1e3a8a;
  position: relative; height: 100%; min-width: 0; display: flex; flex-direction: column;
  background: var(--color-surface); color: var(--color-text); font-size: 12px;
}
:global(.dark .terminal-sidebar) {
  --git-add-fg: #57f59a;
  --git-modify-fg: #ffca3d;
  --git-delete-fg: #ff98a3;
  --git-type-fg: #bfdbfe;
}
.sidebar-tabs, .toolbar, .group-heading { display: flex; align-items: center; min-height: var(--heading-height); min-width: 0; flex-shrink: 0; }
.sidebar-tabs, .toolbar, .group-heading { padding-inline: 4px; gap: 4px; }
.sidebar-tabs { padding-inline-start: 8px; border-bottom: 1px solid var(--section-border); background: var(--color-background-soft); }
.sidebar-tablist { display: flex; flex: 1; min-width: 0; align-self: stretch; }
button { font: inherit; color: inherit; }
.icon-button, .row-main, .group-toggle, .row, .root-menu { border: 0; border-radius: 4px; background: transparent; }
.sidebar-tablist button { padding: 4px 12px; border: 0; border-bottom: 2px solid transparent; background: transparent; cursor: pointer; color: var(--color-text-secondary); }
.sidebar-tablist button[aria-selected='true'] { border-bottom-color: var(--color-accent); color: var(--color-heading); font-weight: 700; }
.icon-button[aria-pressed=true], .selected { background: var(--color-accent-soft); }
.icon-button { width: 26px; min-width: 26px; min-height: 26px; display: grid; place-items: center; padding: 0; cursor: pointer; }
.icon-button:disabled { cursor: default; opacity: .52; }
button:not(.row, .row-main, .row-action):enabled:hover { background: var(--color-accent-soft); }
button:focus-visible, [role=separator]:focus-visible { outline: 2px solid var(--color-border-hover); outline-offset: -2px; }
.tab-panel { position: relative; display: flex; flex: 1; flex-direction: column; min-height: 0; min-width: 0; }
.path, .clip { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.toolbar, .group-heading { background: var(--color-background-mute); color: var(--color-heading); }
.path { flex: 1; padding: 4px; font-weight: 600; }
.root-menu { min-height: var(--heading-height); text-align: start; }
.root-menu:enabled { cursor: pointer; }
.status-strip {
  flex: none; min-height: var(--status-height); box-sizing: border-box; margin: 0; padding: 2px 8px;
  border-bottom: 1px solid var(--section-border); background: var(--color-background-soft);
  color: var(--color-text-secondary); line-height: 1.5; font-variant-numeric: tabular-nums;
  overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
}
.status-strip.is-busy::before { content: ''; display: inline-block; width: 6px; height: 6px; margin-inline-end: 6px; border-radius: 50%; background: var(--color-accent); vertical-align: 1px; }
.status-strip.error { white-space: normal; overflow-wrap: anywhere; }
.scroll-body { flex: 1 1 0; overflow: auto; min-height: 0; }
.tree-list { list-style: none; padding: 0; margin: 0; }
.row { width: 100%; min-width: 0; min-height: var(--row-min-height); display: flex; align-items: center; gap: 4px; padding: 0 4px 0 8px; border-radius: 0; text-align: start; }
.row:hover, .row:focus-within { background: var(--color-accent-soft); }
.row .clip, .row-main { flex: 1; }
.row svg, .group-toggle svg { flex: none; }
.tree-row, .row-main, .group-toggle, .commit-row { cursor: pointer; }
.edit-name { flex: 1; min-width: 0; min-height: var(--row-min-height); padding: 0 4px; font: inherit; color: inherit; background: var(--color-background); border: 1px solid var(--color-border-hover); border-radius: 4px; }
.edit-name:focus { outline: 1px solid var(--color-accent); outline-offset: -1px; }
.side { transform: rotate(-90deg); }
.folder-loading, .status-letter { flex: none; min-width: 18px; text-align: center; }
.folder-loading { display: inline-flex; align-items: center; justify-content: center; color: var(--color-accent); }
.status-letter { font-weight: 400; }
.status-letter[data-status='D'], .status-letter[data-status='!'] { color: var(--git-delete-fg); }
.status-letter[data-status='A'], .status-letter[data-status='?'] { color: var(--git-add-fg); }
.status-letter[data-status='M'] { color: var(--git-modify-fg); }
.status-letter[data-status='T'] { color: var(--git-type-fg); }
.error { background: var(--color-state-danger-bg); color: var(--color-state-danger-fg); }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.note, .history-footer { margin: 0; padding: 4px 8px; overflow-wrap: anywhere; }
.git-sections { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: auto; }
.git-section { display: flex; flex-direction: column; flex: 1 0 calc(var(--heading-height) + var(--status-height)); }
.group-heading { position: relative; border-top: 1px solid var(--section-border); }
.group-resize { position: absolute; z-index: 1; inset: -3px 0 auto; height: 7px; cursor: row-resize; touch-action: none; }
.group-toggle { flex: 1; align-self: stretch; display: flex; align-items: center; min-width: 0; text-align: start; gap: 4px; padding: 0 4px; font-weight: 600; }
time { color: var(--color-text-secondary); font-weight: 400; flex: none; font-variant-numeric: tabular-nums; }
.group-body { overscroll-behavior: contain; }
.git-row { gap: 0; }
.git-row > :is(.row-action, .status-letter) { margin-inline-start: 4px; }
.icon-button.row-action { width: var(--row-min-height); min-width: var(--row-min-height); min-height: var(--row-min-height); }
.row-main { padding: 0; display: flex; align-items: center; gap: 4px; min-width: 0; min-height: var(--row-min-height); text-align: start; }
.git-file-label { display: flex; align-items: baseline; gap: 4px; flex: 1; min-width: 0; }
.git-file-label > .clip { flex: 0 1 auto; }
.git-parent-name { max-inline-size: 40%; color: var(--color-text-muted); font-size: 11px; }
.commit-row time { font-size: 11px; }
.commit-row[aria-expanded='true'] { background: var(--color-accent-soft); }
.history-footer { display: grid; gap: 4px; justify-items: start; }
.history-footer button { border: 1px solid var(--color-border); border-radius: 4px; background: var(--color-background-soft); padding: 4px 8px; cursor: pointer; }
.commit-detail { padding: 4px 8px 8px 24px; overflow-wrap: anywhere; background: var(--color-background-soft); }
.commit-meta, .commit-status { color: var(--color-text-secondary); }
.commit-status { margin: 4px 0; }
.commit-status.error { color: var(--color-state-danger-fg); }
.commit-file { display: flex; align-items: center; gap: 4px; min-height: var(--row-min-height); }
.commit-file svg { flex: none; }
.commit-file-path { flex: 1; min-width: 0; white-space: pre-wrap; }
.commit-detail .history-footer { padding-inline: 0; }
.commit-detail pre { margin: 4px 0 0; white-space: pre-wrap; font: inherit; }
@media (prefers-reduced-motion: no-preference) {
  .folder-loading svg { animation: terminal-folder-spin 1s linear infinite; }
  @keyframes terminal-folder-spin { to { transform: rotate(360deg); } }
}
@media (hover: hover) and (pointer: fine) {
  @media not (any-pointer: coarse) {
    :is(.git-row, .tree-row):not(:hover, :focus-within, .selected) > .row-action {
      width: 0; min-width: 0; margin-inline-start: 0; overflow: hidden; opacity: 0; pointer-events: none;
    }
  }
}
@media (any-pointer: coarse), (pointer: coarse) {
  .terminal-sidebar { --heading-height: 44px; }
  .group-toggle, .icon-button, .history-footer button { min-height: 44px; }
  .icon-button { width: 44px; min-width: 44px; }
  .toolbar { flex-wrap: wrap; }
  .toolbar .path { flex-basis: 100%; }
  .group-resize { height: 10px; }
}
@media (pointer: coarse) {
  .terminal-sidebar { --row-min-height: 44px; }
}
</style>
