import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { captureDesktopRequestContext, isDesktopRequestContextCurrent, statRemotePath, type DesktopRequestContext, type FileEntryDto, type OperationDto } from '@/api/desktop'
import { sharedDesktopRuntime } from '@/features/desktop/runtime/DesktopRuntime'

export const UPLOAD_WARNING_BYTES = 20 * 1024 * 1024
export interface UploadTarget { desktopId: string; connectionId: string; directory: string }
export interface DesktopUploadItem extends UploadTarget {
  id: string
  name: string
  size: number
  state: 'pending' | 'preparing' | 'uploading' | 'finished' | 'error' | 'cancelled'
  operation: OperationDto | null
  confirmedBytes: number
  error: string
}
interface StartUploadOptions {
  isCurrent: (target: UploadTarget) => boolean
  confirmLarge: (item: DesktopUploadItem) => Promise<boolean>
  resolveConflict: (entry: FileEntryDto, item: DesktopUploadItem) => Promise<'replace' | { name: string } | null>
  onOperationUpdated: (operation: OperationDto) => void
}

export const useDesktopUploadsStore = defineStore('desktop-uploads', () => {
  const items = ref<DesktopUploadItem[]>([])
  const visible = ref(false)
  const running = ref(false)
  const sources = new Map<string, File>()
  const contexts = new Map<string, DesktopRequestContext>()
  const observed = new Map<string, OperationDto>()
  let generation = 0
  let nextId = 0
  const pendingCount = computed(() => items.value.filter(item => item.state === 'pending').length)
  const activeCount = computed(() => items.value.filter(item => ['preparing', 'uploading'].includes(item.state)).length)
  const failedItems = computed(() => items.value.filter(item => item.state === 'error'))
  const queueItems = computed(() => items.value.filter(item => ['pending', 'preparing', 'uploading'].includes(item.state)))

  function removeItemById(id: string) {
    sources.delete(id)
    contexts.delete(id)
    items.value = items.value.filter(item => item.id !== id)
    if (!items.value.length) visible.value = false
  }

  function enqueue(files: File[], target: UploadTarget) {
    if (!target.desktopId || !target.connectionId || !target.directory.startsWith('/')) return
    const context = captureDesktopRequestContext()
    for (const file of files) {
      const id = `upload_${Date.now().toString(36)}_${nextId++}`
      sources.set(id, file)
      contexts.set(id, context)
      items.value.push({ ...target, id, name: file.name, size: file.size, state: 'pending', operation: null, confirmedBytes: 0, error: '' })
    }
    if (files.length) visible.value = true
  }
  function setVisible(value: boolean) { visible.value = value }
  function canRetry(id: string) { const context = contexts.get(id); return sources.has(id) && !!context && isDesktopRequestContextCurrent(context) }
  function remove(id: string) {
    const item = items.value.find(item => item.id === id)
    if (!item || ['preparing', 'uploading'].includes(item.state)) return
    removeItemById(id)
  }
  function clearFailed() {
    for (const item of items.value) {
      if (item.state === 'error') { sources.delete(item.id); contexts.delete(item.id) }
    }
    items.value = items.value.filter(item => item.state !== 'error')
    if (!items.value.length) visible.value = false
  }
  function retryFailed(id?: string) {
    let changed = false
    for (const item of items.value) {
      if (item.state !== 'error') continue
      if (id && item.id !== id) continue
      if (!canRetry(item.id)) continue
      item.state = 'pending'
      item.operation = null
      item.confirmedBytes = 0
      item.error = ''
      changed = true
    }
    return changed
  }
  function updateOperation(operation: OperationDto) {
    if (operation.kind !== 'file.upload') return
    if ((observed.get(operation.operationId)?.seq ?? -1) > operation.seq) return
    if (items.value.some(item => item.connectionId === operation.connectionId)) {
      observed.set(operation.operationId, operation)
      if (observed.size > 500) observed.delete(observed.keys().next().value as string)
    }
    const item = items.value.find(item => item.operation?.operationId === operation.operationId)
    if (!item || (item.operation && item.operation.seq > operation.seq)) return
    const context = contexts.get(item.id)
    if (!context || !isDesktopRequestContextCurrent(context)) return
    item.operation = operation
    if (!['queued', 'running', 'awaiting-user', 'transferring', 'verifying', 'committing'].includes(operation.state)) {
      if (operation.state === 'succeeded') {
        item.state = 'finished'
        removeItemById(item.id)
      } else if (operation.state === 'cancelled') {
        item.state = 'cancelled'
        removeItemById(item.id)
      } else {
        item.state = 'error'
        item.error = operation.error?.message || (operation.state === 'unknown' ? '结果未知，请核对远端目录，勿重复上传' : '上传失败，请核对远端目录')
        if (operation.state === 'unknown') { sources.delete(item.id); contexts.delete(item.id) }
      }
    }
  }
  function clear() {
    generation++
    for (const item of items.value) if (item.operation && item.state === 'uploading') sharedDesktopRuntime.abortLocalUpload(item.operation.operationId)
    sources.clear()
    contexts.clear()
    observed.clear()
    items.value = []
    visible.value = false
    running.value = false
  }
  function invalidate() {
    generation++
    for (const item of items.value) {
      if (['pending', 'preparing', 'uploading'].includes(item.state)) {
        if (item.operation) sharedDesktopRuntime.abortLocalUpload(item.operation.operationId)
        item.state = 'error'
        item.error = '原连接已中断，本地文件已释放；请核对远端结果后重新选择'
      }
    }
    sources.clear()
    contexts.clear()
    observed.clear()
    running.value = false
  }
  async function start(options: StartUploadOptions) {
    if (running.value) return
    running.value = true
    const currentGeneration = generation
    const batch = items.value.filter(item => item.state === 'pending')
    try {
      for (const item of batch) {
        if (currentGeneration !== generation) break
        if (!items.value.some(current => current.id === item.id)) continue
        const context = contexts.get(item.id)
        const current = () => currentGeneration === generation && !!context && isDesktopRequestContextCurrent(context) && options.isCurrent(item)
        const assertCurrent = () => { if (!current()) throw new Error('原上传连接已失效，不会上传到新目标') }
        item.state = 'preparing'
        try {
          assertCurrent()
          if (item.size > UPLOAD_WARNING_BYTES) {
            const confirmed = await options.confirmLarge(item)
            assertCurrent()
            if (!confirmed) { item.state = 'cancelled'; removeItemById(item.id); continue }
          }
          assertCurrent()
          let file = sources.get(item.id)
          if (!file) throw new Error('本地文件已释放，请重新选择')
          let existing: FileEntryDto | null = null
          const targetPath = `${item.directory.replace(/\/$/, '')}/${file.name}`
          try { existing = await statRemotePath(item.desktopId, item.connectionId, targetPath, context) }
          catch (err) { if (!(err instanceof Error && 'code' in err && err.code === 'RESOURCE_NOT_FOUND')) throw err }
          assertCurrent()
          let conflict: 'replace' | 'reject' = 'reject'
          if (existing) {
            const decision = await options.resolveConflict(existing, item)
            assertCurrent()
            if (!decision) { item.state = 'cancelled'; removeItemById(item.id); continue }
            if (decision === 'replace') conflict = 'replace'
            else {
              file = new File([file], decision.name, { type: file.type })
              sources.set(item.id, file)
              item.name = decision.name
            }
          }
          assertCurrent()
          item.state = 'uploading'
          const operation = await sharedDesktopRuntime.uploadFileInChunks({
            ...item, file, conflict, context, expectedVersion: conflict === 'replace' ? existing?.version || undefined : undefined,
            shouldContinue: () => current() && item.state === 'uploading',
            onProgress: bytes => { if (current()) item.confirmedBytes = bytes },
            onOperationUpdated: operation => {
              if (!current()) return
              const latest = observed.get(operation.operationId)
              item.operation = latest && latest.seq > operation.seq ? latest : operation
              updateOperation(item.operation)
              options.onOperationUpdated(operation)
            }
          })
          if (currentGeneration !== generation) break
          assertCurrent()
          updateOperation(operation)
        } catch (err) {
          if (currentGeneration !== generation) break
          if (!items.value.some(current => current.id === item.id)) continue
          if (!context || !isDesktopRequestContextCurrent(context)) { sources.delete(item.id); contexts.delete(item.id) }
          if (!item.operation || ['queued', 'running', 'awaiting-user', 'transferring', 'verifying', 'committing'].includes(item.operation.state)) {
            item.state = 'error'
            item.error = err instanceof Error ? err.message : '上传失败，请核对远端目录'
          }
        }
      }
    } finally {
      if (currentGeneration === generation) {
        running.value = false
        if (!items.value.some(item => ['pending', 'preparing', 'uploading', 'error'].includes(item.state))) {
          visible.value = false
        }
      }
    }
  }
  return {
    items,
    visible,
    running,
    pendingCount,
    activeCount,
    failedItems,
    queueItems,
    enqueue,
    setVisible,
    canRetry,
    remove,
    clearFailed,
    retryFailed,
    updateOperation,
    clear,
    invalidate,
    start
  }
})
