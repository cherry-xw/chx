import type { TerminalGitEntry } from '@/api/desktop'

export type GitGroup = 'staged' | 'unstaged'
export interface GitTreeRow {
  path: string
  name: string
  parentName?: string
  depth: number
  entry?: TerminalGitEntry
  actionable: boolean
}

export function gitRows(entries: TerminalGitEntry[], tree: boolean, closed: ReadonlySet<string>): GitTreeRow[] {
  if (!tree) return entries.map(entry => {
    const parts = entry.path.split('/')
    return { path: entry.path, name: parts.at(-1) || entry.path, parentName: parts.at(-2), depth: 0, entry, actionable: entry.actionable }
  })
  interface Node { folders: Map<string, Node>; files: TerminalGitEntry[]; actionable: boolean }
  const node = (): Node => ({ folders: new Map(), files: [], actionable: false })
  const root = node()
  for (const entry of entries) {
    let current = root
    for (const part of entry.path.split('/').slice(0, -1)) {
      let child = current.folders.get(part)
      if (!child) current.folders.set(part, child = node())
      child.actionable ||= entry.actionable
      current = child
    }
    current.files.push(entry)
  }
  const result: GitTreeRow[] = []
  const visit = (parent: Node, base: string, depth: number) => {
    for (const [name, child] of [...parent.folders].sort(([a], [b]) => a.localeCompare(b))) {
      const path = `${base}${name}`
      result.push({ path, name, depth, actionable: child.actionable })
      if (!closed.has(path)) visit(child, `${path}/`, depth + 1)
    }
    for (const entry of parent.files) {
      result.push({ path: entry.path, name: entry.path.split('/').at(-1) || entry.path, depth, entry, actionable: entry.actionable })
    }
  }
  visit(root, '', 0)
  return result
}

export function gitAbsolutePath(root: string, path: string) {
  return `${root === '/' ? '' : root}/${path}`
}

export function gitStatusSymbol(status: string | null | undefined) {
  return status === '?' ? 'U' : status
}

export function gitStatusText(status: string) {
  return ({ A: '新增', M: '修改', D: '删除', '?': '新增（未跟踪）', T: '类型更改', '!': '冲突' } as Record<string, string>)[status] || status
}
