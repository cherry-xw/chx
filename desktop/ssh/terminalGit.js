const { createHash } = require('node:crypto');
const { posix } = require('node:path');
const { DesktopError } = require('../utils/errors');
const { assertAllowedKeys } = require('../utils/schemas');

const hashPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const pageSize = 20;
const maxOutput = 2 * 1024 * 1024;
const pathspec = '--pathspec-from-file=- --pathspec-file-nul';
const prefix = 'IFS= read -r -d "" cwd || exit 2; unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_NAMESPACE GIT_PREFIX; export LC_ALL=C GIT_TERMINAL_PROMPT=0 GIT_ALLOW_PROTOCOL= GIT_NO_LAZY_FETCH=1 GIT_OPTIONAL_LOCKS=0; ';
const git = 'exec git --no-pager --no-replace-objects --literal-pathspecs -c core.fsmonitor=false -C "$cwd" ';
const commands = Object.freeze({
  root: `${git} rev-parse --show-toplevel`,
  status: `${git} status --porcelain=v2 --branch --no-ahead-behind -z --no-renames --untracked-files=all`,
  stage: `${git} -c add.ignoreErrors=false add ${pathspec}`,
  unstage: `${git} restore --staged --source=HEAD ${pathspec}`,
  unstageInitial: `${git} rm --cached --force --quiet ${pathspec}`,
  history: `IFS= read -r -d "" head && IFS= read -r -d "" skip || exit 2; ${git} log --no-notes --no-show-signature -z --format=%H%x00%aI%x00%an%x00%s%x00%B --max-count=${pageSize + 1} --skip="$skip" "$head" --`,
  commitFiles: `IFS= read -r -d "" commit || exit 2; ${git} diff-tree --root --no-commit-id -r -z --name-status --no-ext-diff --no-textconv --no-renames --ignore-submodules=none --diff-merges=first-parent "\${commit}^{commit}" --`
});

function invalid(message = 'Git 请求参数无效') { return new DesktopError(400, 'INVALID_INPUT', message); }
function changed() { return new DesktopError(409, 'GIT_SNAPSHOT_CHANGED', '仓库或改动已变化，请刷新后重试'); }
function malformed() { return new DesktopError(422, 'GIT_OUTPUT_INVALID', '无法读取完整的 Git 输出或路径编码不受支持'); }

function absolutePath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.includes('\0') ||
      value.includes('\uFFFD') || Buffer.byteLength(value) > 4096 ||
      posix.normalize(value).replace(/\/$/, '') !== value.replace(/^\/$/, '')) {
    throw invalid('Git 路径必须是规范的绝对路径');
  }
  return value;
}

function relativePath(path) {
  return typeof path === 'string' && Buffer.byteLength(path) <= 4096 && !/[\0\uFFFD]/.test(path) &&
    path.split('/').every((part) => part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git');
}

function decodeOutput(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw malformed(); }
}

function records(bytes) {
  if (!bytes.length) return [];
  const text = decodeOutput(bytes);
  if (!text.endsWith('\0')) throw malformed();
  return text.slice(0, -1).split('\0');
}

function parseStatus(bytes) {
  let head, branch;
  const byPath = new Map();
  for (const line of records(bytes)) {
    if (line.startsWith('# branch.oid ')) { head = line.slice(13); continue; }
    if (line.startsWith('# branch.head ')) { branch = line.slice(14); continue; }
    if (line.startsWith('# ')) continue;
    const ordinary = /^1 ([.MTAD]{2}) ([NS][.CMU]{3})(?: [^ ]+){5} ([\s\S]+)$/.exec(line);
    const unmerged = /^u [A-Z]{2} [NS][.CMU]{3}(?: [^ ]+){7} ([\s\S]+)$/.exec(line);
    const rawUntracked = line.startsWith('? ') ? line.slice(2) : null;
    const embedded = rawUntracked?.endsWith('/');
    const untracked = embedded ? rawUntracked.slice(0, -1) : rawUntracked;
    const path = ordinary?.[3] ?? unmerged?.[1] ?? untracked;
    if (!relativePath(path)) throw malformed();
    const entry = byPath.get(path) || { path, staged: null, unstaged: null, actionable: true };
    if (ordinary) {
      if (ordinary[1][0] !== '.') entry.staged = ordinary[1][0];
      if (ordinary[1][1] !== '.') entry.unstaged = ordinary[1][1];
      if (ordinary[2][0] === 'S') entry.actionable = false;
    } else if (unmerged) {
      entry.unstaged = '!';
      entry.actionable = false;
    } else {
      entry.unstaged = '?';
      if (embedded) entry.actionable = false;
    }
    byPath.set(path, entry);
  }
  if (!branch || (head !== '(initial)' && !hashPattern.test(head || ''))) throw malformed();
  return { branch, head: head === '(initial)' ? null : head, entries: [...byPath.values()] };
}

function parseHistory(bytes, offset) {
  const fields = records(bytes);
  const commits = [];
  if (fields.length % 5 || fields.length > (pageSize + 1) * 5) throw malformed();
  for (let i = 0; i < fields.length; i += 5) {
    const [hash, time, author, title, message] = fields.slice(i, i + 5);
    if (!hashPattern.test(hash) || !Number.isFinite(Date.parse(time))) throw malformed();
    commits.push({ hash, time, author, title, message });
  }
  return { commits: commits.slice(0, pageSize), nextOffset: commits.length > pageSize ? offset + pageSize : null };
}

function parseCommitFiles(bytes) {
  const fields = records(bytes);
  const files = [];
  if (fields.length % 2) throw malformed();
  for (let i = 0; i < fields.length; i += 2) {
    const status = fields[i], path = fields[i + 1];
    if (!/^[AMDT]$/.test(status) || !relativePath(path)) throw malformed();
    files.push({ path, status });
  }
  return { files };
}

function errorForExit(code, stderr) {
  if (code === 124 || code === 137) return new DesktopError(504, 'GIT_TIMEOUT', '远端 Git 请求超时');
  if (code === 127) return new DesktopError(422, 'GIT_UNAVAILABLE', '远端 Git 或命令运行环境不可用');
  if (/index\.lock/.test(stderr)) return new DesktopError(409, 'GIT_INDEX_LOCKED', 'Git 暂存区正在被其他进程使用，请稍后刷新');
  return new DesktopError(422, 'GIT_FAILED', '远端 Git 操作失败，请检查仓库权限和状态');
}

function runGit(conn, operation, args, timeoutMs) {
  if (!Object.hasOwn(commands, operation)) throw invalid();
  const input = Buffer.from(`${args.join('\0')}\0`);
  if (input.length > 1024 * 1024) throw new DesktopError(413, 'GIT_LIMIT', '操作范围太大，请缩小选择');
  const remoteSeconds = Math.max(1, Math.ceil(timeoutMs / 1000));
  // Only a fixed operation template and a server-owned timeout enter the shell string.
  // All cwd/pathspec/log arguments travel separately over SSH stdin.
  const command = `env -u BASH_ENV -u ENV timeout -k 1s ${remoteSeconds}s bash --noprofile --norc -c '${prefix}${commands[operation]}'`;
  return new Promise((resolve, reject) => {
    let channel, done = false, size = 0, errSize = 0, exitCode = null;
    const stdout = [], stderr = [];
    const settle = (error, result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (error) {
        try { channel?.close(); } catch { /* closed */ }
        reject(error);
      } else resolve(result);
    };
    const unavailable = () => new DesktopError(502, 'GIT_CHANNEL_FAILED', 'Git 通道已中断，请刷新后核对结果');
    const timer = setTimeout(() => settle(errorForExit(124, '')), Math.max(1000, timeoutMs) + 1500);
    timer.unref?.();
    try {
      conn.client.exec(command, { pty: false }, (error, stream) => {
        if (stream) {
          stream.on('error', () => settle(unavailable()));
          stream.stderr?.on('error', () => settle(unavailable()));
        }
        if (done) { stream?.close(); return; }
        if (error || !stream) { settle(unavailable()); return; }
        channel = stream;
        stream.on('data', (chunk) => {
          if (done) return;
          size += chunk.length;
          if (size > maxOutput) settle(new DesktopError(413, 'GIT_LIMIT', 'Git 输出超过上限'));
          else stdout.push(Buffer.from(chunk));
        });
        stream.stderr?.on('data', (chunk) => {
          if (!done && errSize < 8192) {
            const part = Buffer.from(chunk.subarray(0, 8192 - errSize));
            stderr.push(part);
            errSize += part.length;
          }
        });
        stream.on('exit', (code) => { exitCode = code; });
        stream.on('close', (code) => {
          const status = Number.isInteger(code) ? code : exitCode;
          if (!Number.isInteger(status)) { settle(unavailable()); return; }
          settle(null, { code: status, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString('utf8') });
        });
        try { stream.end(input); } catch { settle(unavailable()); }
      });
    } catch { settle(unavailable()); }
  });
}

function pathsFor(repo, action, raw) {
  assertAllowedKeys(raw, ['kind', 'path', 'paths'], 'Git 暂存范围');
  const candidates = repo.entries.filter((entry) => entry.actionable && entry[action === 'stage' ? 'unstaged' : 'staged']);
  if (raw.kind === 'group' && !('path' in raw) && !('paths' in raw)) return candidates.map((entry) => entry.path);
  if (raw.kind === 'folder' && !('paths' in raw) && relativePath(raw.path)) {
    return candidates.filter((entry) => entry.path.startsWith(`${raw.path}/`)).map((entry) => entry.path);
  }
  if (raw.kind === 'files' && !('path' in raw) && Array.isArray(raw.paths) && raw.paths.length &&
      raw.paths.length <= 1000 && raw.paths.every(relativePath)) {
    const allowed = new Set(candidates.map((entry) => entry.path));
    if (raw.paths.some((path) => !allowed.has(path))) throw changed();
    return [...new Set(raw.paths)];
  }
  throw invalid();
}

function createTerminalGit({ connectionManager, config }) {
  const busy = new WeakMap();
  const writing = new WeakSet();
  let total = 0;
  const timeout = Math.min(15_000, config.readTimeoutMs);
  async function withConnection(connectionId, owner, operation, fn) {
    const conn = connectionManager.getConnectionForOwner(connectionId, { ...owner, requireConnected: true });
    const count = busy.get(conn) || 0;
    if (count >= 4 || total >= 24 || (operation === 'index' && writing.has(conn))) {
      throw new DesktopError(429, 'GIT_BUSY', 'Git 正在处理其他请求，请稍后重试');
    }
    busy.set(conn, count + 1);
    if (operation === 'index') writing.add(conn);
    total++;
    try { return await fn(conn); }
    finally {
      busy.set(conn, (busy.get(conn) || 1) - 1);
      if (operation === 'index') writing.delete(conn);
      total--;
    }
  }

  async function run(conn, operation, args, { noRepo = false } = {}) {
    if (!['connected', 'degraded'].includes(conn.state)) throw new DesktopError(409, 'INVALID_STATE', '当前 SSH 连接不可用');
    const result = await runGit(conn, operation, args, timeout);
    if (noRepo && result.code === 128 && /^fatal: not a git repository\b/m.test(result.stderr)) return null;
    if (result.code !== 0) throw errorForExit(result.code, result.stderr);
    return result.stdout;
  }

  async function rootOf(conn, cwd) {
    const bytes = await run(conn, 'root', [cwd], { noRepo: true });
    return bytes ? absolutePath(decodeOutput(bytes).replace(/\n$/, '')) : null;
  }

  async function snapshot(conn, cwd, expectedRoot) {
    const root = await rootOf(conn, cwd);
    if (expectedRoot && root !== expectedRoot) throw changed();
    if (!root) return { repository: null };
    const bytes = await run(conn, 'status', [root]);
    const version = createHash('sha256').update(root).update('\0').update(bytes).digest('hex');
    return { repository: { root, version, ...parseStatus(bytes) } };
  }

  return (connectionId, owner, operation, raw) => withConnection(connectionId, owner, operation, async (conn) => {
    const commitFiles = operation === 'history' && raw != null && Object.hasOwn(raw, 'commit');
    const keys = operation === 'status' ? ['cwd'] : operation === 'index' ? ['cwd', 'root', 'version', 'action', 'scope']
      : commitFiles ? ['cwd', 'root', 'commit'] : ['cwd', 'root', 'head', 'offset'];
    const body = assertAllowedKeys(raw, keys, '终端 Git 请求');
    const cwd = absolutePath(body.cwd);
    if (operation === 'status') return snapshot(conn, cwd);
    const root = absolutePath(body.root);
    if (operation === 'index') {
      if (!['stage', 'unstage'].includes(body.action) || typeof body.version !== 'string' || !/^[0-9a-f]{64}$/.test(body.version)) throw invalid();
      const { repository } = await snapshot(conn, cwd, root);
      if (!repository || body.version !== repository.version) throw changed();
      const paths = pathsFor(repository, body.action, body.scope);
      if (!paths.length) throw changed();
      const command = body.action === 'stage' ? 'stage' : repository.head ? 'unstage' : 'unstageInitial';
      await run(conn, command, [root, ...paths]);
      try { return await snapshot(conn, cwd, root); }
      catch { throw new DesktopError(409, 'GIT_REFRESH_REQUIRED', '暂存操作已执行，但无法确认最新状态，请刷新'); }
    }
    if (commitFiles) {
      if (typeof body.commit !== 'string' || !hashPattern.test(body.commit)) throw invalid();
      if (await rootOf(conn, cwd) !== root) throw changed();
      return parseCommitFiles(await run(conn, 'commitFiles', [root, body.commit]));
    }
    if (operation !== 'history' || (body.head !== null && (typeof body.head !== 'string' || !hashPattern.test(body.head))) ||
        !Number.isSafeInteger(body.offset) || body.offset < 0 || body.offset > 100_000) throw invalid();
    if (await rootOf(conn, cwd) !== root) throw changed();
    return body.head ? parseHistory(await run(conn, 'history', [root, body.head, String(body.offset)]), body.offset)
      : { commits: [], nextOffset: null };
  });
}

module.exports = { createTerminalGit };
