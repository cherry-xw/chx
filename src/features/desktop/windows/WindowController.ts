export interface WindowRect {
  x: number
  y: number
  width: number
  height: number
}

export interface ViewportBounds {
  width: number
  height: number
  topReserved: number
  bottomReserved: number
}

export function clampWindowRect(
  rect: WindowRect,
  viewport: ViewportBounds,
  minSize: { minWidth: number; minHeight: number }
): WindowRect {
  const usableWidth = Math.max(1, viewport.width)
  const usableHeight = Math.max(
    1,
    viewport.height - viewport.topReserved - viewport.bottomReserved
  )

  const width = Math.min(Math.max(rect.width, minSize.minWidth), usableWidth)
  const height = Math.min(Math.max(rect.height, minSize.minHeight), usableHeight)

  const minX = 0
  const maxX = Math.max(0, usableWidth - width)
  const minY = viewport.topReserved
  const maxY = Math.max(
    viewport.topReserved,
    viewport.height - viewport.bottomReserved - height
  )

  const x = Math.min(Math.max(Math.round(rect.x), minX), maxX)
  const y = Math.min(Math.max(Math.round(rect.y), minY), maxY)

  return {
    x,
    y,
    width: Math.round(width),
    height: Math.round(height)
  }
}

export function snappedWindowRect(side: 'left' | 'right', viewport: ViewportBounds, minSize: { minWidth: number; minHeight: number }): WindowRect | null {
  const width = Math.floor(viewport.width / 2)
  const height = viewport.height - viewport.topReserved - viewport.bottomReserved
  if (viewport.width < 768 || width < minSize.minWidth || height < minSize.minHeight) return null
  return { x: side === 'left' ? 0 : width, y: viewport.topReserved,
    width: side === 'left' ? width : viewport.width - width, height }
}

export function computeInitialWindowRect(
  index: number,
  viewport: ViewportBounds,
  defaults: { defaultWidth: number; defaultHeight: number; minWidth: number; minHeight: number }
): WindowRect {
  const step = (index % 6) * 28
  const baseX = Math.max(24, Math.round((viewport.width - defaults.defaultWidth) / 2) + step - 40)
  const baseY = Math.max(
    viewport.topReserved + 16,
    Math.round((viewport.height - defaults.defaultHeight) / 2) + step - 30
  )

  return clampWindowRect(
    {
      x: baseX,
      y: baseY,
      width: defaults.defaultWidth,
      height: defaults.defaultHeight
    },
    viewport,
    { minWidth: defaults.minWidth, minHeight: defaults.minHeight }
  )
}
