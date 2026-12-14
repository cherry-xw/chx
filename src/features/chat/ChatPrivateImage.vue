<script setup lang="ts">
import { onScopeDispose, ref, watch } from 'vue'
import { chatApi, type ChatImage } from '@/api/chat'
import ChatLoading from './ChatLoading.vue'

const props = defineProps<{ conversationId: string; image: ChatImage; eager?: boolean; interactive?: boolean; disabled?: boolean }>()
const emit = defineEmits<{ open: [source: string] }>()
const root = ref<HTMLElement>()
const source = ref('')
const loaded = ref(false)
const failed = ref(false)
const visible = ref(Boolean(props.eager))

watch(root, (element, _, cleanup) => {
  if (!element || props.eager) return
  if (typeof IntersectionObserver === 'undefined') { visible.value = true; return }
  const observer = new IntersectionObserver(([entry]) => {
    if (entry?.isIntersecting) { visible.value = true; observer.disconnect() }
  })
  observer.observe(element)
  cleanup(() => observer.disconnect())
}, { flush: 'post' })

let controller: AbortController | undefined
function reset() {
  controller?.abort()
  if (source.value) URL.revokeObjectURL(source.value)
  source.value = ''
  loaded.value = false
  failed.value = false
}

function showFailure() {
  reset()
  failed.value = true
}

async function load() {
  reset()
  controller = new AbortController()
  const current = controller.signal
  try {
    const blob = await chatApi.image(props.conversationId, props.image.id, AbortSignal.any([current, AbortSignal.timeout(120_000)]))
    if (!current.aborted) source.value = URL.createObjectURL(blob)
  } catch { if (!current.aborted) showFailure() }
}

watch([visible, () => props.conversationId, () => props.image.id], ([active]) => {
  if (active) void load()
}, { immediate: true })
onScopeDispose(reset)
</script>

<template>
  <div ref="root" class="private-image">
    <button v-if="source && interactive" v-show="loaded" class="image-thumbnail" type="button" :disabled="disabled" :aria-label="`放大图片：${image.name}`" @click="emit('open', source)">
      <img :key="source" :src="source" alt="" @load="loaded = true" @error="showFailure" />
    </button>
    <img v-else-if="source" v-show="loaded" :key="source" :src="source" :alt="image.name" @load="loaded = true" @error="showFailure" />
    <button v-if="failed" type="button" :disabled="disabled" :aria-label="`重试读取图片：${image.name}`" @click="load">重试读取图片</button>
    <div v-else-if="!loaded" class="image-load-placeholder" :class="{ 'is-expanded': eager }">
      <ChatLoading label="图片加载中" class="image-load-status" />
    </div>
  </div>
</template>

<style scoped>
.private-image {
  min-inline-size: 0;
  min-block-size: 36px;
  overflow-wrap: anywhere;
}
.image-load-placeholder {
  display: grid;
  place-items: center;
  inline-size: min(9rem, 100%);
  min-block-size: 64px;
  padding: 6px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-item-surface);
}
.image-load-placeholder.is-expanded {
  inline-size: 100%;
  block-size: 100%;
  min-block-size: 0;
  border: 0;
}
.image-load-placeholder .image-load-status {
  flex-direction: column;
  gap: 4px;
  font-size: 0.75rem;
  text-align: center;
}
.is-expanded .image-load-status { font-size: 0.875rem; }
img {
  display: block;
  max-inline-size: 100%;
  max-block-size: 300px;
  object-fit: contain;
}
button {
  cursor: pointer;
  text-decoration: underline;
}
.image-thumbnail { display: block; padding: 0; border: 0; background: transparent; cursor: zoom-in; }
.image-thumbnail:disabled { cursor: default; }
button:focus-visible {
  outline: 2px solid var(--color-accent);
}
</style>
