import { readRemoteTextFile, statRemotePath, type DesktopRequestContext } from '@/api/desktop'

export async function statFileOpenTarget(desktopId: string, connectionId: string, path: string, context: DesktopRequestContext) {
  const entry = await statRemotePath(desktopId, connectionId, path, context)
  if (entry.brokenLink) throw new Error('符号链接目标不存在')
  return { entry, kind: entry.targetKind || entry.kind, path: entry.resolvedPath || entry.path }
}

export function fileViewer(path: string): 'editor' | 'viewer' | null {
  const name = path.split('/').pop() || ''
  if (/\.(png|jpe?g|gif|webp)$/i.test(name)) return 'viewer'
  if (!name.includes('.') || /^\.[^.]+$/.test(name) || /\.(txt|log|conf|config|cfg|ini|env|json|ya?ml|toml|xml|svg|html?|md|markdown|csv|sh|bash|py|[cm]?[jt]sx?|vue|svelte|css|less|scss|sql|c|h|cpp|rs|go|service)$/i.test(name)) return 'editor'
  return null
}

export async function resolveFileOpen(desktopId: string, connectionId: string, path: string, context?: DesktopRequestContext): Promise<'editor' | 'viewer' | null> {
  const app = fileViewer(path)
  const name = path.split('/').pop() || ''
  if (app !== 'editor' || (name.includes('.') && !/^\.[^.]+$/.test(name))) return app
  // Extensionless/dot files are candidates, not proof of text. Do not create a
  // window for ELF/binary files or silently truncated content.
  try { await readRemoteTextFile(desktopId, connectionId, path, context); return 'editor' }
  catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? err.code : null
    if (code === 'UNSUPPORTED_ENCODING' || code === 'LIMIT_EXCEEDED') return null
    throw err
  }
}

export function exportText(text: string, bom: boolean, newline: 'lf' | 'crlf'): Blob {
  return new Blob([bom ? '\ufeff' : '', newline === 'crlf' ? text.replace(/\r\n|\r|\n/g, '\r\n') : text.replace(/\r\n|\r/g, '\n')], { type: 'text/plain;charset=utf-8' })
}
