export type DesktopAppId =
  | 'terminal'
  | 'files'
  | 'editor'
  | 'viewer'
  | 'properties'
  | 'settings'
  | 'tasks'
  | 'diagnostics'

export interface DesktopAppDefinition {
  id: DesktopAppId
  title: string
  subtitle: string
  icon: string
  multiInstance: boolean
  showInDock: boolean
  defaultWidth: number
  defaultHeight: number
  minWidth: number
  minHeight: number
}

export const DESKTOP_APP_REGISTRY: Record<DesktopAppId, DesktopAppDefinition> = {
  terminal: {
    id: 'terminal',
    title: '终端',
    subtitle: 'Ubuntu 24 Shell 会话',
    icon: 'terminal',
    multiInstance: true,
    showInDock: true,
    defaultWidth: 860,
    defaultHeight: 540,
    minWidth: 420,
    minHeight: 280
  },
  files: {
    id: 'files',
    title: '文件管理器',
    subtitle: 'SFTP 目录浏览与分块传输',
    icon: 'files',
    multiInstance: true,
    showInDock: true,
    defaultWidth: 920,
    defaultHeight: 580,
    minWidth: 520,
    minHeight: 340
  },
  editor: {
    id: 'editor',
    title: '文本编辑器',
    subtitle: 'UTF-8 代码与配置原子保存',
    icon: 'editor',
    multiInstance: true,
    showInDock: true,
    defaultWidth: 880,
    defaultHeight: 560,
    minWidth: 460,
    minHeight: 320
  },
  viewer: {
    id: 'viewer',
    title: '图片查看器',
    subtitle: '安全位图预览',
    icon: 'viewer',
    multiInstance: true,
    showInDock: false,
    defaultWidth: 740,
    defaultHeight: 500,
    minWidth: 400,
    minHeight: 280
  },
  properties: {
    id: 'properties', title: '属性', subtitle: '文件属性与权限', icon: 'file',
    multiInstance: true, showInDock: false,
    defaultWidth: 420, defaultHeight: 560, minWidth: 320, minHeight: 360
  },
  settings: {
    id: 'settings',
    title: '系统设置',
    subtitle: '本机偏好与远端设备设置',
    icon: 'settings',
    multiInstance: false,
    showInDock: true,
    defaultWidth: 840,
    defaultHeight: 560,
    minWidth: 500,
    minHeight: 360
  },
  tasks: {
    id: 'tasks',
    title: '任务中心',
    subtitle: '传输进度、配对挑战与确认',
    icon: 'tasks',
    multiInstance: false,
    showInDock: true,
    defaultWidth: 780,
    defaultHeight: 520,
    minWidth: 480,
    minHeight: 320
  },
  diagnostics: {
    id: 'diagnostics',
    title: '环境诊断',
    subtitle: '系统能力探测与恢复指导',
    icon: 'shield',
    multiInstance: false,
    showInDock: true,
    defaultWidth: 780,
    defaultHeight: 520,
    minWidth: 480,
    minHeight: 320
  }
}

export const DOCK_APPS: DesktopAppDefinition[] = Object.values(DESKTOP_APP_REGISTRY).filter(
  (app) => app.showInDock
)
