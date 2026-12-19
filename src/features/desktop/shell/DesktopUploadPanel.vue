<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useDesktopStore } from '@/stores/desktop'
import { useDesktopUploadsStore, UPLOAD_WARNING_BYTES, type DesktopUploadItem } from '@/stores/desktopUploads'
import { formatFileSize } from '../apps/filePresentation'
import { desktopMessageBox } from './desktopDialogs'
import DesktopIcon from './DesktopIcon.vue'

const store = useDesktopStore()
const uploads = useDesktopUploadsStore()
const error = ref('')
const activeTab = ref<'queue' | 'failed'>('queue')
const stages: Record<string, string> = {
  queued: '等待远端',
  running: '处理中',
  'awaiting-user': '等待确认',
  transferring: '传输中',
  verifying: '核验中',
  committing: '提交中（不可取消）',
  succeeded: '上传成功',
  cancelled: '已取消',
  failed: '上传失败',
  interrupted: '已中断，请核对',
  unknown: '结果未知，请核对'
}

const queueItems = computed(() =>
  uploads.items.filter((item) => ['pending', 'preparing', 'uploading'].includes(item.state))
)
const failedItems = computed(() => uploads.items.filter((item) => item.state === 'error'))
const displayedItems = computed(() => (activeTab.value === 'failed' ? failedItems.value : queueItems.value))
const canRetryAnyFailed = computed(() =>
  failedItems.value.some((item) => (typeof uploads.canRetry === 'function' ? uploads.canRetry(item.id) : true))
)

watch(
  () => [queueItems.value.length, failedItems.value.length, uploads.running] as const,
  ([queueLen, failedLen, isRunning], prev) => {
    if (prev && prev[0] < queueLen) {
      activeTab.value = 'queue'
      return
    }
    if (!isRunning && queueLen === 0 && failedLen > 0) {
      activeTab.value = 'failed'
    } else if (activeTab.value === 'failed' && failedLen === 0 && queueLen > 0) {
      activeTab.value = 'queue'
    }
  },
  { immediate: true }
)

function fullPath(item: DesktopUploadItem) {
  const dir = item.directory === '/' ? '' : item.directory.replace(/\/$/, '')
  return `${dir}/${item.name}`
}

function label(item: DesktopUploadItem) {
  if (item.state === 'pending') return item.size > UPLOAD_WARNING_BYTES ? '待上传 · 超过 20 MiB，开始前需确认' : '待上传'
  if (item.state === 'preparing') return '检查大小与同名目标'
  if (item.state === 'error') return item.error || stages[item.operation?.state || 'failed']
  if (item.state === 'cancelled') return '已停止'
  return stages[item.operation?.state || 'transferring'] || '等待结果'
}

function completed(item: DesktopUploadItem) {
  return Math.min(item.size, Math.max(item.confirmedBytes, Number(item.operation?.progress?.completedBytes || 0)))
}

function progressRatio(item: DesktopUploadItem) {
  if (item.state === 'pending') return 0
  if (item.state === 'error') return 0
  if (!item.size || item.size <= 0) return item.state === 'uploading' ? 1 : 0
  return Math.max(0, Math.min(1, completed(item) / item.size))
}

function isRetryable(item: DesktopUploadItem) {
  return typeof uploads.canRetry === 'function' ? uploads.canRetry(item.id) : true
}

async function start() {
  error.value = ''
  activeTab.value = 'queue'
  await uploads.start({
    isCurrent: (target) =>
      store.desktopId === target.desktopId &&
      store.activeConnection?.connectionId === target.connectionId &&
      store.isConnected &&
      !store.closePending,
    confirmLarge: async (item) => {
      try {
        await desktopMessageBox.confirm(
          `${item.name} 为 ${formatFileSize(String(item.size))}，超过 20 MiB。建议停止并使用专用 SFTP/scp。继续仍受服务端硬上限约束。\n目标：${item.directory}`,
          '大文件提醒',
          {
            confirmButtonText: '仍然上传',
            cancelButtonText: '停止此文件',
            closeOnClickModal: false,
            autofocus: false
          }
        )
        return true
      } catch {
        return false
      }
    },
    resolveConflict: async (entry, item) => {
      if ((entry.targetKind || entry.kind) !== 'file' || !entry.version) {
        error.value = `${item.name}：目标为非普通文件或版本未知，不会覆盖`
        void desktopMessageBox.alert(error.value, '上传冲突提示', { closeOnClickModal: false }).catch(() => {})
        return null
      }
      try {
        await desktopMessageBox.confirm(
          `${fullPath(item)} 已存在。覆盖将原子替换所核对的版本，也可以为上传文件改名。`,
          '同名文件',
          {
            confirmButtonText: '覆盖当前版本',
            cancelButtonText: '改名',
            distinguishCancelAndClose: true,
            closeOnClickModal: false
          }
        )
        return 'replace'
      } catch (reason) {
        if (reason !== 'cancel') return null
        try {
          const answer = await desktopMessageBox.prompt('输入上传文件的新名称，不覆盖同名项', '上传改名', {
            inputValidator: (value) =>
              (!!value && !/[/\u0000\uFFFD]/.test(value) && !['.', '..'].includes(value)) || '请输入有效的单个名称',
            closeOnClickModal: false
          })
          return { name: answer.value }
        } catch {
          return null
        }
      }
    },
    onOperationUpdated: store.upsertOperation
  })
}

async function retryItem(item: DesktopUploadItem) {
  if (!isRetryable(item)) return
  const changed = uploads.retryFailed ? uploads.retryFailed(item.id) : false
  if (changed) await start()
}

async function retryAllFailed() {
  const changed = uploads.retryFailed ? uploads.retryFailed() : false
  if (changed) await start()
}

function clearAllFailed() {
  if (uploads.clearFailed) {
    uploads.clearFailed()
    return
  }
  for (const item of [...failedItems.value]) uploads.remove(item.id)
}
</script>

<template>
  <section v-if="uploads.items.length && uploads.visible" class="upload-panel" aria-label="待上传文件与进度">
    <header class="upload-header">
      <div class="upload-tabs" role="tablist" aria-label="上传列表筛选">
        <button
          type="button"
          role="tab"
          class="upload-tab"
          :class="{ 'is-active': activeTab === 'queue' }"
          :aria-selected="activeTab === 'queue'"
          @click="activeTab = 'queue'"
        >
          上传列表 · {{ queueItems.length }}
        </button>
        <button
          v-if="failedItems.length"
          type="button"
          role="tab"
          class="upload-tab is-danger-tab"
          :class="{ 'is-active': activeTab === 'failed' }"
          :aria-selected="activeTab === 'failed'"
          @click="activeTab = 'failed'"
        >
          上传失败 · {{ failedItems.length }}
        </button>
      </div>
      <button type="button" class="icon-btn" aria-label="收起上传列表" @click="uploads.setVisible(false)">
        <DesktopIcon name="minimize" :size="16" />
      </button>
    </header>

    <ul v-if="displayedItems.length" class="upload-list">
      <li
        v-for="item in displayedItems"
        :key="item.id"
        class="upload-block"
        :class="`is-${item.state}`"
        :style="{ '--upload-progress': `${Math.round(progressRatio(item) * 100)}%` }"
        :title="`${fullPath(item)} · ${label(item)}`"
      >
        <div class="upload-fill" aria-hidden="true" />
        <div class="upload-row">
          <div class="upload-info">
            <span class="upload-path">{{ fullPath(item) }}</span>
            <span v-if="item.state !== 'pending'" class="upload-stage">{{ label(item) }}</span>
          </div>
          <div class="upload-actions">
            <button
              v-if="item.state === 'error' && isRetryable(item)"
              type="button"
              class="icon-btn"
              :disabled="uploads.running || !store.isConnected || store.closePending"
              :title="`重新上传 ${item.name}`"
              :aria-label="`重新上传 ${item.name}`"
              @click="retryItem(item)"
            >
              <DesktopIcon name="refresh" :size="14" />
            </button>
            <button
              v-if="item.state === 'pending' || item.state === 'error'"
              type="button"
              class="icon-btn"
              :title="`移除 ${item.name}`"
              :aria-label="`移除 ${item.name}`"
              @click="uploads.remove(item.id)"
            >
              <DesktopIcon name="close" :size="14" />
            </button>
          </div>
        </div>
      </li>
    </ul>
    <p v-else class="upload-empty">
      {{ activeTab === 'failed' ? '没有上传失败的文件' : '当前无待上传任务' }}
    </p>

    <footer class="upload-footer">
      <template v-if="activeTab === 'failed'">
        <button
          type="button"
          :disabled="!canRetryAnyFailed || uploads.running || !store.isConnected || store.closePending"
          @click="retryAllFailed"
        >
          重新上传
        </button>
        <button type="button" @click="clearAllFailed">清空失败</button>
      </template>
      <template v-else>
        <button
          type="button"
          :disabled="!uploads.pendingCount || uploads.running || !store.isConnected || store.closePending"
          @click="start"
        >
          {{ uploads.running ? '正在上传…' : `开始上传（${uploads.pendingCount}）` }}
        </button>
        <button type="button" @click="store.openAppWindow('tasks')">任务中心</button>
      </template>
    </footer>
  </section>
  <button
    v-else-if="uploads.items.length"
    type="button"
    class="upload-reopen"
    @click="uploads.setVisible(true)"
  >
    上传列表（{{ uploads.items.length }}）
  </button>
</template>

<style scoped>
.upload-panel,
.upload-reopen {
  position: fixed;
  z-index: 10000;
  top: calc(var(--desktop-top, 0px) + 8px);
  right: 8px;
  max-width: calc(100% - 16px);
  border: 1px solid var(--color-border);
  border-radius: 8px;
  color: var(--color-text);
  background: var(--color-surface);
  box-shadow: var(--color-card-shadow);
}

.upload-panel {
  width: 360px;
  max-height: calc(var(--desktop-viewport-height, 100dvh) - var(--desktop-bottom, 56px) - 16px);
  display: flex;
  flex-direction: column;
  font-size: 12px;
}

.upload-header,
.upload-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
}

.upload-header {
  border-bottom: 1px solid var(--color-border);
}

.upload-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.upload-tab {
  min-height: 28px;
  padding: 2px 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.upload-tab.is-active {
  background: var(--color-accent-soft);
  color: var(--color-heading);
  border-color: var(--color-border);
}

.upload-tab.is-danger-tab.is-active {
  background: var(--color-state-danger-bg);
  color: var(--color-state-danger-fg);
}

.upload-list {
  overflow-y: auto;
  list-style: none;
  padding: 8px 10px;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.upload-block {
  position: relative;
  min-height: 36px;
  border-radius: 6px;
  background: var(--color-background-soft);
  overflow: hidden;
  display: flex;
  align-items: center;
}

.upload-block.is-error {
  background: var(--color-state-danger-bg);
  color: var(--color-state-danger-fg);
}

.upload-fill {
  position: absolute;
  inset: 0 auto 0 0;
  width: var(--upload-progress, 0%);
  background: var(--color-background-mute);
  transition: width 140ms ease-out;
  pointer-events: none;
}

.upload-block.is-uploading .upload-fill,
.upload-block.is-preparing .upload-fill {
  background: var(--color-accent-soft);
}

.upload-row {
  position: relative;
  z-index: 1;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  min-width: 0;
}

.upload-info {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 6px;
}

.upload-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}

.upload-stage {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--color-text-secondary);
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.upload-block.is-error .upload-stage {
  color: var(--color-state-danger-fg);
}

.upload-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.icon-btn {
  min-height: 26px;
  width: 26px;
  padding: 0;
  display: inline-grid;
  place-items: center;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  cursor: pointer;
}

.icon-btn:hover:not(:disabled) {
  background: var(--color-background-mute);
}

.upload-empty,
.upload-alert {
  padding: 4px 10px;
  margin: 4px 0;
  overflow-wrap: anywhere;
  color: var(--color-text-secondary);
}

.upload-alert {
  color: var(--color-state-danger-fg);
}

.upload-footer {
  border-top: 1px solid var(--color-border);
}

button {
  min-height: 30px;
  padding: 4px 10px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  color: inherit;
  background: var(--color-background-soft);
  cursor: pointer;
}

button:hover:not(:disabled) {
  border-color: var(--color-border-hover);
}

button:focus-visible {
  outline: 2px solid var(--color-border-hover);
  outline-offset: 2px;
}

button:disabled {
  cursor: not-allowed;
  border-style: dashed;
  opacity: 0.65;
}

@media (pointer: coarse) {
  button,
  .icon-btn {
    min-height: 44px;
  }
  .icon-btn {
    width: 44px;
  }
}
</style>
