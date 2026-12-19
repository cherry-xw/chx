<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { useCanvasSize } from '@/composables/useCanvasSize'
import start from './draw'

// --------------------------- config -------------------------------
defineOptions({ name: 'DrawView' })
// ---------------------------- data --------------------------------
const error = ref('')
let renderer: Awaited<ReturnType<typeof start>> | undefined
const canvasRef = useCanvasSize(() => renderer?.draw())
// -------------------------- computed ------------------------------
// --------------------------- methods ------------------------------
// ---------------------------- watch -------------------------------
// ---------------------------- life --------------------------------
onMounted(async () => {
  if (!canvasRef.value) return
  try {
    const result = await start(canvasRef.value)
    if (!canvasRef.value) return result.destroy()
    renderer = result
    renderer.draw()
  } catch (reason) {
    error.value = `无法显示 WebGPU 示例：${reason instanceof Error ? reason.message : String(reason)}`
  }
})
onUnmounted(() => renderer?.destroy())
// --------------------------- other --------------------------------
</script>

<template>
  <p v-if="error" role="alert">{{ error }}</p>
  <canvas v-else class="block w-full h-full" ref="canvasRef" aria-label="WebGPU 正方形示例" />
</template>

<style lang="less" scoped>
//.Draw-container {}
</style>
