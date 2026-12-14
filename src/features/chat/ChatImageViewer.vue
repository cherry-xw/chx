<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowLeft, ArrowRight, Close } from '@element-plus/icons-vue'
import ChatPrivateImage from './ChatPrivateImage.vue'
import type { ChatImagePreview } from './conversation'

const props = defineProps<{ disabled: boolean }>()
const dialog = ref<HTMLDialogElement>()
const images = ref<readonly ChatImagePreview[]>([])
const index = ref(0)
const initial = ref<{ index: number; source: string }>()
const image = computed(() => images.value[index.value])
const source = computed(() => image.value?.url || (initial.value?.index === index.value ? initial.value.source : undefined))

function open(items: readonly ChatImagePreview[], position: number, source?: string) {
  if (props.disabled || !items[position] || !dialog.value) return
  images.value = items
  index.value = position
  initial.value = source ? { index: position, source } : undefined
  dialog.value.showModal()
}

function close() { dialog.value?.close() }
function clear() {
  images.value = []
  initial.value = undefined
}
function move(offset: number) {
  index.value = Math.min(images.value.length - 1, Math.max(0, index.value + offset))
}
function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  event.preventDefault()
  move(event.key === 'ArrowLeft' ? -1 : 1)
}
watch(() => props.disabled, (disabled) => { if (disabled) close() })
defineExpose({ open, close })
</script>

<template>
  <dialog ref="dialog" class="image-viewer" aria-label="图片预览" @click.self="close" @close="clear" @keydown="onKeydown">
    <button class="viewer-close" type="button" autofocus aria-label="关闭图片预览" @click="close">
      <Close aria-hidden="true" />
    </button>
    <div v-if="image" class="viewer-body">
      <div class="viewer-image">
        <img v-if="source" :src="source" :alt="image.name" />
        <ChatPrivateImage v-else-if="image.conversationId && image.image" :key="index" :conversation-id="image.conversationId" :image="image.image" eager />
      </div>
      <button v-if="images.length > 1" class="viewer-prev" type="button" :aria-disabled="index === 0" aria-label="上一张" @click="move(-1)">
        <ArrowLeft aria-hidden="true" />
      </button>
      <button v-if="images.length > 1" class="viewer-next" type="button" :aria-disabled="index === images.length - 1" aria-label="下一张" @click="move(1)">
        <ArrowRight aria-hidden="true" />
      </button>
      <footer aria-live="polite">
        <span>{{ image.name }}</span>
        <span>{{ index + 1 }}/{{ images.length }}</span>
      </footer>
    </div>
  </dialog>
</template>

<style scoped>
.image-viewer {
  position: fixed;
  width: min(96vw, 78rem);
  height: min(92dvh, 60rem);
  max-width: none;
  max-height: none;
  padding: 0;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  color: var(--color-text);
  background: var(--color-surface);
}
.image-viewer::backdrop { background: rgb(0 0 0 / 78%); }
.viewer-body { height: 100%; display: grid; grid-template-rows: minmax(0, 1fr) auto; }
.viewer-image { position: relative; min-width: 0; min-height: 0; margin: 48px 8px 8px; }
.viewer-image > img, .viewer-image :deep(.private-image) { position: absolute; inset: 0; }
.viewer-image > img, .viewer-image :deep(.private-image img) {
  display: block;
  width: 100%;
  height: 100%;
  max-height: 100%;
  object-fit: contain;
}
.viewer-image :deep(.private-image) { display: grid; grid-template-rows: minmax(0, 1fr); place-items: center; min-height: 0; }
button {
  position: absolute;
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-surface);
  color: var(--color-text);
  cursor: pointer;
}
button svg { width: 20px; height: 20px; }
button[aria-disabled='true'] { opacity: 0.55; cursor: default; }
button:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }
.viewer-close { inset: 4px 4px auto auto; }
.viewer-prev, .viewer-next { top: calc(50% - 22px); }
.viewer-prev { left: 4px; }
.viewer-next { right: 4px; }
footer {
  display: flex;
  justify-content: center;
  gap: 12px;
  padding: 8px 12px;
  border-top: 1px solid var(--color-border);
}
footer span:first-child { overflow-wrap: anywhere; min-width: 0; }
footer span:last-child { white-space: nowrap; font-variant-numeric: tabular-nums; }
</style>
