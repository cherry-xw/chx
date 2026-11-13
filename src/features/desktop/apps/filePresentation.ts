import type { FileEntryDto } from '@/api/desktop'

export function formatFileSize(value: string | null, kind: FileEntryDto['kind'] = 'file'): string {
  if (kind === 'directory') return '—'
  if (value === null) return '未知'
  const bytes = Number(value)
  if (!Number.isFinite(bytes)) return value
  if (bytes < 1024) return `${bytes} B`
  const units = ['KiB', 'MiB', 'GiB', 'TiB']
  let size = bytes / 1024
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit++ }
  return `${size.toFixed(1)} ${units[unit]}`
}

export function fileKindLabel(kind: FileEntryDto['kind']): string {
  return { file: '文件', directory: '文件夹', symlink: '符号链接', other: '特殊对象' }[kind]
}

export function fileIcon(entry: FileEntryDto): string {
  if (entry.kind === 'directory' || entry.targetKind === 'directory') return 'folder'
  if (/\.(png|jpe?g|gif|webp|bmp|ico)$/i.test(entry.name)) return 'viewer'
  if (/\.(txt|md|json|ya?ml|toml|ini|conf|log|sh|[cm]?[jt]sx?|vue|py|css|html)$/i.test(entry.name)) return 'editor'
  return 'file'
}

export function formatFileMode(mode: number | null, kind: FileEntryDto['kind'], options: { compact?: boolean } = {}): string {
  if (mode === null) return '权限未知'
  const specialTypes: Record<number, string> = { [0o010000]: 'p', [0o020000]: 'c', [0o060000]: 'b', [0o140000]: 's' }
  const prefix = kind === 'directory' ? 'd' : kind === 'symlink' ? 'l' : kind === 'file' ? '-' : specialTypes[mode & 0o170000] || '?'
  const bits = [0o400, 0o200, 0o100, 0o040, 0o020, 0o010, 0o004, 0o002, 0o001]
  const chars = bits.map((bit, i) => mode & bit ? 'rwx'[i % 3] : '-')
  if (mode & 0o4000) chars[2] = mode & 0o100 ? 's' : 'S'
  if (mode & 0o2000) chars[5] = mode & 0o010 ? 's' : 'S'
  if (mode & 0o1000) chars[8] = mode & 0o001 ? 't' : 'T'
  const symbolic = `${prefix}${chars.join('')}`
  return options.compact ? symbolic : `${symbolic} (${(mode & 0o7777).toString(8).padStart(4, '0')})`
}

export function permissionDescription(mode: number | null): string {
  if (mode === null) return '远端未提供权限信息'
  return ['所有者', '所属组', '其他人'].map((label, index) => {
    const bits = (mode >> ((2 - index) * 3)) & 7
    return `${label}：${[bits & 4 ? '读' : '', bits & 2 ? '写' : '', bits & 1 ? '执行' : ''].filter(Boolean).join('、') || '无权限位'}`
  }).join('；') + '。权限位不等同于 ACL 或当前 SSH 账号的实际访问权限。'
}
