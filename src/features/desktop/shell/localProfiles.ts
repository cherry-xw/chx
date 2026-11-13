import type { DesktopProfile } from '@/api/desktop'

export interface LocalDesktopProfile extends Omit<DesktopProfile, 'port' | 'source'> {
  source: 'local'
  port: number | string
}
export type ConnectionProfile = DesktopProfile | LocalDesktopProfile

export function validateConnectionTarget(input: Pick<ConnectionProfile, 'host' | 'port' | 'username'>) {
  const host = input.host.trim().toLowerCase()
  const username = input.username.trim()
  const port = Number(input.port)
  if (!host || host.length > 253 || /[\s/@?#\\]/.test(host) || !username || username.length > 64 || /[\x00-\x1f\x7f]/.test(username) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('连接参数无效，请编辑主机地址、SSH用户名和端口后再去登录')
  }
  return { host, port, username }
}

const keyFor = (scope: string) => `chery-desktop-profiles:v1:${scope}`
// Standalone-only fallback. Website storage failure semantics remain unchanged.
const pageProfiles = new Map<string, LocalDesktopProfile[]>()
const memoryOnly = new Set<string>()
const standalone = (scope: string) => scope.startsWith('local-web:')
export function localProfilesArePersistent(scope: string) { return !memoryOnly.has(scope) }
export function readLocalProfiles(scope: string): LocalDesktopProfile[] {
  if (memoryOnly.has(scope)) return (pageProfiles.get(scope) || []).map(row => ({ ...row }))
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(keyFor(scope)) || '[]')
    if (!Array.isArray(parsed)) return []
    const rows = parsed.flatMap((entry: unknown) => {
      if (!entry || typeof entry !== 'object') return []
      const row = entry as Record<string, unknown>
      // Decode the storage shape, not SSH validity: saved input must survive a reload.
      if (typeof row.id !== 'string' || !row.id.startsWith('local_') || typeof row.label !== 'string' ||
        typeof row.host !== 'string' || typeof row.username !== 'string' ||
        (typeof row.port !== 'number' && typeof row.port !== 'string') ||
        (Object.hasOwn(row, 'rememberHostKey') && typeof row.rememberHostKey !== 'boolean')) return []
      return [{ id: row.id, label: row.label, host: row.host, port: row.port, username: row.username,
        rememberHostKey: typeof row.rememberHostKey === 'boolean' ? row.rememberHostKey : true,
        createdAt: typeof row.createdAt === 'number' ? row.createdAt : 0, updatedAt: typeof row.updatedAt === 'number' ? row.updatedAt : 0, source: 'local' as const }]
    })
    if (standalone(scope)) pageProfiles.set(scope, rows)
    return rows.map(row => ({ ...row }))
  } catch {
    if (!standalone(scope)) return []
    memoryOnly.add(scope)
    return (pageProfiles.get(scope) || []).map(row => ({ ...row }))
  }
}
export function writeLocalProfiles(scope: string, profiles: ConnectionProfile[]) {
  // Explicit projection: passwords, credentials and runtime IDs are never stored.
  const rows = profiles.map(({ id, label, host, port, username, rememberHostKey = true, createdAt, updatedAt }) => ({ id, label, host, port, username, rememberHostKey, createdAt, updatedAt }))
  if (standalone(scope)) pageProfiles.set(scope, rows.map(row => ({ ...row, source: 'local' })))
  if (memoryOnly.has(scope)) return
  try { localStorage.setItem(keyFor(scope), JSON.stringify(rows)) }
  catch {
    if (!standalone(scope)) throw new Error('浏览器存储不可用或已满，本机档案未保存')
    memoryOnly.add(scope)
  }
}
