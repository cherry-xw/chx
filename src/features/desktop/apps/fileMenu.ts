import type { DesktopContextMenuItem } from '../shell/contextMenu'

export type FileOpenApp = 'editor' | 'viewer' | 'files'

const openWith = {
  editor: { id: 'entry-open-editor', icon: 'editor', label: '文本编辑器' },
  viewer: { id: 'entry-open-viewer', icon: 'viewer', label: '图片查看器' },
  files: { id: 'entry-open-files', icon: 'files', label: '文件管理器' }
} satisfies Record<FileOpenApp, DesktopContextMenuItem>

export function fileOpenWithMenu<App extends FileOpenApp>(apps: readonly App[], open: (app: App) => unknown): DesktopContextMenuItem {
  return {
    id: 'entry-open-with', label: '打开方式', icon: 'files',
    children: apps.map(app => ({ ...openWith[app], action: () => open(app) }))
  }
}
