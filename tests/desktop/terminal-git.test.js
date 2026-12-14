const assert = require('node:assert/strict');
const test = require('node:test');
const { EventEmitter } = require('node:events');
const { execFileSync, spawn } = require('node:child_process');
const { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createTerminalGit } = require('../../desktop/ssh/terminalGit');

function fixture(t) {
  const temp = mkdtempSync(join(existsSync('/tmp/opencode') ? '/tmp/opencode' : tmpdir(), 'terminal-git-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, 'repo with spaces');
  mkdirSync(root);
  const env = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: '测试用户', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: '测试用户', GIT_COMMITTER_EMAIL: 'test@example.invalid' };
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { env, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  const commands = [];
  const conn = { state: 'connected', client: { exec(command, options, callback) {
    assert.equal(options.pty, false);
    commands.push(command);
    const child = spawn('/bin/sh', ['-c', command], { cwd: temp, env });
    const channel = new EventEmitter();
    channel.stderr = child.stderr;
    channel.end = (bytes) => child.stdin.end(bytes);
    channel.close = () => child.kill();
    child.stdin.on('error', (error) => channel.emit('error', error));
    child.on('error', (error) => channel.emit('error', error));
    child.stdout.on('data', (bytes) => channel.emit('data', bytes));
    child.on('close', (code) => channel.emit('close', code));
    callback(null, channel);
  } } };
  const service = createTerminalGit({ config: { readTimeoutMs: 2000 }, connectionManager: {
    getConnectionForOwner(id, owner) {
      if (id !== 'bound' || owner.userId !== 'owner' || !owner.requireConnected) throw new Error('DENIED');
      return conn;
    }
  } });
  const api = (action, body) => service('bound', { userId: 'owner' }, action, { cwd: root, ...body });
  const status = async (cwd = root) => (await api('status', { cwd })).repository;
  const index = async (repository, action, scope, cwd = root) => (await api('index', { cwd, root, version: repository.version, action, scope })).repository;
  const file = (name, content = name) => writeFileSync(join(root, name), content);
  return { service, api, root, temp, status, index, git, file, commands };
}

test('terminal Git reads actual porcelain, scopes stage/unstage, and preserves working files', async (t) => {
  const { root, temp, file, git, status, index, commands } = fixture(t);
  assert.equal(await status(temp), null);
  mkdirSync(join(root, 'src', 'inner'), { recursive: true });
  file('src/inner/[a].txt'); file('src/inner/a.txt'); file('outside'); file('delete');
  let repo = await status(join(root, 'src'));
  assert.equal(repo.root, root);
  assert.equal(repo.head, null);
  assert.equal(repo.entries.length, 4);
  repo = await index(repo, 'stage', { kind: 'files', paths: ['src/inner/[a].txt'] });
  assert.deepEqual(repo.entries.filter(item => item.staged).map(item => item.path), ['src/inner/[a].txt']);
  repo = await index(repo, 'unstage', { kind: 'group' });
  assert.equal(repo.entries.some(item => item.staged), false);
  assert.equal(existsSync(join(root, 'src/inner/[a].txt')), true);
  git('add', '.'); git('commit', '-qm', 'starting point');
  rmSync(join(root, 'delete')); file('src/inner/[a].txt', 'first'); file('outside', 'separate');
  repo = await index(await status(), 'stage', { kind: 'folder', path: 'src' });
  assert.deepEqual(repo.entries.filter(item => item.staged).map(item => item.path), ['src/inner/[a].txt']);
  file('src/inner/[a].txt', 'second');
  repo = await status();
  assert.deepEqual(repo.entries.find(item => item.path === 'src/inner/[a].txt'),
    { path: 'src/inner/[a].txt', staged: 'M', unstaged: 'M', actionable: true });
  repo = await index(repo, 'unstage', { kind: 'folder', path: 'src' });
  assert.equal(readFileSync(join(root, 'src/inner/[a].txt'), 'utf8'), 'second');
  repo = await index(repo, 'stage', { kind: 'group' });
  assert.deepEqual(repo.entries.map(item => item.staged), ['D', 'M', 'M']);
  assert.equal(commands.some(command => command.includes(root) || command.includes('[a].txt')), false);
});

test('terminal Git binds mutations to snapshot and pages committed history from an unchanged anchor', async (t) => {
  const { root, status, index, api, git, file, service } = fixture(t);
  await assert.rejects(service('other', { userId: 'owner' }, 'status', { cwd: root }), /DENIED/);
  const empty = await status();
  assert.deepEqual(await api('history', { root, head: empty.head, offset: 0 }), { commits: [], nextOffset: null });
  file('stale');
  await assert.rejects(index(empty, 'stage', { kind: 'group' }), { code: 'GIT_SNAPSHOT_CHANGED' });
  assert.equal(git('diff', '--cached', '--name-only'), '');
  for (let i = 0; i < 22; i++) git('commit', '-q', '--allow-empty', '-m', `标题 ${i}`, '-m', `第一行 ${i}\n第二行`);
  const { head } = await status();
  const first = await api('history', { root, head, offset: 0 });
  assert.equal(first.commits.length, 20);
  assert.equal(first.commits[0].title, '标题 21');
  assert.equal(first.commits[0].author, '测试用户');
  assert.match(first.commits[0].message, /第一行 21\n第二行/);
  git('commit', '-q', '--allow-empty', '-m', 'new head');
  const second = await api('history', { root, head, offset: first.nextOffset });
  assert.deepEqual(second.commits.map(commit => commit.title), ['标题 1', '标题 0']);
  assert.equal(second.nextOffset, null);
});

test('terminal Git reads files of a single commit independently of the working tree and history pagination', async (t) => {
  const { root, temp, api, git, file, commands } = fixture(t);
  const readFiles = (commit, cwd = root) => api('history', { cwd, root, commit });
  const unusualPath = 'src/中文\t文件\n.txt';
  mkdirSync(join(root, 'src'));
  file(unusualPath, 'initial'); file('old.txt');
  git('add', '.'); git('commit', '-qm', 'initial');
  const initial = git('rev-parse', 'HEAD').trim();

  file(unusualPath, 'changed'); git('mv', 'old.txt', 'renamed.txt');
  git('add', '.'); git('commit', '-qm', 'change files');
  const changed = git('rev-parse', 'HEAD').trim();
  git('commit', '-q', '--allow-empty', '-m', 'empty');
  const empty = git('rev-parse', 'HEAD').trim();
  git('switch', '-qc', 'topic');
  file('topic.txt'); git('add', '.'); git('commit', '-qm', 'topic');
  git('switch', '-q', 'main');
  file('main.txt'); git('add', '.'); git('commit', '-qm', 'main');
  git('merge', '-q', '--no-edit', 'topic');
  const merge = git('rev-parse', 'HEAD').trim();
  file('untracked'); file(unusualPath, 'not in the commit');

  assert.deepEqual(await readFiles(initial), { files: [{ path: 'old.txt', status: 'A' }, { path: unusualPath, status: 'A' }] });
  assert.deepEqual(await readFiles(changed, join(root, 'src')), { files: [
    { path: 'old.txt', status: 'D' }, { path: 'renamed.txt', status: 'A' }, { path: unusualPath, status: 'M' }
  ] });
  assert.deepEqual(await readFiles(empty), { files: [] });
  assert.deepEqual(await readFiles(merge), { files: [{ path: 'topic.txt', status: 'A' }] });
  assert.equal(commands.some(command => command.includes(initial) || command.includes(root)), false);
  await assert.rejects(readFiles(changed, temp), { code: 'GIT_SNAPSHOT_CHANGED' });
  await assert.rejects(readFiles(git('rev-parse', 'HEAD^{tree}').trim()), { code: 'GIT_FAILED' });
  const commandCount = commands.length;
  await assert.rejects(readFiles('HEAD'), { code: 'INVALID_INPUT' });
  await assert.rejects(api('history', { root, commit: changed, head: changed, offset: 0 }), { code: 'INVALID_INPUT' });
  assert.equal(commands.length, commandCount);
});
