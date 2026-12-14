<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useMotionPresence } from '@/composables/useMotionPresence'

const props = defineProps<{ text: string; animate: boolean; streaming?: boolean }>()
const emit = defineEmits<{ rendered: [] }>()
const root = ref<HTMLElement>()
const { allowed } = useMotionPresence(root)
const visibleCount = ref<number | null>(null)
const segmenter = typeof Intl.Segmenter === 'undefined' ? undefined : new Intl.Segmenter()
function graphemes(text: string) {
  return segmenter ? Array.from(segmenter.segment(text), (part) => part.segment) : Array.from(text)
}
const characters = computed(() => graphemes(props.text))
const displayText = computed(() =>
  visibleCount.value === null ? props.text : characters.value.slice(0, visibleCount.value).join('')
)
let frame = 0

function finish() {
  if (frame) cancelAnimationFrame(frame)
  frame = 0
  visibleCount.value = null
}

onMounted(() => {
  emit('rendered')
  if (props.streaming || !props.animate || !allowed.value || characters.value.length < 2) return
  const startedAt = performance.now()
  const duration = 250
  visibleCount.value = 1
  function tick(now: number) {
    const progress = (now - startedAt) / duration
    if (progress >= 1) {
      finish()
      return
    }
    visibleCount.value = Math.max(1, Math.ceil(progress * characters.value.length))
    frame = requestAnimationFrame(tick)
  }
  frame = requestAnimationFrame(tick)
})

function revealStream() {
  const remaining = characters.value.length - (visibleCount.value ?? 0)
  if (remaining <= 1) return finish()
  visibleCount.value = (visibleCount.value ?? 0) + Math.ceil(remaining / 5)
  frame = requestAnimationFrame(revealStream)
}

watch(
  () => props.text,
  (text, previous) => {
    if (!props.streaming || !props.animate || !allowed.value || !text.startsWith(previous))
      return finish()
    if (frame) return
    visibleCount.value = graphemes(previous).length
    frame = requestAnimationFrame(revealStream)
  }
)
watch([allowed, () => props.animate], ([canPlay, animate]) => {
  if (!canPlay || !animate) finish()
})
watch(displayText, () => emit('rendered'), { flush: 'post' })
onBeforeUnmount(finish)
</script>

<template>
  <span ref="root">
    <span aria-hidden="true">{{ displayText }}</span>
    <span class="step-sr-only">{{ text }}</span>
  </span>
</template>

<style scoped>
.step-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
