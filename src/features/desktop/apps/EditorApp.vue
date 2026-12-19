<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { useDesktopStore } from '@/stores/desktop'
import { desktopMessageBox as ElMessageBox } from '../shell/desktopDialogs'
import EditorDocument from './EditorDocument.vue'

const props = defineProps<{ windowId: string }>()
const store = useDesktopStore()
const win = computed(() => store.windows.find((item) => item.windowId === props.windowId))
const tabs = ref<HTMLElement | null>(null)
const error = ref('')
async function close(id: string) {
  try { await store.requestCloseDocument(props.windowId, id) }
  catch (err) {
    error.value = err instanceof Error ? err.message : '关闭文档失败'
    void ElMessageBox.alert(error.value, '编辑器提示', { closeOnClickModal: false }).catch(() => {})
  }
}
async function navigate(event: KeyboardEvent, index: number) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) || event.isComposing) return
  const docs = win.value?.documents || []
  if (!docs.length) return
  event.preventDefault()
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? docs.length - 1 : (index + (event.key === 'ArrowLeft' ? -1 : 1) + docs.length) % docs.length
  store.activateEditorDocument(props.windowId, docs[next].id)
  await nextTick()
  tabs.value?.querySelector<HTMLButtonElement>(`[data-index="${next}"]`)?.focus()
}
</script>
<template>
  <div class="editor-workspace">
    <div ref="tabs" class="document-tabs" role="tablist" aria-label="打开的文档">
      <div
        v-for="(doc, index) in win?.documents"
        :key="doc.id"
        class="document-tab"
        :class="{ 'is-active': doc.id === win?.activeDocumentId, 'is-dirty': doc.dirty }"
      >
        <button
          :id="`tab-${doc.id}`"
          type="button"
          class="tab-label-btn"
          role="tab"
          :aria-selected="doc.id === win?.activeDocumentId"
          :aria-controls="`panel-${doc.id}`"
          :tabindex="doc.id === win?.activeDocumentId ? 0 : -1"
          :data-index="index"
          :title="doc.path || doc.label || '未命名文档'"
          @click="store.activateEditorDocument(windowId, doc.id)"
          @keydown="navigate($event, index)"
        >
          <span class="tab-label-text">{{ doc.path.split('/').pop() || doc.label || '未命名文档' }}</span>
        </button>
        <button
          type="button"
          class="tab-close-btn"
          :class="{ 'is-dirty': doc.dirty }"
          :disabled="store.closePending"
          :title="doc.dirty ? '未保存更改，点击关闭' : `关闭 ${doc.path.split('/').pop() || doc.label || '未命名文档'}`"
          :aria-label="`关闭文档 ${doc.path || doc.label || '未命名文档'}`"
          @click="close(doc.id)"
        >
          <span v-if="doc.dirty" class="tab-dirty-dot" aria-hidden="true" />
          <span class="tab-close-icon" aria-hidden="true">×</span>
        </button>
      </div>
      <button type="button" class="tab-add-btn" :disabled="store.closePending" aria-label="新建文档" title="新建空白文档" @click="store.createUntitledEditorDocument(windowId)">+</button>
    </div>
    <div v-for="doc in win?.documents" :id="`panel-${doc.id}`" :key="doc.id" v-show="doc.id === win?.activeDocumentId" class="document-panel" role="tabpanel" :aria-labelledby="`tab-${doc.id}`">
      <EditorDocument :window-id="windowId" :document-id="doc.id" :path="doc.path" :initial-connection-id="doc.connectionId" :target="doc.target" />
    </div>
  </div>
</template>
<style scoped>
.editor-workspace {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--color-surface);
}
.document-tabs {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  overflow-x: auto;
  gap: 2px;
  padding: 4px 8px;
  background: var(--color-background-soft);
  scrollbar-width: thin;
}
.document-tab {
  display: inline-flex;
  align-items: center;
  max-width: 180px;
  min-width: 0;
  flex-shrink: 0;
  white-space: nowrap;
  border: 0;
  border-radius: 6px;
  background: transparent;
  overflow: hidden;
  transition: background-color 0.14s ease, color 0.14s ease;
}
.document-tab:hover {
  background: color-mix(in srgb, var(--color-accent-soft) 55%, transparent);
}
.document-tab.is-active {
  background: var(--color-accent-soft);
}
.tab-label-btn {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  max-width: 148px;
  padding: 5px 6px 5px 10px;
  border: 0;
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 12px;
  cursor: pointer;
}
.tab-label-text {
  display: block;
  max-width: 132px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.document-tab.is-active .tab-label-btn,
[aria-selected="true"] {
  font-weight: 600;
  color: var(--color-text);
}
.tab-close-btn {
  position: relative;
  width: 22px;
  height: 22px;
  margin-right: 4px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--color-text-muted);
  font-size: 14px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}
.tab-close-btn:hover:not(:disabled),
.tab-close-btn:focus-visible:not(:disabled) {
  background: color-mix(in srgb, var(--color-text) 12%, transparent);
  color: var(--color-text);
}
.tab-dirty-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--color-text-muted);
  opacity: 0.78;
}
.tab-close-btn.is-dirty .tab-close-icon {
  display: none;
}
.tab-close-btn.is-dirty:hover .tab-dirty-dot,
.tab-close-btn.is-dirty:focus-visible .tab-dirty-dot {
  display: none;
}
.tab-close-btn.is-dirty:hover .tab-close-icon,
.tab-close-btn.is-dirty:focus-visible .tab-close-icon {
  display: inline;
}
.tab-add-btn {
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 16px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 0.14s ease, color 0.14s ease;
}
.tab-add-btn:hover:not(:disabled) {
  background: var(--color-accent-soft);
  color: var(--color-text);
}
.workspace-error {
  margin: 0;
  padding: 6px 12px;
  font-size: 12px;
  font-weight: 600;
  background: var(--color-background-soft);
  border-bottom: 1px solid var(--color-border);
}
.document-panel {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
@media (pointer:coarse) {
  .tab-label-btn, .tab-add-btn, .tab-close-btn { min-height:44px; min-width:44px; }
}
</style>
