import { directory, type DirectoryTopicId } from '@/data/directory'

export interface LayoutPreset {
  id: string
  label: string
  topics: readonly DirectoryTopicId[]
}

/** 场景预设：按主题偏向重排首页区块，偏向主题保持默认相对顺序并前置。 */
export const layoutPresets: readonly LayoutPreset[] = [
  { id: 'ai', label: 'AI 优先', topics: ['ai'] },
  { id: 'development', label: '开发优先', topics: ['development'] },
  { id: 'design', label: '设计优先', topics: ['design'] },
  { id: 'reading', label: '阅读资讯优先', topics: ['documentation', 'blogs', 'media'] },
  { id: 'entertainment', label: '娱乐优先', topics: ['acg', 'games', 'media'] },
  { id: 'default', label: '默认顺序', topics: [] }
] as const

export const LAYOUT_CUSTOM_PRESET = 'custom'
export const LAYOUT_DEFAULT_PRESET = 'default'

export function isKnownLayoutPreset(id: string | null): boolean {
  return id === LAYOUT_CUSTOM_PRESET || layoutPresets.some((preset) => preset.id === id)
}

/** 计算预设对应的区块顺序：偏向主题在前（保持默认相对顺序），其余主题按默认顺序跟在后面。 */
export function presetOrder(preset: LayoutPreset): string[] {
  const biased = new Set(preset.topics)
  const primary = directory.filter((category) => biased.has(category.topic))
  const rest = directory.filter((category) => !biased.has(category.topic))
  return [...primary, ...rest].map((category) => category.id)
}
