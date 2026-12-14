<script setup lang="ts">
const props = defineProps<{
  side: 'left' | 'right'
  label: string
  controls: string
  min: number
  max: number
}>()
const width = defineModel<number>({ required: true })
let drag: { pointer: number; x: number; start: number; containerWidth: number } | undefined

function resize(value: number) {
  width.value = Math.round(Math.max(props.min, Math.min(props.max, value)))
}

function start(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0 || drag) return
  const handle = event.currentTarget as HTMLElement
  const containerWidth = handle.parentElement?.clientWidth
  if (!containerWidth) return
  handle.setPointerCapture(event.pointerId)
  drag = { pointer: event.pointerId, x: event.clientX, start: width.value, containerWidth }
}

function move(event: PointerEvent) {
  if (drag?.pointer !== event.pointerId) return
  const delta = ((event.clientX - drag.x) / drag.containerWidth) * 100
  resize(drag.start + (props.side === 'left' ? delta : -delta))
}

function end(event: PointerEvent) {
  if (drag?.pointer === event.pointerId) drag = undefined
}

function onKey(event: KeyboardEvent) {
  const step = props.side === 'left' ? 2 : -2
  const positions: Partial<Record<string, number>> = {
    ArrowLeft: width.value - step,
    ArrowRight: width.value + step,
    Home: props.min,
    End: props.max
  }
  const value = positions[event.key]
  if (value === undefined) return
  event.preventDefault()
  resize(value)
}
</script>

<template>
  <div
    class="column-resize"
    role="separator"
    tabindex="0"
    aria-orientation="vertical"
    :aria-label="label"
    :aria-controls="controls"
    :aria-valuemin="min"
    :aria-valuemax="max"
    :aria-valuenow="width"
    :aria-valuetext="`${width}%`"
    :title="label"
    @pointerdown="start"
    @pointermove="move"
    @pointerup="end"
    @pointercancel="end"
    @lostpointercapture="end"
    @keydown="onKey"
  />
</template>

<style scoped>
.column-resize {
  display: grid;
  justify-items: center;
  cursor: col-resize;
  touch-action: none;
}
.column-resize::before {
  content: '';
  width: 1px;
  background: var(--color-border);
}
.column-resize:is(:hover, :active, :focus-visible)::before {
  width: 2px;
  background: var(--color-accent);
}
.column-resize:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: -2px;
}
</style>
