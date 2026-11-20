import { shallowReactive } from 'vue'
import { getDesktopCacheScope, getFileShortcuts, listDirectoryEntries, statRemotePath, type FileEntryDto, type FileShortcutsDto, type ShortcutDirectoryDto } from '@/api/desktop'

export type FileSortKey = 'name' | 'kind' | 'size' | 'mtime'
export interface DirectorySnapshot {
  path: string
  entries: FileEntryDto[]
}
const standardNames = [
  ['home', '用户目录', 'Home'], ['desktop', '桌面', 'Desktop'], ['downloads', '下载', 'Downloads'],
  ['documents', '文档', 'Documents'], ['pictures', '图片', 'Pictures'], ['music', '音乐', 'Music'], ['videos', '视频', 'Videos']
] as const

export function normalizeDirectoryPath(path: string): string {
  if (!path.startsWith('/')) throw new Error('请输入绝对路径')
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return `/${parts.join('/')}`
}

export function defaultFileShortcuts(home: string | null, language: 'zh' | 'en' = 'en'): ShortcutDirectoryDto[] {
  return standardNames.map(([id, zh, en]) => ({ id, label: language === 'zh' ? zh : en, path: id === 'home' ? home || '' : '', kind: id === 'home' ? 'home' : 'standard', availability: id === 'home' && home ? 'available' : 'unknown' }))
}

export function sortFileEntries(entries: FileEntryDto[], sort: FileSortKey, order: 'asc' | 'desc'): FileEntryDto[] {
  const direction = order === 'asc' ? 1 : -1
  return [...entries].sort((a, b) => {
    const directory = Number(b.kind === 'directory') - Number(a.kind === 'directory')
    if (directory) return directory
    let difference = 0
    if (sort === 'size') {
      const left = BigInt(a.size || '0'), right = BigInt(b.size || '0')
      difference = left < right ? -1 : left > right ? 1 : 0
    } else if (sort === 'mtime') difference = (a.mtime || 0) - (b.mtime || 0)
    else if (sort === 'kind') difference = a.kind.localeCompare(b.kind)
    else difference = a.name.localeCompare(b.name, 'zh-CN')
    return difference * direction || a.name.localeCompare(b.name, 'zh-CN') || a.path.localeCompare(b.path)
  })
}

// One owner per connection, independent of file windows. No content/credentials or
// expired pagination cursors survive a read, and no partial listing is committed.
export class FileSession {
  readonly directories = shallowReactive(new Map<string, DirectorySnapshot>())
  readonly stalePaths = shallowReactive(new Set<string>())
  readonly state = shallowReactive<{ shortcuts: FileShortcutsDto | null; shortcutError: string }>({ shortcuts: null, shortcutError: '' })
  private pending = new Map<string, Promise<DirectorySnapshot>>()
  private revisions = new Map<string, number>()
  private reconciliations = new Map<string, Promise<void>>()
  private shortcutsPending: Promise<FileShortcutsDto> | null = null
  private shortcutRevision = 0
  private disposed = false
  private readonly scope = getDesktopCacheScope()

  private assertCurrent(): void {
    if (this.disposed || this.scope !== getDesktopCacheScope()) throw new Error('目录会话已结束')
  }

  readonly desktopId: string
  readonly connectionId: string
  constructor(desktopId: string, connectionId: string) { this.desktopId = desktopId; this.connectionId = connectionId }

  peek(path: string): DirectorySnapshot | undefined { return path ? this.directories.get(normalizeDirectoryPath(path)) : undefined }

  async shortcuts(force = false): Promise<FileShortcutsDto> {
    this.assertCurrent()
    if (!force && this.state.shortcuts) return this.state.shortcuts
    if (!force && this.shortcutsPending) return this.shortcutsPending
    const revision = ++this.shortcutRevision
    const request = getFileShortcuts(this.desktopId, this.connectionId).then(result => {
      this.assertCurrent()
      if (this.disposed || revision !== this.shortcutRevision) throw new Error('目录会话已变化')
      this.state.shortcuts = result
      this.state.shortcutError = ''
      return result
    }).catch((err: unknown) => {
      if (!this.disposed && revision === this.shortcutRevision) this.state.shortcutError = err instanceof Error ? err.message : '快捷目录核验失败'
      throw err
    }).finally(() => { if (this.shortcutsPending === request) this.shortcutsPending = null })
    this.shortcutsPending = request
    return request
  }

  async directory(path: string, force = false): Promise<DirectorySnapshot> {
    this.assertCurrent()
    const key = normalizeDirectoryPath(path)
    if (!force) {
      const cached = this.directories.get(key)
      if (cached) return cached
      const existing = this.pending.get(key)
      if (existing) return existing
    }
    const revision = (this.revisions.get(key) || 0) + 1
    this.revisions.set(key, revision)
    let request: Promise<DirectorySnapshot> | undefined
    request = (async () => {
      const entries: FileEntryDto[] = []
      const cursors = new Set<string>()
      let cursor: string | undefined
      let snapshotId: string | undefined
      let canonicalPath = key
      let total = -1
      do {
        const page = await listDirectoryEntries(this.desktopId, this.connectionId, { path: key, cursor, includeHidden: true, filter: '', sort: 'name', order: 'asc' })
        this.assertCurrent()
        if (!Array.isArray(page.entries) || !Number.isSafeInteger(page.totalCount) || page.totalCount < 0 || page.totalCount > 10000) throw new Error('目录快照不完整或超过10000项上限')
        if (total >= 0 && (page.snapshotId !== snapshotId || page.path !== canonicalPath || page.totalCount !== total)) throw new Error('目录分页快照已变化，请刷新重试')
        snapshotId = page.snapshotId
        canonicalPath = page.path
        total = page.totalCount
        entries.push(...page.entries)
        if (entries.length > total) throw new Error('目录分页数据重复，请刷新重试')
        cursor = page.nextCursor || undefined
        if (cursor && cursors.has(cursor)) throw new Error('目录分页游标重复，请刷新重试')
        if (cursor) cursors.add(cursor)
      } while (cursor)
      if (entries.length !== total || new Set(entries.map(entry => entry.path)).size !== total) throw new Error('目录快照不完整，请刷新重试')
      const snapshot = { path: canonicalPath, entries }
      if (this.revisions.get(key) === revision) {
        this.directories.set(key, snapshot)
        this.directories.set(canonicalPath, snapshot)
        this.stalePaths.delete(canonicalPath)
      } else {
        const latest = this.directories.get(key)
        if (latest) return latest
        const pending = this.pending.get(key)
        if (pending && pending !== request) return pending
        throw new Error('目录快照已更新，请重试')
      }
      return snapshot
    })().finally(() => { if (this.pending.get(key) === request) this.pending.delete(key) })
    this.pending.set(key, request)
    return request
  }

  prefetch(home: string | null): void {
    if (home) void this.directory(home).catch(() => {})
    void this.shortcuts().then(result => {
      if (result.homePath) void this.directory(result.homePath).catch(() => {})
    }).catch(() => {})
  }

  updateEntry(directory: string, entry: FileEntryDto): void {
    if (this.disposed) return
    const snapshot = this.peek(directory)
    if (!snapshot) return
    const entries = snapshot.entries.filter(item => item.path !== entry.path && item.name !== entry.name)
    entries.push(entry)
    const next = { path: snapshot.path, entries }
    for (const [key, value] of this.directories) if (value === snapshot) {
      this.revisions.set(key, (this.revisions.get(key) || 0) + 1)
      this.directories.set(key, next)
    }
  }

  removeEntry(directory: string, entryPath: string): void {
    if (this.disposed) return
    const snapshot = this.peek(directory)
    if (!snapshot) { this.markDirectoryStale(directory); return }
    const entries = snapshot.entries.filter(item => item.path !== entryPath)
    const next = entries.length === snapshot.entries.length ? snapshot : { path: snapshot.path, entries }
    for (const [key, value] of this.directories) if (value === snapshot) {
      this.revisions.set(key, (this.revisions.get(key) || 0) + 1)
      this.directories.set(key, next)
    }
  }

  private supersedeRead(path: string): void {
    if (this.pending.delete(path)) this.revisions.set(path, (this.revisions.get(path) || 0) + 1)
  }

  markDirectoryStale(directory: string): void {
    if (this.disposed || this.scope !== getDesktopCacheScope()) return
    const key = normalizeDirectoryPath(directory)
    const snapshot = this.directories.get(key)
    this.stalePaths.add(key)
    this.supersedeRead(key)
    if (snapshot) for (const [alias, value] of this.directories) if (value === snapshot) {
      this.stalePaths.add(alias)
      this.supersedeRead(alias)
    }
  }

  invalidateSubtree(directory: string): void {
    if (this.disposed || this.scope !== getDesktopCacheScope()) return
    const key = normalizeDirectoryPath(directory)
    const inside = (path: string) => path === key || path.startsWith(key === '/' ? '/' : `${key}/`)
    for (const path of new Set([...this.directories.keys(), ...this.pending.keys(), ...this.stalePaths])) {
      const snapshot = this.directories.get(path)
      if (!inside(path) && !(snapshot && inside(snapshot.path))) continue
      this.supersedeRead(path)
      this.directories.delete(path)
      this.stalePaths.delete(path)
    }
  }

  reconcile(path: string): Promise<void> {
    const directory = path.slice(0, path.lastIndexOf('/')) || '/'
    // Serialize single-object readbacks within a directory so concurrent uploads
    // do not invalidate each other's cache patches. Never enumerate to reconcile.
    const previous = this.reconciliations.get(directory) || Promise.resolve()
    const request = previous.then(async () => {
      const before = this.peek(directory)
      if (this.disposed || this.scope !== getDesktopCacheScope() || !before) return
      try {
        const entry = await statRemotePath(this.desktopId, this.connectionId, path)
        this.assertCurrent()
        if (this.peek(directory) === before) this.updateEntry(directory, entry)
        else if (!this.disposed) this.stalePaths.add(directory)
      } catch { if (!this.disposed) this.stalePaths.add(directory) }
    }).finally(() => { if (this.reconciliations.get(directory) === request) this.reconciliations.delete(directory) })
    this.reconciliations.set(directory, request)
    return request
  }

  dispose(): void {
    this.disposed = true
    this.shortcutRevision++
    this.directories.clear()
    this.stalePaths.clear()
    this.pending.clear()
    this.reconciliations.clear()
    this.state.shortcuts = null
  }
}

const sessions = new Map<string, FileSession>()
export function fileSessionFor(desktopId: string, connectionId: string): FileSession {
  const key = JSON.stringify([getDesktopCacheScope(), desktopId, connectionId])
  let session = sessions.get(key)
  if (!session) { session = new FileSession(desktopId, connectionId); sessions.set(key, session) }
  return session
}
export function clearFileSessions(): void { for (const session of sessions.values()) session.dispose(); sessions.clear() }
