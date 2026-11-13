export type TrayPin = 'tasks' | 'audio' | 'wifi'
export type TileSize = '1x1' | '2x1' | '2x2'
export type TileId = 'resources' | 'audio' | 'wifi' | 'bluetooth' | 'terminal' | 'files' | 'editor' | 'settings' | 'tasks'
export type DesktopShortcutId = 'terminal' | 'files' | 'editor' | 'settings' | 'tasks' | 'diagnostics'
export type TaskbarPinId = 'terminal' | 'files' | 'editor' | 'settings' | 'tasks' | 'diagnostics'

export interface DesktopTile {
  id: TileId
  size: TileSize
}

export const TRAY_PINS_KEY = 'chery-desktop-tray-pins'
export const TRAY_PINS_VERSION_KEY = 'chery-desktop-tray-pins-version'
export const TILE_LAYOUT_KEY = 'chery-desktop-tile-layout'
export const DESKTOP_SHORTCUTS_KEY = 'chery-desktop-shortcuts'
export const TASKBAR_PINS_KEY = 'chery-desktop-taskbar-pins'
export const TERMINAL_FONT_KEY = 'chery-desktop-terminal-font'
export const FILES_SHOW_HIDDEN_KEY = 'chery-desktop-files-hidden'
export const DEFAULT_TERMINAL_FONT_SIZE = 14
export const MIN_TERMINAL_FONT_SIZE = 10
export const MAX_TERMINAL_FONT_SIZE = 28
export const MAX_TRAY_PINS = 3
export const DEFAULT_TRAY_PINS: readonly TrayPin[] = ['tasks', 'audio', 'wifi']
export const AVAILABLE_TRAY_PINS: readonly TrayPin[] = ['tasks', 'audio', 'wifi']
export const DEFAULT_DESKTOP_SHORTCUTS: readonly DesktopShortcutId[] = ['terminal', 'files', 'editor', 'settings', 'tasks', 'diagnostics']
export const AVAILABLE_DESKTOP_SHORTCUTS: readonly DesktopShortcutId[] = [...DEFAULT_DESKTOP_SHORTCUTS]
export const DEFAULT_TASKBAR_PINS: readonly TaskbarPinId[] = []
export const AVAILABLE_TASKBAR_PINS: readonly TaskbarPinId[] = ['terminal', 'files', 'editor', 'settings', 'tasks', 'diagnostics']
export const RESIZABLE_TILE_IDS: readonly TileId[] = ['resources', 'audio', 'wifi', 'bluetooth']
export const DEFAULT_TILES: readonly DesktopTile[] = [
  { id: 'resources', size: '2x1' }, { id: 'audio', size: '2x1' },
  { id: 'wifi', size: '2x2' }, { id: 'bluetooth', size: '2x2' },
  { id: 'terminal', size: '1x1' }, { id: 'files', size: '1x1' },
  { id: 'editor', size: '1x1' }, { id: 'settings', size: '1x1' },
  { id: 'tasks', size: '1x1' }
]

const sizes: readonly TileSize[] = ['1x1', '2x1', '2x2']

export function isResizableTileId(id: TileId): boolean {
  return RESIZABLE_TILE_IDS.includes(id)
}

export function normalizeTerminalFontSize(value: unknown): number {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return DEFAULT_TERMINAL_FONT_SIZE
  }
  const num = Number(value)
  if (!Number.isFinite(num)) return DEFAULT_TERMINAL_FONT_SIZE
  return Math.min(Math.max(Math.trunc(num), MIN_TERMINAL_FONT_SIZE), MAX_TERMINAL_FONT_SIZE)
}

export function normalizeFilesShowHidden(value: unknown): boolean {
  return value === true || value === '1'
}

export function normalizeTrayPins(value: unknown): TrayPin[] {
  if (!Array.isArray(value)) return [...DEFAULT_TRAY_PINS]
  const result: TrayPin[] = []
  for (const pin of value) {
    if (typeof pin === 'string' && AVAILABLE_TRAY_PINS.includes(pin as TrayPin) && !result.includes(pin as TrayPin)) {
      result.push(pin as TrayPin)
      if (result.length === MAX_TRAY_PINS) break
    }
  }
  return result
}

export function restoreTrayPins(): TrayPin[] {
  const raw = readDesktopPreference(TRAY_PINS_KEY)
  const pins = normalizeTrayPins(raw)
  if (raw !== null && readDesktopPreference(TRAY_PINS_VERSION_KEY) !== 1) {
    if (!pins.includes('wifi')) pins.push('wifi')
    // Write pins first; never mark an unapplied migration after a failed write.
    try {
      localStorage.setItem(TRAY_PINS_KEY, JSON.stringify(pins))
      localStorage.setItem(TRAY_PINS_VERSION_KEY, '1')
    } catch { /* usable for this session even when persistence is blocked */ }
  }
  return pins
}

export function normalizeDesktopShortcuts(value: unknown): DesktopShortcutId[] {
  if (!Array.isArray(value)) return [...DEFAULT_DESKTOP_SHORTCUTS]
  const result: DesktopShortcutId[] = []
  for (const item of value) {
    if (typeof item === 'string' && AVAILABLE_DESKTOP_SHORTCUTS.includes(item as DesktopShortcutId) && !result.includes(item as DesktopShortcutId)) {
      result.push(item as DesktopShortcutId)
    }
  }
  return result
}

export function normalizeTaskbarPins(value: unknown): TaskbarPinId[] {
  if (!Array.isArray(value)) return [...DEFAULT_TASKBAR_PINS]
  const result: TaskbarPinId[] = []
  for (const item of value) {
    if (typeof item === 'string' && AVAILABLE_TASKBAR_PINS.includes(item as TaskbarPinId) && !result.includes(item as TaskbarPinId)) {
      result.push(item as TaskbarPinId)
    }
  }
  return result
}

export function normalizeTileLayout(value: unknown): DesktopTile[] {
  const defaults = new Map(DEFAULT_TILES.map((tile) => [tile.id, tile]))
  const result: DesktopTile[] = []
  if (Array.isArray(value)) {
    for (const candidate of value) {
      if (!candidate || typeof candidate !== 'object') continue
      const { id, size } = candidate as { id?: unknown; size?: unknown }
      if (typeof id !== 'string' || !defaults.has(id as TileId) || result.some((tile) => tile.id === id)) continue
      const fallback = defaults.get(id as TileId)!
      result.push({ id: fallback.id, size: isResizableTileId(fallback.id) ? (sizes.includes(size as TileSize) ? (size as TileSize) : fallback.size) : '1x1' })
    }
  }
  for (const tile of DEFAULT_TILES) {
    if (!result.some((item) => item.id === tile.id)) result.push({ ...tile })
  }
  return result
}

export function readDesktopPreference(key: string): unknown {
  try {
    const value = localStorage.getItem(key)
    return value === null ? null : JSON.parse(value)
  } catch {
    return null
  }
}

export function writeDesktopPreference(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* preferences remain usable in memory */ }
}
