<script setup lang="ts">
import { useCanvasSize } from '@/composables/useCanvasSize'
import Draw from './draw'
// --------------------------- config -------------------------------
defineOptions({ name: 'navigationView' })
// ---------------------------- data --------------------------------
let draw: Draw | undefined
const canvasRef = useCanvasSize((canvas, ratio) => {
  draw ??= new Draw(canvas)
  const scale = Math.min(ratio, canvas.width / 390, canvas.height / 330)
  draw.chr.ctx.setTransform(scale, 0, 0, scale, 0, 0)
  draw.chr.draw()
})
// --------------------------- other --------------------------------
</script>

<template>
  <div class="navigation-container w-full h-full">
    <canvas ref="canvasRef" class="block w-full h-full" aria-label="二维图形和文字示例" />
  </div>
</template>

<style lang="less" scoped>
//.navigation-container {}
</style>
