<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { captureDesktopRequestContext, isDesktopRequestContextCurrent, statRemotePath, type FileEntryDto } from '@/api/desktop'
import { useDesktopStore } from '@/stores/desktop'
import { desktopMessageBox as ElMessageBox } from '../shell/desktopDialogs'
import DesktopIcon from '../shell/DesktopIcon.vue'
import { fileIcon, fileKindLabel, formatFileMode, formatFileSize, permissionDescription } from './filePresentation'

const props = defineProps<{ path: string; entry?: FileEntryDto; connectionId?: string }>()
const store = useDesktopStore()
const details = ref<FileEntryDto | null>(null)
const error = ref('')
const loading = ref(true)
function notifyError(message: string) {
  error.value = message
  void ElMessageBox.alert(message, '文件属性提示', { closeOnClickModal: false }).catch(() => {})
}
const connectionId = props.connectionId || store.activeConnection?.connectionId
const desktopId = store.desktopId
const context = captureDesktopRequestContext()
const configurationIdentity = store.configurationIdentity
const ownsConnection = computed(() => store.configurationIdentity === configurationIdentity && store.desktopId === desktopId && store.activeConnection?.connectionId === connectionId && isDesktopRequestContextCurrent(context))
let disposed = false
const rows = computed(() => details.value ? [
  { label: '类型', value: fileKindLabel(details.value.kind) + (details.value.brokenLink ? '（损坏链接）' : '') },
  { label: '大小', value: details.value.kind === 'directory' ? '文件夹' : `${formatFileSize(details.value.size, details.value.kind)}${details.value.size !== null ? `（${details.value.size} 字节）` : ''}` },
  { label: '修改时间', value: details.value.mtime === null ? '未知' : new Date(details.value.mtime).toLocaleString() }
] : [])
onMounted(async () => {
  if (!desktopId || !connectionId || !store.isConnected || !ownsConnection.value) { notifyError('连接不可用，无法读取属性'); loading.value = false; return }
  try {
    const current = await statRemotePath(desktopId, connectionId, props.path, context)
    if (!disposed && ownsConnection.value && store.isConnected && isDesktopRequestContextCurrent(context)) details.value = current
  } catch (err) { if (!disposed && ownsConnection.value) notifyError(err instanceof Error ? err.message : '无法读取属性') }
  finally { if (!disposed) loading.value = false }
})
watch(ownsConnection, owns => { if (!owns) { details.value = null; notifyError('连接已变化，请从当前文件重新打开属性'); loading.value = false } })
onBeforeUnmount(() => { disposed = true })
</script>

<template>
  <div class="properties-app">
    <p v-if="loading" role="status">正在读取属性…</p>
    <p v-else-if="!details" role="status">{{ error || '无法读取属性' }}</p>
    <template v-if="details">
      <header class="property-heading"><DesktopIcon :name="fileIcon(details)" :size="32" /><strong>{{ details.name }}</strong></header>
      <section aria-label="基本信息"><h3>基本信息</h3><dl><template v-for="row in rows" :key="row.label"><dt>{{ row.label }}</dt><dd>{{ row.value }}</dd></template></dl></section>
      <section aria-label="位置"><h3>位置</h3><dl><dt>路径</dt><dd class="property-path">{{ details.path }}</dd><template v-if="details.linkTarget"><dt>链接目标</dt><dd class="property-path">{{ details.linkTarget }}</dd></template></dl></section>
      <section aria-label="权限"><h3>权限</h3><dl><dt>权限位</dt><dd><code>{{ formatFileMode(details.mode, details.kind) }}</code></dd><dt>所有者 UID</dt><dd>{{ details.uid ?? '未知' }}</dd><dt>所属组 GID</dt><dd>{{ details.gid ?? '未知' }}</dd></dl><p class="permission-note">{{ permissionDescription(details.mode) }}</p></section>
    </template>
  </div>
</template>

<style scoped>
.properties-app {
  height: 100%;
  box-sizing: border-box;
  overflow: auto;
  padding: 16px;
  color: var(--color-text);
  background: var(--color-surface);
  font-size: 13px;
}

.property-heading {
  display: flex;
  align-items: center;
  gap: 12px;
  padding-bottom: 14px;
  margin-bottom: 4px;
  border-bottom: 1px solid var(--color-border);
}

.property-heading :deep(svg) {
  flex: none;
  color: var(--color-accent);
}

.property-heading strong {
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 16px;
  font-weight: 600;
  color: var(--color-heading);
}

section {
  padding: 12px 0;
  border-top: 1px solid var(--color-border);
}

section:first-of-type {
  border-top: 0;
}

h3 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 10px;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--color-heading);
}

h3::before {
  content: '';
  width: 3px;
  height: 14px;
  border-radius: 2px;
  background: var(--color-accent);
  flex-shrink: 0;
}

dl {
  display: grid;
  grid-template-columns: 88px minmax(0, 1fr);
  gap: 8px 12px;
  margin: 0;
  padding: 10px 12px;
  border-radius: 6px;
  background: var(--color-background-soft);
}

dt {
  font-size: 12px;
  font-weight: 500;
  color: var(--color-text-muted);
  line-height: 1.5;
}

dd {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 13px;
  color: var(--color-text);
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
}

.property-path {
  user-select: text;
}

.permission-note {
  margin: 10px 0 0;
  padding-left: 12px;
  color: var(--color-text-muted);
  font-size: 12px;
  line-height: 1.6;
}
</style>
