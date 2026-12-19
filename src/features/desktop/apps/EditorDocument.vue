<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { basicSetup } from 'codemirror'
import type { Extension } from '@codemirror/state'
import { desktopMessageBox as ElMessageBox } from '../shell/desktopDialogs'
import 'element-plus/es/components/message-box/style/css'
import { captureDesktopRequestContext, isDesktopRequestContextCurrent, readRemoteTextFile, saveRemoteTextFile, type FileEntryDto, type TextDocumentDto } from '@/api/desktop'
import { useDesktopStore, type DesktopEditorDocument } from '@/stores/desktop'
import { openDesktopContextMenu } from '../shell/contextMenu'
import DesktopIcon from '../shell/DesktopIcon.vue'
import { exportText } from './fileTypes'
import { fileSessionFor } from './fileSession'

const props = defineProps<{ windowId: string; documentId: string; path: string; initialConnectionId: string | null; target: DesktopEditorDocument['target'] }>()
const store = useDesktopStore()
const host = ref<HTMLElement | null>(null)
const error = ref('')
const status = ref(props.path ? '读取中…' : '')
function notifyError(message: string, title = '编辑器提示') {
  error.value = message
  void ElMessageBox.alert(message, title, { closeOnClickModal: false }).catch(() => {})
}
function notifyPickerError(message: string) {
  pickerError.value = message
  void ElMessageBox.alert(message, '选择保存位置', { closeOnClickModal: false }).catch(() => {})
}
let view: EditorView | null = null
type EditorEncodingOption = 'utf-8' | 'utf-8-bom' | 'gbk' | 'gb18030' | 'iso-8859-1'
const documentData = ref<TextDocumentDto | null>(null)
let savedText = ''
let savedBom = false
let savedEncoding: EditorEncodingOption = 'utf-8'
const encodingChoice = ref<EditorEncodingOption>('utf-8')
const saving = ref(false)
const picking = ref(false)
const pickerElement = ref<HTMLElement | null>(null)
let pickerReturnFocus: HTMLElement | null = null
const pickerPath = ref('')
const pickerName = ref('')
const pickerEntries = ref<FileEntryDto[]>([])
const pickerError = ref('')
const pickerBusy = ref(false)
let pickerGeneration = 0
let finishPicker: ((result: boolean) => void) | null = null
const resolutionPending = ref(false)
const readingRemote = ref(false)
let readGeneration = 0
const newlineChoice = ref<'lf' | 'crlf' | ''>('')
const remote = ref<TextDocumentDto | null>(null)
const conflict = ref(false)
const desktopId = store.desktopId
const context = captureDesktopRequestContext()
const configurationIdentity = store.configurationIdentity
const ownsDesktop = computed(() => store.desktopId === desktopId && store.configurationIdentity === configurationIdentity && isDesktopRequestContextCurrent(context))
function ownsConnection(id = connectionId.value) {
  return ownsDesktop.value && isDesktopRequestContextCurrent(context) && store.isConnected && store.activeConnection?.connectionId === id
}
const connectionId = ref(props.initialConnectionId)
const originalTarget = props.target
const sameTarget = computed(() => {
  const target = store.activeConnection?.target
  return !!target && !!originalTarget && target.host === originalTarget.host && target.port === originalTarget.port &&
    target.username === originalTarget.username && target.fingerprint === originalTarget.fingerprint && target.algorithm === originalTarget.algorithm
})
const canRecover = computed(() => ownsDesktop.value && store.isConnected && sameTarget.value && connectionId.value !== store.activeConnection?.connectionId)
let disposed = false
const editability = new Compartment()
const editable = () => [EditorState.readOnly.of(store.closePending), EditorView.editable.of(!store.closePending)]
watch(() => store.closePending, () => { view?.dispatch({ effects: editability.reconfigure(editable()) }) }, { flush: 'sync' })

function syncDocumentEncoding(observed: TextDocumentDto) {
  savedBom = Boolean(observed.bom)
  savedEncoding = observed.bom ? 'utf-8-bom' : 'utf-8'
  encodingChoice.value = savedEncoding
}
function onEncodingChange() {
  if (!documentData.value) return
  documentData.value.bom = encodingChoice.value === 'utf-8-bom'
  updateDirty()
}
function updateDirty() {
  const dirty = !!view && (view.state.doc.toString() !== savedText || encodingChoice.value !== savedEncoding)
  store.setEditorDocumentDirty(props.windowId, props.documentId, { dirty, saveHandler: save })
}
async function browseDirectory(path: string, force = false) {
  if (pickerBusy.value || !desktopId || !connectionId.value || !ownsConnection()) return
  const id = connectionId.value, generation = ++pickerGeneration
  const session = fileSessionFor(desktopId, id)
  let cached: ReturnType<typeof session.peek>
  if (!force) {
    try { cached = session.peek(path) } catch { cached = undefined }
  }
  pickerError.value = ''
  if (cached) {
    pickerPath.value = cached.path
    pickerEntries.value = cached.entries.filter(entry => !entry.unsupportedName && (entry.kind === 'directory' || entry.targetKind === 'directory' || entry.kind === 'file'))
    pickerBusy.value = false
    return
  }
  pickerBusy.value = true
  try {
    const directory = await session.directory(path, force)
    if (disposed || generation !== pickerGeneration || !ownsConnection(id)) return
    pickerPath.value = directory.path
    pickerEntries.value = directory.entries.filter(entry => !entry.unsupportedName && (entry.kind === 'directory' || entry.targetKind === 'directory' || entry.kind === 'file'))
  } catch (err) {
    if (generation === pickerGeneration) notifyPickerError(err instanceof Error ? err.message : '无法读取目录')
  } finally { if (generation === pickerGeneration) pickerBusy.value = false }
}
function closePicker(saved = false) {
  pickerGeneration++
  picking.value = false
  pickerBusy.value = false
  const finish = finishPicker
  finishPicker = null
  finish?.(saved)
  void nextTick(() => { if (!disposed) pickerReturnFocus?.focus(); pickerReturnFocus = null })
}
function pickerKeydown(event: KeyboardEvent) {
  if (event.key !== 'Tab' || !pickerElement.value) return
  const controls = [...pickerElement.value.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]')]
  if (!controls.length) { event.preventDefault(); return }
  const index = controls.indexOf(document.activeElement as HTMLElement)
  if (event.shiftKey && index <= 0) { event.preventDefault(); controls[controls.length - 1].focus() }
  else if (!event.shiftKey && (index < 0 || index === controls.length - 1)) { event.preventDefault(); controls[0].focus() }
}
async function chooseSaveTarget() {
  if (!desktopId || !connectionId.value || pickerBusy.value || !ownsConnection()) return
  const name = pickerName.value
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\0')) {
    notifyPickerError('请输入有效的单个文件名。'); return
  }
  const id = connectionId.value, generation = ++pickerGeneration
  pickerBusy.value = true; pickerError.value = ''
  try {
    const listing = await fileSessionFor(desktopId, id).directory(pickerPath.value, true)
    if (disposed || generation !== pickerGeneration || !ownsConnection(id)) return
    const targetPath = `${listing.path === '/' ? '' : listing.path}/${name}`
    const existing = listing.entries.find(entry => entry.name === name)
    let version: string | null = null
    if (existing) {
      if (existing.unsupportedName || (existing.kind !== 'file' && existing.targetKind !== 'file')) throw new Error('同名目标不是可编辑文件。')
      const observed = await readRemoteTextFile(desktopId, id, targetPath, context)
      if (disposed || generation !== pickerGeneration || !ownsConnection(id)) return
      await ElMessageBox.confirm(`目标文件“${name}”已存在，是否覆盖？`, '确认覆盖', { confirmButtonText: '覆盖', cancelButtonText: '取消', closeOnClickModal: false })
      version = observed.version
    }
    if (disposed || generation !== pickerGeneration || !picking.value || !ownsConnection(id)) return
    const saved = await performSave({ path: targetPath, version }, true)
    if (saved && !disposed && generation === pickerGeneration && picking.value) {
      closePicker(true)
    }
  } catch (err) {
    if (generation === pickerGeneration && err instanceof Error) notifyPickerError(err.message)
  } finally { if (generation === pickerGeneration) pickerBusy.value = false }
}
async function pickSaveTarget(): Promise<boolean> {
  if (picking.value || !connectionId.value || !ownsConnection()) return false
  pickerReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  picking.value = true
  void nextTick(() => pickerElement.value?.querySelector<HTMLInputElement>('input')?.focus())
  pickerName.value = props.path.split('/').pop() || ''
  pickerPath.value = ''
  pickerEntries.value = []
  const initial = props.path ? props.path.slice(0, props.path.lastIndexOf('/')) || '/' : store.activeConnection?.homePath
  if (initial) void browseDirectory(initial)
  else notifyPickerError('无法确定用户目录，请输入远端绝对路径。')
  return new Promise(resolve => { finishPicker = resolve })
}
async function performSave(target: { path: string; version: string | null }, createOrReplace: boolean): Promise<boolean> {
  if (saving.value || !view || !documentData.value || !desktopId || !store.activeConnection || !ownsConnection()) return false
  saving.value = true; error.value = ''; status.value = '保存中…'
  const snapshot = view.state.doc.toString()
  const baseline = documentData.value
  const id = connectionId.value
  if (!id) { saving.value = false; return false }
  try {
    const result = await saveRemoteTextFile(desktopId, id, {
      path: target.path, baseVersion: target.version, text: snapshot, bom: documentData.value.bom,
      newline: documentData.value.newline === 'mixed' ? newlineChoice.value as 'lf' | 'crlf' : documentData.value.newline,
      createOrReplace
    }, context)
    if (result.state !== 'succeeded' || typeof result.result?.newVersion !== 'string') {
      throw new Error(result.error?.message || '保存结果未知，请重新读取核对；草稿已保留')
    }
    if (disposed) return false
    if (!ownsConnection(id) || documentData.value !== baseline) throw new Error('保存期间身份、连接或版本已变化，请重新读取核对；不会自动重试')
    documentData.value.version = result.result.newVersion
    documentData.value.path = target.path
    store.updateEditorDocumentPath(props.windowId, props.documentId, target.path)
    if (documentData.value.newline === 'mixed') documentData.value.newline = newlineChoice.value as 'lf' | 'crlf'
    savedText = snapshot
    savedBom = Boolean(documentData.value.bom)
    savedEncoding = encodingChoice.value
    await fileSessionFor(desktopId, id).reconcile(target.path)
    updateDirty()
    if (view.state.doc.toString() !== snapshot) {
      status.value = '保存期间有新修改，请再次保存'
      return false
    }
    status.value = '已保存'
    return true
  } catch (err) { notifyError(err instanceof Error ? err.message : '保存失败'); status.value = '草稿已保留'; conflict.value = !createOrReplace && !!props.path; return false }
  finally { saving.value = false }
}
async function save(saveAs = false): Promise<boolean> {
  if (saving.value || picking.value || !view || !documentData.value || !desktopId || !store.activeConnection) return false
  if (!ownsDesktop.value || !isDesktopRequestContextCurrent(context)) { notifyError('原桌面身份已变化，草稿仅供复制或导出。'); return false }
  if (documentData.value.newline === 'mixed' && !newlineChoice.value) {
    notifyError('文件包含混合换行，请先选择保存时统一使用的换行格式。')
    return false
  }
  if (connectionId.value !== store.activeConnection.connectionId || !store.isConnected) { notifyError('原连接已断开，草稿保留；可导出，或重连同一目标后显式恢复。'); return false }
  if (saveAs || !props.path) return await pickSaveTarget()
  return await performSave({ path: props.path, version: documentData.value.version }, false)
}
function exportDraft() {
  if (!view) return
  const url = URL.createObjectURL(exportText(view.state.doc.toString(), documentData.value?.bom || false, documentData.value?.newline === 'crlf' ? 'crlf' : 'lf'))
  const link = document.createElement('a'); link.href = url; link.download = props.path.split('/').pop() || 'draft.txt'; link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
async function readRemote() {
  if (readingRemote.value) return null
  remote.value = null
  if (!desktopId || !connectionId.value || !ownsConnection()) return null
  const id = connectionId.value, generation = ++readGeneration
  readingRemote.value = true
  try {
    const observed = await readRemoteTextFile(desktopId, id, props.path, context)
    if (disposed || generation !== readGeneration || !ownsConnection(id)) return null
    remote.value = observed
    return observed
  }
  catch (err) { notifyError(err instanceof Error ? err.message : '无法读取远端内容') }
  finally { if (generation === readGeneration) readingRemote.value = false }
  return null
}
async function recoverDraft() {
  const current = store.activeConnection
  if (!canRecover.value || !desktopId || !current || !view || saving.value || resolutionPending.value || store.closePending) return
  resolutionPending.value = true
  const id = current.connectionId
  try {
    const observed = await readRemoteTextFile(desktopId, id, props.path, context)
    if (disposed || !ownsConnection(id) || !sameTarget.value) return
    remote.value = observed
    await ElMessageBox.confirm(`目标指纹：${current.target.fingerprint}\n账号：${current.target.username}@${current.target.host}:${current.target.port}\n路径：${observed.path}\n新基线：${observed.version}\n将保留当前草稿并关联到此版本，不会自动写入；请先核对远端内容。`, '显式恢复草稿到同一目标', { closeOnClickModal: false })
    if (disposed || !ownsConnection(id) || !sameTarget.value) return
    connectionId.value = id
    documentData.value = observed
    syncDocumentEncoding(observed)
    savedText = observed.text.replace(/\r\n|\r/g, '\n')
    store.bindRecoveredEditor(props.windowId, id, props.documentId)
    conflict.value = false; error.value = ''; status.value = '草稿已关联新版本，尚未保存'; updateDirty()
  } catch (err) { if (err instanceof Error) notifyError(err.message) }
  finally { resolutionPending.value = false }
}
async function resolveConflict(overwrite: boolean) {
  if (saving.value || resolutionPending.value || store.closePending) return
  resolutionPending.value = true
  try {
  const id = connectionId.value
  const observed = await readRemote()
  if (!observed || !view) return
  try { await ElMessageBox.confirm(overwrite ? '将用草稿覆盖刚读取的远端版本；之后若再变化仍会拒绝保存。' : '重新载入将丢弃当前草稿。可先导出备份。', overwrite ? '确认覆盖当前版本' : '放弃草稿', { closeOnClickModal: false }) }
  catch { return }
   if (disposed || !ownsConnection(id) || connectionId.value !== id) return
  documentData.value = observed
  if (overwrite) { if (await save()) conflict.value = false }
  else {
    syncDocumentEncoding(observed)
    savedText = observed.text.replace(/\r\n|\r/g, '\n')
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: savedText } })
    conflict.value = false; error.value = ''; status.value = '已重新载入'; updateDirty()
  }
  } finally { resolutionPending.value = false }
}
async function language(): Promise<Extension> {
  const ext = props.path.split('.').pop()?.toLowerCase()
  if (ext === 'json') return (await import('@codemirror/lang-json')).json()
  if (['js', 'ts', 'jsx', 'tsx'].includes(ext || '')) return (await import('@codemirror/lang-javascript')).javascript({ typescript: ext?.includes('ts'), jsx: ext?.endsWith('x') })
  if (ext === 'py') return (await import('@codemirror/lang-python')).python()
  if (['yaml', 'yml'].includes(ext || '')) return (await import('@codemirror/lang-yaml')).yaml()
  if (ext === 'css') return (await import('@codemirror/lang-css')).css()
  if (ext === 'sql') return (await import('@codemirror/lang-sql')).sql()
  if (['xml', 'svg'].includes(ext || '')) return (await import('@codemirror/lang-xml')).xml()
  if (['html', 'htm'].includes(ext || '')) return (await import('@codemirror/lang-html')).html()
  if (['md', 'markdown'].includes(ext || '')) return (await import('@codemirror/lang-markdown')).markdown()
  return []
}
function openEditorContextMenu(event: MouseEvent) {
  event.preventDefault()
  event.stopPropagation()
  const sel = view ? view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to) : ''
  openDesktopContextMenu({
    x: event.clientX,
    y: event.clientY,
    title: props.path.split('/').pop() || '编辑器',
    items: [
      {
        id: 'editor-save',
        label: '保存',
        shortcut: 'Ctrl+S',
        disabled: !documentData.value || saving.value || !ownsConnection(),
        dividerAfter: true,
        action: () => { void save() }
      },
      {
        id: 'editor-save-as',
        label: '另存为',
        disabled: !documentData.value || saving.value || picking.value || !ownsConnection(),
        action: () => { void save(true) }
      },
      {
        id: 'editor-copy',
        label: '复制选中内容',
        shortcut: 'Ctrl+C',
        disabled: !sel,
        action: async () => {
          try { if (sel) await navigator.clipboard.writeText(sel) } catch { notifyError('剪贴板复制不可用') }
        }
      },
      {
        id: 'editor-paste',
        label: '粘贴',
        shortcut: 'Ctrl+V',
        disabled: !view || store.closePending,
        action: async () => {
          try {
            const text = await navigator.clipboard.readText()
            if (text && view) {
              const main = view.state.selection.main
              view.dispatch({ changes: { from: main.from, to: main.to, insert: text } })
            }
          } catch { notifyError('剪贴板粘贴不可用') }
        }
      },
      {
        id: 'editor-select-all',
        label: '全选',
        shortcut: 'Ctrl+A',
        dividerAfter: true,
        disabled: !view,
        action: () => {
          if (view) view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } })
        }
      },
      {
        id: 'editor-export',
        label: '导出本地草稿',
        disabled: !documentData.value,
        action: () => exportDraft()
      }
    ],
    returnFocusEl: host.value
  })
}
onMounted(async () => {
  if (!host.value || !desktopId || !store.activeConnection || !ownsConnection()) return
  try {
    if (!connectionId.value) return
    const observed: TextDocumentDto = props.path
      ? await readRemoteTextFile(desktopId, connectionId.value, props.path, context)
      : { path: '', size: '0', version: '', versionStrength: 'content-hash', encoding: 'utf-8', bom: false, newline: 'lf', text: '', contentType: 'text/plain' }
    if (disposed || !host.value || !ownsConnection()) return
    documentData.value = observed
    syncDocumentEncoding(observed)
    savedText = documentData.value.text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    const syntax = await language().catch(() => [])
    if (disposed || !host.value || !ownsConnection()) return
    view = new EditorView({ parent: host.value, state: EditorState.create({ doc: savedText, extensions: [
      basicSetup, syntax, editability.of(editable()), keymap.of([{ key: 'Mod-s', run: () => { if (!store.closePending && !view?.composing) void save(); return true } }]),
      EditorView.updateListener.of((update) => { if (update.docChanged) updateDirty() }),
      EditorView.lineWrapping
    ] }) })
    status.value = props.path ? '已读取' : ''; updateDirty()
  } catch (err) { notifyError(err instanceof Error ? err.message : '读取失败'); status.value = '无法编辑' }
})
watch(ownsDesktop, owns => {
  if (!owns) { readGeneration++; readingRemote.value = false; closePicker(false); remote.value = null; notifyError('原桌面身份已变化，草稿仅供复制或导出。'); status.value = '草稿已保留' }
}, { flush: 'sync' })
onBeforeUnmount(() => { disposed = true; readGeneration++; closePicker(false); view?.destroy() })
</script>
<template>
  <div class="editor-app" @contextmenu="openEditorContextMenu">
    <div class="editor-toolbar">
      <div class="toolbar-actions">
        <button
          type="button"
          class="toolbar-icon-btn"
          :disabled="!documentData || saving || picking || !ownsConnection()"
          title="保存（Ctrl+S）— 采用同目录原子替换"
          aria-label="保存"
          @click="save()"
        >
          <span v-if="saving && !picking" class="btn-spin-icon" aria-hidden="true">
            <DesktopIcon name="loader" :size="16" />
          </span>
          <DesktopIcon v-else name="save" :size="16" />
        </button>
        <button
          type="button"
          class="toolbar-icon-btn"
          :disabled="!documentData || saving || picking || !ownsConnection()"
          title="另存为 — 选择目标目录与文件名"
          aria-label="另存为"
          @click="save(true)"
        >
          <DesktopIcon name="save-as" :size="16" />
        </button>
        <button
          v-if="canRecover"
          type="button"
          class="toolbar-icon-btn is-recover"
          :disabled="saving || resolutionPending || readingRemote || store.closePending"
          title="核对新版本并恢复草稿"
          aria-label="核对新版本并恢复草稿"
          @click="recoverDraft"
        >
          <DesktopIcon name="refresh" :size="16" />
        </button>
        <label v-if="documentData" class="encoding-select" title="文件编码格式">
          <DesktopIcon name="encoding" :size="14" />
          <select v-model="encodingChoice" aria-label="编码类型" @change="onEncodingChange">
            <option value="utf-8">UTF-8</option>
            <option value="utf-8-bom">UTF-8 BOM</option>
            <option value="gbk">GBK</option>
            <option value="gb18030">GB18030</option>
            <option value="iso-8859-1">ISO-8859-1</option>
          </select>
        </label>
      </div>
      <div class="toolbar-meta">
        <span v-if="path" class="meta-path" :title="path">{{ path }}</span>
        <span v-if="status" class="meta-badge" role="status">{{ status }}</span>
        <span v-if="documentData" class="meta-encoding" title="换行格式">{{ documentData.newline.toUpperCase() }}</span>
        <label v-if="documentData?.newline === 'mixed'" class="newline-select" title="统一换行格式">
          <select v-model="newlineChoice" aria-label="统一换行格式">
            <option value="">请选择换行</option>
            <option value="lf">LF</option>
            <option value="crlf">CRLF</option>
          </select>
        </label>
      </div>
    </div>
    <section v-if="conflict || canRecover" class="conflict-panel" aria-label="保存冲突与草稿恢复">
      <p class="conflict-text">草稿保留。基线版本：{{ documentData?.version }}；远端版本：{{ remote?.version || '尚未读取' }}</p>
      <div v-if="!canRecover" class="conflict-actions">
        <button type="button" class="toolbar-btn" :disabled="saving || resolutionPending || readingRemote" @click="readRemote">查看远端内容</button>
        <button type="button" class="toolbar-btn" :disabled="saving || resolutionPending || readingRemote" @click="resolveConflict(false)">重新载入并放弃草稿</button>
        <button type="button" class="toolbar-btn is-primary" :disabled="saving || resolutionPending || readingRemote" @click="resolveConflict(true)">确认覆盖当前版本</button>
        <button type="button" class="toolbar-btn" :disabled="saving || resolutionPending" @click="conflict = false">取消</button>
      </div>
      <pre v-if="remote" class="conflict-preview">{{ remote.text }}</pre>
    </section>
    <div ref="host" class="editor-host" />
    <div v-if="picking" class="picker-backdrop" @contextmenu.stop>
      <section ref="pickerElement" class="save-picker" role="dialog" aria-modal="true" aria-label="选择保存位置" @keydown="pickerKeydown" @keydown.esc.stop="!saving && closePicker(false)">
        <header class="picker-header">
          <div class="picker-title-group">
            <DesktopIcon name="folder" :size="18" />
            <h2>选择保存位置</h2>
          </div>
          <button type="button" class="picker-close-btn" :disabled="saving" aria-label="关闭保存位置选择" title="关闭（Esc）" @click="closePicker(false)">
            <DesktopIcon name="close" :size="15" />
          </button>
        </header>
        <form class="picker-path-bar" @submit.prevent="browseDirectory(pickerPath)">
          <button
            type="button"
            class="picker-icon-btn"
            :disabled="pickerBusy || saving || !pickerPath || pickerPath === '/'"
            title="返回上级目录"
            aria-label="上一级"
            @click="browseDirectory(pickerPath.slice(0, pickerPath.lastIndexOf('/')) || '/')"
          >
            <DesktopIcon name="arrow-up" :size="16" />
          </button>
          <button
            type="button"
            class="picker-icon-btn"
            :disabled="pickerBusy || saving || !pickerPath"
            title="刷新当前目录"
            aria-label="刷新目录"
            @click="browseDirectory(pickerPath, true)"
          >
            <DesktopIcon name="refresh" :size="16" />
          </button>
          <label class="picker-field">
            <span class="picker-field-label">远端目录</span>
            <input v-model="pickerPath" required :disabled="pickerBusy || saving" placeholder="/home/user" />
          </label>
          <button type="submit" class="picker-action-btn" :disabled="pickerBusy || saving">打开</button>
        </form>
        <div v-if="pickerBusy && !saving" class="picker-loading" role="status" aria-live="polite">
          <span class="picker-loading-spinner" aria-hidden="true">
            <DesktopIcon name="loader" :size="20" />
          </span>
          <span>正在加载目录…</span>
        </div>
        <ul v-else class="picker-list" aria-label="远端目录内容">
          <li v-for="entry in pickerEntries" :key="entry.path">
            <button
              type="button"
              class="picker-entry-btn"
              :class="{ 'is-selected': entry.kind === 'file' && pickerName === entry.name }"
              :disabled="pickerBusy || saving"
              @click="entry.kind === 'directory' || entry.targetKind === 'directory' ? browseDirectory(entry.path) : pickerName = entry.name"
            >
              <DesktopIcon :name="entry.kind === 'directory' || entry.targetKind === 'directory' ? 'folder' : 'file'" :size="16" />
              <span class="picker-entry-name">{{ entry.name }}</span>
            </button>
          </li>
          <li v-if="!pickerEntries.length" class="picker-empty">当前目录为空</li>
        </ul>
        <form class="picker-footer" @submit.prevent="chooseSaveTarget">
          <label class="picker-field">
            <span class="picker-field-label">文件名</span>
            <input v-model="pickerName" required :disabled="pickerBusy || saving" placeholder="输入保存文件名" />
          </label>
          <div class="picker-footer-actions">
            <button type="button" class="picker-action-btn" :disabled="saving" @click="closePicker(false)">取消</button>
            <button type="submit" class="picker-action-btn is-primary" :disabled="pickerBusy || saving || !pickerPath" aria-label="保存">
              <span v-if="pickerBusy || saving" class="btn-spin-icon" aria-hidden="true">
                <DesktopIcon name="loader" :size="14" />
              </span>
              <DesktopIcon v-else name="save" :size="14" />
              <span>{{ pickerBusy || saving ? '保存中…' : '保存' }}</span>
            </button>
          </div>
        </form>
      </section>
    </div>
  </div>
</template>
<style scoped>
.editor-app {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--color-surface);
  color: var(--color-text);
}

.editor-toolbar {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px;
  align-items: center;
  padding: 4px 10px;
  background: var(--color-panel-header);
  border-bottom: 1px solid var(--color-border);
}

.toolbar-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.toolbar-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--color-text-secondary);
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.toolbar-icon-btn:hover:not(:disabled),
.toolbar-icon-btn:focus-visible:not(:disabled) {
  background: var(--color-accent-soft);
  color: var(--color-text);
}

.toolbar-icon-btn:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}

.encoding-select {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.encoding-select:hover,
.encoding-select:focus-within {
  background: var(--color-accent-soft);
  color: var(--color-text);
}

.encoding-select select {
  border: 0;
  background: transparent;
  color: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  outline: none;
  padding-right: 2px;
}

.encoding-select select option {
  background: var(--color-surface);
  color: var(--color-text);
}

.toolbar-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 28px;
  padding: 4px 10px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-surface);
  color: var(--color-text);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease;
}

.toolbar-btn:hover:not(:disabled) {
  background: var(--color-accent-soft);
  border-color: var(--color-border-hover);
}

.toolbar-btn.is-primary {
  background: var(--color-accent);
  color: var(--color-on-accent);
  border-color: var(--color-accent);
}

.toolbar-btn.is-primary:hover:not(:disabled) {
  filter: brightness(1.06);
  background: var(--color-accent);
}

.toolbar-btn:disabled {
  cursor: not-allowed;
  border-style: dashed;
  opacity: 0.55;
}

.toolbar-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: 12px;
  color: var(--color-text-secondary);
}

.meta-path {
  max-width: 280px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  color: var(--color-text-secondary);
}

.meta-badge,
.meta-encoding {
  padding: 2px 6px;
  border: 0;
  border-radius: 4px;
  background: var(--color-background-soft);
  font-size: 11px;
  white-space: nowrap;
}

.newline-select {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
}

.newline-select select {
  padding: 2px 6px;
  border: 0;
  border-radius: 4px;
  background: var(--color-background-soft);
  color: var(--color-text);
  font-size: 11px;
  cursor: pointer;
}

.editor-error {
  margin: 0;
  padding: 6px 12px;
  font-size: 12px;
  font-weight: 600;
  background: var(--color-background-soft);
  border-bottom: 1px solid var(--color-border);
}

.conflict-panel {
  padding: 8px 12px;
  max-height: 40%;
  overflow: auto;
  background: var(--color-background-soft);
  border-bottom: 1px solid var(--color-border);
}

.conflict-text {
  margin: 0 0 6px;
  font-size: 12px;
}

.conflict-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.conflict-preview {
  margin: 8px 0 0;
  padding: 8px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-background);
  font-size: 12px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.editor-host {
  flex: 1;
  min-height: 100px;
  overflow: auto;
  background: var(--color-background);
}

.editor-host :deep(.cm-editor) {
  min-height: 100%;
  background: var(--color-background);
  color: var(--color-text);
  font-size: 13px;
}

.editor-host :deep(.cm-editor.cm-focused) {
  outline: none;
}

.editor-host :deep(.cm-scroller) {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  line-height: 1.55;
}

.editor-host :deep(.cm-gutters) {
  background: var(--color-background-soft);
  color: var(--color-text-secondary);
  border-right: 1px solid var(--color-border);
}

.editor-host :deep(.cm-lineNumbers .cm-gutterElement) {
  padding: 0 10px 0 8px;
  color: var(--color-text-secondary);
  opacity: 0.45;
  font-variant-numeric: tabular-nums;
}

.editor-host :deep(.cm-activeLineGutter) {
  background: rgba(59, 130, 246, 0.1) !important;
  color: var(--color-text) !important;
  opacity: 0.9 !important;
  font-weight: 600;
}

.editor-host :deep(.cm-activeLine) {
  background: rgba(59, 130, 246, 0.06) !important;
}

.editor-host :deep(.cm-selectionBackground) {
  background: rgba(59, 130, 246, 0.22) !important;
}

.editor-host :deep(.cm-editor.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground) {
  background: rgba(59, 130, 246, 0.28) !important;
}

.editor-host :deep(.cm-content ::selection) {
  background: rgba(59, 130, 246, 0.28);
}

.picker-backdrop {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: rgb(0 0 0 / 45%);
  z-index: 5;
}

.save-picker {
  overflow:auto;
  overscroll-behavior:contain;
  width: min(36rem, 94%);
  max-height: 88%;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px;
  background: var(--color-surface);
  color: var(--color-text);
  border: 1px solid var(--color-border);
  border-radius: 10px;
  box-shadow: 0 16px 36px rgb(0 0 0 / 24%);
}

.picker-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--color-border);
}

.picker-title-group {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--color-heading);
}

.save-picker h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}

.picker-close-btn {
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--color-text-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.picker-close-btn:hover {
  background: var(--color-accent-soft);
  color: var(--color-text);
}

.picker-path-bar,
.picker-footer {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.picker-footer {
  padding-top: 8px;
  border-top: 1px solid var(--color-border);
}

.picker-field {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 180px;
  font-size: 12px;
}

.picker-field-label {
  color: var(--color-text-secondary);
  font-weight: 500;
  white-space: nowrap;
}

.picker-field input {
  flex: 1;
  min-width: 0;
  min-height: 32px;
  padding: 4px 10px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-background);
  color: var(--color-text);
  font-size: 13px;
}

.picker-field input:focus-visible {
  outline: 2px solid var(--color-border-hover);
  outline-offset: -1px;
}

.picker-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-background-soft);
  color: var(--color-text);
  cursor: pointer;
  flex-shrink: 0;
}

.picker-action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 32px;
  padding: 4px 12px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-background-soft);
  color: var(--color-text);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}

.picker-icon-btn:hover:not(:disabled),
.picker-action-btn:hover:not(:disabled) {
  background: var(--color-accent-soft);
  border-color: var(--color-border-hover);
}

.picker-action-btn.is-primary {
  background: var(--color-accent);
  color: var(--color-on-accent);
  border-color: var(--color-accent);
}

.picker-icon-btn:disabled,
.picker-action-btn:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.picker-footer-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.picker-alert {
  margin: 0;
  padding: 6px 10px;
  border-radius: 6px;
  background: var(--color-background-soft);
  font-size: 12px;
  font-weight: 600;
  border: 1px solid var(--color-border-hover);
}

.picker-loading {
  flex: 1;
  min-height: 140px;
  max-height: 240px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-background);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--color-text-secondary);
  font-size: 13px;
}

.picker-loading-spinner,
.btn-spin-icon {
  display: inline-flex;
  color: inherit;
  animation: picker-spin 1s linear infinite;
}
.picker-loading-spinner {
  color: var(--color-accent);
}

@keyframes picker-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

.picker-list {
  flex: 1;
  min-height: 140px;
  max-height: 240px;
  overflow: auto;
  list-style: none;
  padding: 4px;
  margin: 0;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-background);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.picker-entry-btn {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--color-text);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.picker-entry-btn:hover:not(:disabled) {
  background: var(--color-accent-soft);
}

.picker-entry-btn.is-selected {
  background: var(--color-accent-soft);
  border-color: var(--color-border-hover);
  font-weight: 600;
}

.picker-entry-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.picker-empty {
  padding: 24px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--color-text-muted);
}
.save-picker > * { flex-shrink:0; }
@media (pointer:coarse) {
  .editor-app :is(button,input,select,.encoding-select) { min-height:44px; min-width:44px; }
  .editor-app :is(input,select) { font-size:16px; }
}
@media (max-width:768px), (max-height:480px) {
  .editor-toolbar { flex:none; flex-wrap:nowrap; overflow-x:auto; padding:4px; }
  .toolbar-actions, .toolbar-meta { flex:none; flex-wrap:nowrap; }
  .save-picker { padding:8px; max-height:96%; }
  .picker-field { min-width:min(100%,180px); }
}
</style>
