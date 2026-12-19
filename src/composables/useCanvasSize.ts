import { onMounted, onUnmounted, ref } from 'vue'

export function useCanvasSize(render: (canvas: HTMLCanvasElement, ratio: number) => void) {
  const canvasRef = ref<HTMLCanvasElement>()
  let observer: ResizeObserver | undefined
  function resize() {
    const canvas = canvasRef.value
    if (!canvas?.clientWidth || !canvas.clientHeight) return
    const ratio = Math.min(
      window.devicePixelRatio || 1,
      4096 / Math.max(canvas.clientWidth, canvas.clientHeight)
    )
    canvas.width = Math.max(1, Math.round(canvas.clientWidth * ratio))
    canvas.height = Math.max(1, Math.round(canvas.clientHeight * ratio))
    render(canvas, ratio)
  }
  onMounted(() => {
    observer = new ResizeObserver(resize)
    if (canvasRef.value) observer.observe(canvasRef.value)
    window.addEventListener('resize', resize)
  })
  onUnmounted(() => {
    observer?.disconnect()
    window.removeEventListener('resize', resize)
  })
  return canvasRef
}
