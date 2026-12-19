<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { Close } from '@element-plus/icons-vue'
import { ElOption, ElSelect } from 'element-plus'
import 'element-plus/es/components/option/style/css'
import 'element-plus/es/components/select/style/css'
import type { ChatComposerOptions } from './conversation'
import ChatImageViewer from './ChatImageViewer.vue'
import ChatPrivateImage from './ChatPrivateImage.vue'

const input = ref<HTMLTextAreaElement>()
const picker = ref<HTMLInputElement>()
defineExpose({ focus: () => input.value?.focus() })

const props = defineProps<ChatComposerOptions>()
const draft = defineModel<string>({ required: true })
const emit = defineEmits<{
  send: []
  stop: []
  selectModel: [id: string]
  selectThinking: [id: string]
  setSearch: [enabled: boolean]
  addImages: [files: File[]]
  removeImage: [key: string]
  retryImage: [key: string]
}>()

const feedbackId = useId()
const selectedModel = computed(() => props.models.find((item) => item.id === props.modelId))
const optionsDisabled = computed(() => props.locked || props.capabilitiesState !== 'ready')
const viewer = ref<InstanceType<typeof ChatImageViewer>>()
const draggingFiles = ref(false)
const validThinking = computed(() =>
  selectedModel.value?.thinking.some((item) => item.id === props.thinkingId)
)
const message = computed(() => {
  if (props.locked || props.sendBlocked || props.capabilitiesState !== 'ready') return ''
  if (!props.models.length) return '暂无可用模型'
  const model = selectedModel.value
  if (!model) return '请选择可用模型'
  if (model.thinking.length && !validThinking.value) return '请选择当前模型支持的思考档位'
  if (props.search && !props.searchAvailable) return '当前选项不支持联网搜索'
  if (props.imageIssue) return props.imageIssue
  if (!draft.value.trim() && (props.draftImages?.length ?? 0) > 1) return '发送多张图片时，请附上文字。'
  if (draft.value.length > props.maxLength) return `消息超过 ${props.maxLength} 字符，请缩短后发送`
  return ''
})
const canSend = computed(() => !props.locked && !props.sendBlocked && props.capabilitiesState === 'ready' && !message.value &&
  (Boolean(draft.value.trim()) || (props.draftImages?.length === 1 && props.draftImages[0].state === 'ready')))
const uploadOnlyMessage = computed(() => message.value === props.imageIssue && selectedModel.value?.image &&
  props.draftImages?.some(image => image.state === 'uploading'))
watch(() => props.draftImages, () => viewer.value?.close())
watch(optionsDisabled, (disabled) => { if (disabled) draggingFiles.value = false })

function send() {
  if (canSend.value) emit('send')
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return
  if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return
  event.preventDefault()
  if (!event.repeat) send()
}

function pickImages() {
  if (!picker.value?.files) return
  emit('addImages', Array.from(picker.value.files))
  picker.value.value = ''
}

function pasteImages(event: ClipboardEvent) {
  if (!props.imageLimits || props.locked) return
  const images = Array.from(event.clipboardData?.files ?? []).filter(file => file.type.startsWith('image/'))
  if (!images.length) return
  if (!event.clipboardData?.getData('text/plain')) event.preventDefault()
  emit('addImages', images)
}

function dragFiles(event: DragEvent) {
  if (!event.dataTransfer?.types.includes('Files')) return
  event.preventDefault()
  draggingFiles.value = Boolean(props.imageLimits && !optionsDisabled.value)
  event.dataTransfer.dropEffect = draggingFiles.value ? 'copy' : 'none'
}

function leaveFiles(event: DragEvent) {
  const form = event.currentTarget as HTMLElement
  if (!(event.relatedTarget instanceof Node) || !form.contains(event.relatedTarget)) draggingFiles.value = false
}

function dropFiles(event: DragEvent) {
  draggingFiles.value = false
  if (!event.dataTransfer?.types.includes('Files')) return
  event.preventDefault()
  if (props.imageLimits && !optionsDisabled.value) emit('addImages', Array.from(event.dataTransfer.files))
}

function removeImage(key: string) {
  emit('removeImage', key)
  if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) input.value?.focus()
}
</script>

<template>
  <form class="composer" :class="{ 'dragging-files': draggingFiles }" aria-label="发送消息"
    @submit.prevent="send" @dragenter="dragFiles" @dragover="dragFiles" @dragleave="leaveFiles" @drop="dropFiles">
    <ul v-if="draftImages?.length" class="draft-images" aria-label="待发送图片">
      <li v-for="(image, index) in draftImages" :key="image.key">
        <div class="draft-thumbnail">
          <button v-if="image.url" class="draft-preview" type="button" :disabled="locked" :aria-label="`放大图片：${image.name}`"
            @click="viewer?.open(draftImages ?? [], index)">
            <img :src="image.url" alt="" draggable="false" />
          </button>
          <ChatPrivateImage v-else-if="image.conversationId && image.image" :conversation-id="image.conversationId" :image="image.image"
            interactive :disabled="locked" @open="viewer?.open(draftImages ?? [], index, $event)" />
          <div v-if="image.state === 'uploading'" class="upload-progress" role="progressbar" :aria-label="`上传图片：${image.name}`"
            :aria-valuenow="image.progress ?? 0" :aria-valuetext="image.progress === 100 ? '等待服务端确认' : undefined">
            <svg viewBox="0 0 36 36" aria-hidden="true">
              <circle cx="18" cy="18" r="14" class="progress-track" />
              <circle cx="18" cy="18" r="14" pathLength="100" :stroke-dasharray="`${image.progress ?? 0} 100`" transform="rotate(-90 18 18)" />
            </svg>
          </div>
          <button class="remove-image" type="button" :disabled="locked" :aria-label="`移除：${image.name}`" @click="removeImage(image.key)">
            <Close aria-hidden="true" />
          </button>
        </div>
        <span v-if="image.error" role="alert">{{ image.error }}</span>
        <button v-if="image.state === 'failed'" type="button" :disabled="locked" :aria-label="`重试上传：${image.name}`" @click="emit('retryImage', image.key)">重试</button>
      </li>
    </ul>
    <textarea
      ref="input"
      v-model="draft"
      :disabled="locked"
      aria-label="消息"
      :aria-describedby="feedbackId"
      placeholder="输入消息"
      rows="2"
      @keydown="handleKeydown"
      @paste="pasteImages"
    />
    <div class="composer-toolbar">
      <div class="composer-options" role="group" aria-label="生成选项">
        <template v-if="imageLimits">
          <input ref="picker" type="file" hidden multiple :accept="imageLimits.types.join(',')" @change="pickImages" />
          <button type="button" :disabled="optionsDisabled" @click="picker?.click()">添加图片</button>
        </template>
        <ElSelect
          v-if="models.length"
          class="model-select"
          popper-class="chat-options-menu"
          size="default"
          aria-label="模型"
          placeholder="选择模型"
          :model-value="modelId"
          :disabled="optionsDisabled"
          @change="emit('selectModel', $event)"
        >
          <ElOption
            v-for="model in models"
            :key="model.id"
            :value="model.id"
            :label="model.label"
          />
        </ElSelect>
        <ElSelect
          v-if="selectedModel?.thinking.length"
          class="thinking-select"
          popper-class="chat-options-menu"
          size="default"
          aria-label="思考档位"
          placeholder="思考档位"
          :model-value="thinkingId"
          :disabled="optionsDisabled"
          @change="emit('selectThinking', $event)"
        >
          <ElOption
            v-for="option in selectedModel.thinking"
            :key="option.id"
            :value="option.id"
            :label="option.label"
          />
        </ElSelect>
        <button
          v-if="searchAvailable || search"
          type="button"
          class="search-toggle"
          :disabled="optionsDisabled"
          :aria-pressed="search"
          @click="emit('setSearch', !search)"
        >
          允许联网搜索
        </button>
      </div>
      <button
        class="composer-action"
        v-if="locked"
        type="button"
        :disabled="stopping"
        :aria-label="stopping ? '正在停止' : '停止'"
        :title="stopping ? '正在停止' : '停止'"
        @click="!stopping && emit('stop')"
      >
        <svg class="stop-icon" viewBox="0 0 16 16" aria-hidden="true">
          <rect x="2" y="2" width="12" height="12" rx="1" fill="currentColor" />
        </svg>
      </button>
      <button
        class="composer-action"
        v-else
        type="submit"
        :disabled="!canSend"
      >
        发送
      </button>
    </div>
    <div class="composer-feedback">
      <span :id="feedbackId" :class="{ 'visually-hidden': uploadOnlyMessage }" role="status">{{ message }}</span>
    </div>
    <ChatImageViewer ref="viewer" :disabled="locked" />
  </form>
</template>

<style scoped>
.composer {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  min-width: 0;
  padding: 10px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-surface);
}
.composer.dragging-files {
  border-color: var(--color-accent);
  outline: 2px dashed var(--color-accent);
  outline-offset: -3px;
}
.draft-images {
  display: flex;
  gap: 8px;
  overflow: auto;
  padding: 2px;
  margin: 0;
  list-style: none;
}
.draft-images li {
  display: grid;
  gap: 4px;
  flex: 0 0 104px;
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 0.8125rem;
}
.draft-thumbnail { position: relative; min-height: 64px; }
.draft-thumbnail .draft-preview {
  display: block;
  width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
}
.draft-thumbnail .draft-preview:enabled { cursor: zoom-in; }
.draft-images img {
  display: block;
  width: 100%;
  height: 64px;
  object-fit: contain;
}
.draft-images :deep(.private-image img) {
  max-height: 64px;
}
.upload-progress {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  border-radius: 4px;
  background: rgb(0 0 0 / 45%);
  pointer-events: none;
}
.upload-progress svg { width: 34px; height: 34px; fill: none; stroke: #fff; stroke-width: 3; }
.progress-track { opacity: 0.35; }
.draft-thumbnail .remove-image {
  position: absolute;
  inset: 2px 2px auto auto;
  display: grid;
  place-items: center;
  width: 28px;
  min-height: 28px;
  padding: 0;
  background: var(--color-surface);
  color: var(--color-text);
}
.remove-image svg { width: 16px; height: 16px; }
@media (hover: hover) and (pointer: fine) {
  .remove-image { opacity: 0; }
  .draft-thumbnail:is(:hover, :focus-within) .remove-image { opacity: 1; }
}
.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.composer-feedback {
  font-size: 0.875rem;
  color: var(--color-text-secondary);
}
textarea {
  field-sizing: content;
  width: 100%;
  min-height: 3.5rem;
  max-height: 10rem;
  resize: vertical;
  padding: 6px;
  color: var(--color-text);
  background: var(--color-item-surface);
  border: 1px solid var(--color-border);
  border-radius: 4px;
}
.composer-toolbar,
.composer-options {
  display: flex;
  align-items: center;
  gap: 8px;
}
.composer-toolbar {
  flex-wrap: wrap;
  justify-content: space-between;
}
.composer-options {
  min-inline-size: 0;
  max-inline-size: 100%;
  font-size: 14px;
}
.composer-options :deep(.el-select__wrapper) {
  font-size: inherit;
  padding-inline: 8px;
}
.composer-feedback {
  display: flex;
  align-items: center;
  gap: 6px;
}
.model-select {
  width: 13.5rem;
  min-inline-size: 0;
}
.thinking-select {
  width: 5.25rem;
  min-inline-size: 2.5rem;
}
button {
  max-width: 100%;
  min-height: 32px;
  padding: 4px 8px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
}
.search-toggle {
  flex: none;
  border-radius: 999px;
  padding-inline: 9px;
  font-size: inherit;
  line-height: 22px;
  white-space: nowrap;
}
.search-toggle[aria-pressed='true'] {
  background: var(--color-highlight);
  color: var(--color-on-highlight);
  border-color: var(--color-highlight);
}
button:enabled {
  cursor: pointer;
}
.composer-action {
  margin-inline-start: auto;
  min-inline-size: 4.5rem;
}
.stop-icon {
  display: block;
  inline-size: 1rem;
  block-size: 1rem;
  margin-inline: auto;
}
.composer-action:enabled {
  background: var(--color-highlight);
  color: var(--color-on-highlight);
  border-color: var(--color-highlight);
}
:is(button, textarea):focus-visible {
  outline: 2px solid var(--color-accent);
}
.composer-feedback:has(> span:empty) {
  display: none;
}
.composer-feedback:has(> .visually-hidden) { display: contents; }
@container transcript (max-width: 880px) or (max-height: 420px) {
  .composer {
    grid-template-columns: minmax(0, 1fr) auto;
    padding: 5px;
    gap: 5px;
  }
  .composer-toolbar { display: contents; }
  textarea, .composer-action {
    grid-row: 1;
    min-height: var(--touch-target);
  }
  textarea {
    grid-column: 1;
    resize: none;
    font-size: 16px;
    max-height: clamp(var(--touch-target), 20cqh, 8rem);
  }
  .composer-action {
    grid-column: 2;
    min-inline-size: 3.25rem;
    align-self: end;
  }
  .composer-options, .composer-feedback, .draft-images { grid-column: 1 / -1; }
  .composer-options {
    overflow-x: auto;
    overscroll-behavior-inline: contain;
    gap: 6px;
    padding: 2px;
  }
  .composer-options > * { flex: none; white-space: nowrap; }
  .model-select { width: min(12rem, 60cqw); }
  .thinking-select { width: 7rem; }
  .draft-images { max-height: 9rem; }
  .composer-feedback { overflow-wrap: anywhere; }
}
@media (pointer: coarse), (max-width: 1024px) {
  .composer-options, textarea { font-size: 16px; }
  .draft-images li { font-size: 14px; }
  .composer button, .composer-options :deep(.el-select__wrapper) {
    min-height: var(--touch-target);
  }
  .draft-thumbnail .remove-image { width: var(--touch-target); opacity: 1; inset: 0 0 auto auto; }
  .draft-thumbnail { padding-inline-end: var(--touch-target); }
  .draft-images li { flex-basis: 128px; }
  .upload-progress { inset-inline-end: var(--touch-target); }
  :global(.chat-options-menu .el-select-dropdown__item) {
    height: var(--touch-target);
    line-height: var(--touch-target);
    max-width: calc(100vw - 24px);
  }
}
</style>
