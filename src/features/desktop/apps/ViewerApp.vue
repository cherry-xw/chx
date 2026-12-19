<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { captureDesktopRequestContext, isDesktopRequestContextCurrent, previewRemoteBinaryFile, statRemotePath, type FileEntryDto } from '@/api/desktop'
import { useDesktopStore } from '@/stores/desktop'
import { sharedDesktopRuntime } from '@/features/desktop/runtime/DesktopRuntime'
import { desktopMessageBox as ElMessageBox } from '../shell/desktopDialogs'
import DesktopIcon from '../shell/DesktopIcon.vue'
const props = defineProps<{ path: string; entry?: FileEntryDto; connectionId?: string }>()
const store = useDesktopStore()
const connectionId = props.connectionId || store.activeConnection?.connectionId
const desktopId = store.desktopId
const context = captureDesktopRequestContext()
const configurationIdentity = store.configurationIdentity
const ownsConnection = computed(() => store.configurationIdentity === configurationIdentity && store.desktopId === desktopId && store.activeConnection?.connectionId === connectionId && isDesktopRequestContextCurrent(context))
const canRead = computed(() => ownsConnection.value && store.isConnected && !store.closePending)
const image = ref('')
const error = ref('')
const loading = ref(true)
const downloading = ref(false)
function notifyError(message: string) {
  error.value = message
  void ElMessageBox.alert(message, '图片查看器提示', { closeOnClickModal: false }).catch(() => {})
}
const zoom = ref(1)
const rotation = ref(0)
const actualSize = ref(false)
let disposed = false
function releaseImage() { if (image.value) URL.revokeObjectURL(image.value); image.value = '' }
async function download() {
  if (downloading.value || !desktopId || !canRead.value || !connectionId || !isDesktopRequestContextCurrent(context)) return
  downloading.value = true
  try {
    const operation = await sharedDesktopRuntime.triggerBrowserDownload(desktopId, connectionId, props.path)
    if (!disposed && canRead.value && isDesktopRequestContextCurrent(context)) store.upsertOperation(operation)
  } catch (err) { if (!disposed && ownsConnection.value) notifyError(err instanceof Error ? err.message : '下载失败') }
  finally { if (!disposed) downloading.value = false }
}
onMounted(async () => {
  if (!desktopId || !connectionId || !canRead.value) { loading.value = false; notifyError('连接不可用'); return }
  try {
    const current = await statRemotePath(desktopId, connectionId, props.path, context)
    if (disposed || !canRead.value || !isDesktopRequestContextCurrent(context)) return
    if ((current.targetKind || current.kind) !== 'file') throw new Error('不支持此图片格式')
    const { blob } = await previewRemoteBinaryFile(desktopId, connectionId, { path: props.path, kind: 'image' }, context)
    if (!disposed && canRead.value && isDesktopRequestContextCurrent(context)) image.value = URL.createObjectURL(blob)
  } catch (err) { if (!disposed && ownsConnection.value) notifyError(err instanceof Error ? err.message : '无法读取图片') }
  finally { if (!disposed) loading.value = false }
})
watch(ownsConnection, owns => { if (!owns) { releaseImage(); notifyError('连接已变化，请从当前文件重新打开图片'); loading.value = false } })
onBeforeUnmount(() => { disposed = true; releaseImage() })
</script>
<template>
  <div class="viewer">
    <header class="image-toolbar">
      <div class="toolbar-group">
        <button type="button" class="tool-btn" :disabled="!image" @click="actualSize = !actualSize; zoom = 1">
          <DesktopIcon :name="actualSize ? 'minimize' : 'maximize'" :size="14" />
          <span>{{ actualSize ? '适配窗口' : '原始尺寸' }}</span>
        </button>
        <div class="zoom-capsule">
          <button type="button" class="icon-btn" aria-label="缩小图片" title="缩小" :disabled="!image" @click="zoom = Math.max(.1, +(zoom - .25).toFixed(2))">−</button>
          <span class="zoom-label">{{ Math.round(zoom * 100) }}%</span>
          <button type="button" class="icon-btn" aria-label="放大图片" title="放大" :disabled="!image" @click="zoom = Math.min(4, +(zoom + .25).toFixed(2))">+</button>
        </div>
        <button type="button" class="tool-btn" :disabled="!image" @click="rotation = (rotation + 90) % 360">
          <DesktopIcon name="refresh" :size="14" />
          <span>旋转</span>
        </button>
      </div>
      <div class="toolbar-group">
        <button type="button" class="tool-btn" :disabled="!canRead || downloading" @click="download">
          <DesktopIcon name="download" :size="14" />
          <span>下载</span>
        </button>
        <button type="button" class="tool-btn" :disabled="!canRead" @click="canRead && store.openAppWindow('properties', { path })">
          <DesktopIcon name="viewer" :size="14" />
          <span>属性</span>
        </button>
      </div>
    </header>
    <p v-if="loading" role="status">正在读取图片…</p><p v-else-if="!image" role="status">{{ error || '无法读取图片' }}</p>
    <div v-if="image" class="image-area" :class="{ 'is-scrollable': actualSize || zoom > 1 }">
      <img
        :src="image"
        :alt="path"
        :style="{
          maxWidth: actualSize ? 'none' : '100%',
          maxHeight: actualSize ? 'none' : '100%',
          transform: `scale(${zoom}) rotate(${rotation}deg)`
        }"
        @error="notifyError('图片解码失败，可查看属性或下载原文件'); releaseImage()"
      />
    </div>
  </div>
</template>
<style scoped>
.viewer { display: flex; flex-direction: column; height: 100%; min-height: 0; color: var(--color-text); background: var(--color-surface); }
.image-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 12px; background: var(--color-panel-header, var(--color-background-soft)); border-bottom: 1px solid var(--color-border); }
.toolbar-group { display: flex; align-items: center; gap: 6px; }
.zoom-capsule { display: inline-flex; align-items: center; border: 1px solid var(--color-border); border-radius: 6px; background: var(--color-background); overflow: hidden; }
.zoom-label { min-width: 44px; padding: 0 6px; text-align: center; font-size: 12px; font-variant-numeric: tabular-nums; color: var(--color-text-secondary); user-select: none; }
button { min-height: 30px; padding: 4px 10px; border: 1px solid var(--color-border); border-radius: 6px; background: var(--color-background); color: var(--color-text); font-size: 12px; font-weight: 500; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 5px; transition: background-color 0.15s ease, border-color 0.15s ease; }
.zoom-capsule .icon-btn { min-height: 28px; width: 28px; padding: 0; border: 0; border-radius: 0; background: transparent; font-size: 14px; }
button:hover:not(:disabled) { background: var(--color-accent-soft); border-color: var(--color-border-hover); }
button:focus-visible { outline: 2px solid var(--color-border-hover); outline-offset: -2px; }
button:disabled { color: var(--color-text-muted); opacity: 0.55; cursor: not-allowed; }
.image-area { flex: 1; min-height: 0; overflow: hidden; padding: 12px; display: flex; align-items: center; justify-content: center; box-sizing: border-box; }
.image-area.is-scrollable { overflow: auto; }
.viewer img { display: block; max-width: 100%; max-height: 100%; object-fit: contain; transform-origin: center center; }
p { margin: 8px 12px; font-size: 13px; }
@media (pointer: coarse) { button, .zoom-capsule .icon-btn { min-height: 44px; } .zoom-capsule .icon-btn { width: 44px; } }
@media (max-width:768px), (max-height:480px) {
  .image-toolbar { flex:none; flex-wrap:nowrap; overflow-x:auto; padding:4px; }
  .toolbar-group { flex:none; }
}
</style>
