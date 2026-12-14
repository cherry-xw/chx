<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, watch } from 'vue'
import { renderChatMarkdown } from './markdown'
import ChatMessageCopy from './ChatMessageCopy.vue'

const props = defineProps<{ answer: string; locked: boolean; streaming: boolean }>()
const emit = defineEmits<{ rendered: [] }>()
const streamedAnswer = ref(props.answer)
let frame: number | undefined
const renderedAnswer = computed(() => (props.streaming ? streamedAnswer.value : props.answer))
const html = computed(() =>
  renderChatMarkdown(renderedAnswer.value, props.streaming || props.locked)
)
const status = ref('')
const display = ref<HTMLElement>()

function cancelFrame() {
  if (frame === undefined) return
  cancelAnimationFrame(frame)
  frame = undefined
}

watch(
  () => props.streaming,
  () => {
    cancelFrame()
    streamedAnswer.value = props.answer
  }
)
watch(
  () => props.answer,
  () => {
    if (!props.streaming || frame !== undefined) return
    // Parse at most once per paint while text deltas are arriving.
    frame = requestAnimationFrame(() => {
      frame = undefined
      streamedAnswer.value = props.answer
    })
  }
)
onMounted(() => emit('rendered'))
watch([renderedAnswer, () => props.streaming], () => emit('rendered'), { flush: 'post' })
onScopeDispose(cancelFrame)

async function copyCode(event: MouseEvent) {
  if (props.streaming || props.locked) return
  const button =
    event.target instanceof HTMLElement ? event.target.closest('[data-copy-code]') : null
  const text = button?.parentElement?.querySelector('code')?.textContent
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    status.value = '已复制'
  } catch {
    status.value = '无法复制，请手动选择文本'
  }
}
</script>

<template>
  <!-- MarkdownIt escapes raw HTML; renderer restricts URL schemes and never renders media. -->
  <!-- eslint-disable-next-line vue/no-v-html -->
  <div v-if="html" ref="display" class="markdown" @click="copyCode" v-html="html" />
  <p v-else class="message-text">{{ renderedAnswer }}</p>
  <ChatMessageCopy v-if="!locked && !streaming" :source="answer" :display="display" />
  <span v-if="status" class="copy-feedback" role="status">{{ status }}</span>
</template>

<style scoped>
.markdown,
.message-text {
  margin: 4px 0 0;
  overflow-wrap: anywhere;
  line-height: 1.55;
}
.message-text {
  white-space: pre-wrap;
}
.markdown :deep(:where(h1, h2, h3, h4, h5, h6)) {
  color: var(--color-accent);
  font-weight: 650;
  line-height: 1.35;
  text-wrap: balance;
}
.markdown :deep(h1) {
  font-size: 1.45em;
}
.markdown :deep(h2) {
  font-size: 1.25em;
}
.markdown :deep(h3) {
  font-size: 1.12em;
}
.markdown :deep(:where(h4, h5, h6)) {
  font-size: 1em;
}
.markdown :deep(strong) {
  color: var(--color-accent);
}
.markdown :deep(p),
.message-text {
  text-wrap: pretty;
}
.markdown > :deep(* + *) {
  margin-block-start: 0.7em;
}
.markdown > :deep(h1:not(:first-child)),
.markdown > :deep(h2:not(:first-child)) {
  margin-block-start: 1.25em;
}
.markdown :deep(:where(ul, ol)) {
  padding-inline-start: 1.5em;
}
.markdown :deep(ul) {
  list-style: disc;
}
.markdown :deep(ol) {
  list-style: decimal;
}
.markdown :deep(li::marker) {
  color: var(--color-accent);
}
.markdown :deep(li + li),
.markdown :deep(li > :is(ol, ul)),
.markdown :deep(li > p + p) {
  margin-block-start: 0.3em;
}
.markdown :deep(blockquote) {
  padding: 0.45em 0.8em;
  border-inline-start: 3px solid var(--color-accent);
  background: var(--color-accent-soft);
  color: var(--color-text);
}
.markdown :deep(blockquote > * + *) {
  margin-block-start: 0.65em;
}
.markdown :deep(hr) {
  border-color: var(--color-border);
}
.markdown :deep(:not(pre) > code) {
  padding: 0.1em 0.3em;
  border-radius: 4px;
  color: var(--color-accent);
  background: var(--color-accent-soft);
}
.markdown :deep(pre),
.markdown :deep(.chat-table) {
  max-width: 100%;
  overflow-x: auto;
}
.markdown :deep(table) {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.92em;
  font-variant-numeric: tabular-nums;
}
.markdown :deep(th),
.markdown :deep(td) {
  min-inline-size: 8ch;
  padding: 0.4em 0.7em;
  border: 1px solid var(--color-border);
  vertical-align: top;
}
.markdown :deep(th) {
  color: var(--color-accent);
  background: var(--color-panel-header);
}
.markdown :deep(tbody tr:nth-child(even)) {
  background: var(--color-item-surface);
}
.markdown :deep(pre) {
  padding: 0.7em 0.85em;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-background-soft);
  font-size: 0.9em;
  line-height: 1.5;
  white-space: pre;
  overflow-wrap: normal;
}
.markdown :deep(a) {
  color: var(--color-accent);
  text-decoration: underline;
  text-underline-offset: 0.16em;
}
.copy-feedback {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-top: 4px;
}
.markdown :deep(button) {
  display: block;
  margin-block-start: 4px;
  margin-inline-start: auto;
  padding: 4px 8px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  cursor: pointer;
}
.markdown :deep([data-copy-code])::after {
  content: '复制代码';
}
</style>
