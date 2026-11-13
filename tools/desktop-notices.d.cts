export interface DesktopDependencyNotices {
  text: string
  packages: Array<{ name: string; version: string; notices: Array<{ path: string; text: string }> }>
}
export function createDesktopNotices(workspaceRoot: string): DesktopDependencyNotices
export function createDesktopModuleNotices(moduleIds: Iterable<string>): DesktopDependencyNotices
