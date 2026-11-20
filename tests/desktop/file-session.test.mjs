import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

const adapter = `data:text/javascript,${encodeURIComponent(`
  export function getDesktopCacheScope() { return globalThis.__directoryFixture?.scope || 'cloud:account:1'; }
  export function listDirectoryEntries(d, c, options) { const f = globalThis.__directoryFixture; f.calls.push({ d, c, ...options }); return f.list(options); }
  export function getFileShortcuts() { const f = globalThis.__directoryFixture; f.shortcutCalls++; return f.shortcuts(); }
  export function statRemotePath(d, c, path) { return globalThis.__directoryFixture.stat(path); }
`)}`
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === '@/api/desktop') return { url: adapter, shortCircuit: true }
  return next(specifier, context)
} })
const { FileSession, fileSessionFor, clearFileSessions, sortFileEntries } = await import('../../src/features/desktop/apps/fileSession.ts')
hooks.deregister()
const file = (name, size = '1', kind = 'file') => ({ name, path: `/home/u/${name}`, size, kind, mtime: 1 })
const page = (entries, extra = {}) => ({ path: '/home/u', snapshotId: 'snapshot', totalCount: entries.length, entries, nextCursor: null, ...extra })
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
function fixture(t) {
  clearFileSessions()
  const f = { calls: [], shortcutCalls: 0, list: async () => page([file('a')]), shortcuts: async () => ({ homePath: '/home/u', directories: [] }), stat: async path => file(path.split('/').pop(), '2') }
  globalThis.__directoryFixture = f
  t.after(() => { clearFileSessions(); delete globalThis.__directoryFixture })
  return f
}

test('complete multi-page snapshots are fetched once, including hidden entries, and concurrent consumers share them', async t => {
  const f = fixture(t), wait = deferred()
  f.list = options => options.cursor ? Promise.resolve(page([file('b')], { totalCount: 2 })) : wait.promise
  const session = fileSessionFor('d', 'c')
  const one = session.directory('/home/u'), two = session.directory('/home/./u')
  assert.equal(f.calls.length, 1)
  assert.equal(Boolean(session.peek('/home/u')), false)
  wait.resolve(page([file('.hidden')], { totalCount: 2, nextCursor: 'next' }))
  const [first, second] = await Promise.all([one, two])
  assert.equal(first === second, true)
  assert.deepEqual(first.entries.map(item => item.name), ['.hidden', 'b'])
  assert.equal(f.calls.length, 2)
  assert.equal(f.calls.every(call => call.includeHidden === true && call.filter === ''), true)
  assert.equal(fileSessionFor('d', 'c') === session, true)
  await session.directory('/home/u'); assert.equal(f.calls.length, 2)
})

test('partial/expired/duplicate snapshots never replace the previous complete directory', async t => {
  const f = fixture(t), session = fileSessionFor('d', 'c')
  await session.directory('/home/u')
  f.list = async options => { if (options.cursor) throw new Error('SNAPSHOT_EXPIRED'); return page([file('partial')], { totalCount: 2, nextCursor: 'next' }) }
  await assert.rejects(session.directory('/home/u', true), /SNAPSHOT_EXPIRED/)
  assert.equal(session.peek('/home/u').entries[0].name, 'a')
  f.list = async () => page([file('same'), file('same')])
  await assert.rejects(session.directory('/home/u', true), /不完整/)
  f.list = async options => page([file(options.cursor ? 'second' : 'first')], { snapshotId: options.cursor ? 'changed' : 'first', totalCount: 2, nextCursor: options.cursor ? null : 'next' })
  await assert.rejects(session.directory('/home/u', true), /快照已变化/)
  assert.equal(session.peek('/home/u').entries[0].name, 'a')
})

test('new refresh wins across windows; dispose isolates late pages and reconnected sessions', async t => {
  const f = fixture(t), old = deferred(), fresh = deferred(), session = fileSessionFor('d', 'c')
  let n = 0; f.list = () => ++n === 1 ? old.promise : fresh.promise
  const first = session.directory('/home/u'), refresh = session.directory('/home/u', true)
  fresh.resolve(page([file('new')]))
  await refresh
  old.resolve(page([file('old')]))
  assert.equal((await first).entries[0].name, 'new')
  assert.equal(session.peek('/home/u').entries[0].name, 'new')
  const late = deferred(); f.list = () => late.promise
  const pending = session.directory('/home/other')
  clearFileSessions()
  late.resolve(page([file('late')]))
  await assert.rejects(pending, /会话已结束/)
  assert.equal(session.directories.size, 0)
  assert.equal(fileSessionFor('d', 'c') === session, false)
  assert.equal(fileSessionFor('d', 'other').directories.size, 0)
})

test('prefetch overlaps home with shortcuts, merges repeats, and patches confirmed writes without enumerating', async t => {
  const f = fixture(t), shortcut = deferred(), session = new FileSession('d', 'c')
  f.shortcuts = () => shortcut.promise
  session.prefetch('/home/u'); session.prefetch('/home/u')
  await session.directory('/home/u')
  assert.equal(f.calls.length, 1)
  assert.equal(f.shortcutCalls, 1)
  shortcut.resolve({ homePath: '/home/u', directories: [] }); await session.shortcuts()
  await session.reconcile('/home/u/new')
  assert.equal(session.peek('/home/u').entries.length, 2)
  assert.equal(f.calls.length, 1)
  f.stat = async () => { throw new Error('permission denied') }
  await session.reconcile('/home/u/unconfirmed')
  assert.equal(session.stalePaths.has('/home/u'), true)
  session.dispose()
})

test('an obsolete read waits for the newer pending refresh rather than publishing its own result', async t => {
  const f = fixture(t), old = deferred(), fresh = deferred(), session = fileSessionFor('d', 'c')
  let calls = 0, settled = false
  f.list = () => ++calls === 1 ? old.promise : fresh.promise
  const first = session.directory('/home/u'), refresh = session.directory('/home/u', true)
  void first.then(() => { settled = true })
  old.resolve(page([file('obsolete')]))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false)
  assert.equal(Boolean(session.peek('/home/u')), false)
  fresh.resolve(page([file('current')]))
  const [one, two] = await Promise.all([first, refresh])
  assert.equal(one === two, true)
  assert.equal(one.entries[0].name, 'current')
  assert.equal(f.calls.length, 2)
})

test('stable sorting covers whole snapshots, keeps directories first and compares large sizes exactly', () => {
  const entries = [file('z', '9007199254740993'), file('a', '9007199254740992'), file('folder', '0', 'directory')]
  assert.deepEqual(sortFileEntries(entries, 'size', 'asc').map(item => item.name), ['folder', 'a', 'z'])
  assert.deepEqual(sortFileEntries(entries, 'size', 'desc').map(item => item.name), ['folder', 'z', 'a'])
  assert.deepEqual(entries.map(item => item.name), ['z', 'a', 'folder'])
})

test('transport scope changes reject late pagination and cached reuse even when desktop and connection IDs match', async t => {
  const f = fixture(t), delayed = deferred(), session = fileSessionFor('same', 'same')
  f.list = () => delayed.promise
  const pending = session.directory('/home/u')
  f.scope = 'local-extension:local:pair:2'
  delayed.resolve(page([file('old')], { totalCount: 2, nextCursor: 'old-cursor' }))
  await assert.rejects(pending, /会话已结束/)
  assert.equal(f.calls.length, 1)
  assert.equal(session.directories.size, 0)
  const local = fileSessionFor('same', 'same')
  assert.equal(local === session, false)
  f.list = async () => page([file('local')])
  await local.directory('/home/u')
  f.scope = 'cloud:account:3'
  await assert.rejects(local.directory('/home/u'), /会话已结束/)
  assert.equal(f.calls.length, 2)
})

test('concurrent successful writes patch all objects without a directory read or false stale flag', async t => {
  const f = fixture(t), session = fileSessionFor('d', 'c'), one = deferred(), stats = []
  await session.directory('/home/u')
  f.stat = async path => { stats.push(path); return path.endsWith('/one') ? one.promise : file('two') }
  const first = session.reconcile('/home/u/one'), second = session.reconcile('/home/u/two')
  await Promise.resolve()
  assert.deepEqual(stats, ['/home/u/one'])
  one.resolve(file('one'))
  await Promise.all([first, second])
  assert.deepEqual(session.peek('/home/u').entries.map(entry => entry.name).sort(), ['a', 'one', 'two'])
  assert.equal(session.stalePaths.has('/home/u'), false)
  assert.equal(f.calls.length, 1)
})

test('a removed directory and descendants cannot be resurrected by an in-flight snapshot; siblings are unaffected', async t => {
  const f = fixture(t), session = fileSessionFor('d', 'c'), delayed = deferred()
  f.list = async ({ path }) => page([], { path })
  await session.directory('/home/u/dir')
  await session.directory('/home/u/dir-sibling')
  f.list = () => delayed.promise
  const pending = session.directory('/home/u/dir/child')
  session.invalidateSubtree('/home/u/dir')
  assert.equal(Boolean(session.peek('/home/u/dir')), false)
  assert.equal(Boolean(session.peek('/home/u/dir-sibling')), true)
  delayed.resolve(page([], { path: '/home/u/dir/child' }))
  await assert.rejects(pending, /快照已更新/)
  assert.equal(Boolean(session.peek('/home/u/dir/child')), false)
})

test('an uncertain write keeps the last complete snapshot stale until a post-write read finishes', async t => {
  const f = fixture(t), session = fileSessionFor('d', 'c'), delayed = deferred()
  await session.directory('/home/u')
  f.list = () => delayed.promise
  const pending = session.directory('/home/u', true)
  session.markDirectoryStale('/home/u')
  delayed.resolve(page([file('before write')]))
  await pending
  assert.equal(session.stalePaths.has('/home/u'), true)
  assert.deepEqual(session.peek('/home/u').entries.map(entry => entry.name), ['a'])
  f.list = async () => page([file('after write')])
  await session.directory('/home/u', true)
  assert.equal(session.stalePaths.has('/home/u'), false)
  assert.deepEqual(session.peek('/home/u').entries.map(entry => entry.name), ['after write'])
})
