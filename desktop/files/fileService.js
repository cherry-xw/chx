const path = require('path').posix;
const crypto = require('crypto');
const Busboy = require('busboy');
const { nanoid } = require('nanoid');
const { DesktopError } = require('../utils/errors');
const { discoverFileLocale } = require('./fileLocale');
const {
  normalizePosixRemotePath,
  validateUploadFileName,
  validateNonNegativeDecimalString
} = require('../utils/schemas');

const S_IFMT = 0o170000;
const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;

function detectKindFromMode(mode) {
  if (typeof mode !== 'number') return 'other';
  const typeBits = mode & S_IFMT;
  if (typeBits === S_IFREG) return 'file';
  if (typeBits === S_IFDIR) return 'directory';
  if (typeBits === S_IFLNK) return 'symlink';
  return 'other';
}

function computeStatVersion({ targetIdentity, filePath, kind, size, mtime, mode }) {
  const raw = `${targetIdentity}|${filePath}|${kind}|${size ?? ''}|${mtime ?? ''}|${mode ?? ''}`;
  const hash = crypto.createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 24);
  return `stat:${hash}`;
}

function computeContentVersion({ targetIdentity, filePath, sha256 }) {
  const raw = `${targetIdentity}|${filePath}|${sha256}`;
  const hash = crypto.createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 32);
  return `sha256:${hash}`;
}

function detectImageMeta(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) return null;
  // PNG
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a &&
    buffer.length >= 24
  ) {
    const width = buffer.readUInt32BE(16);
    const height = buffer.readUInt32BE(20);
    return { mime: 'image/png', width, height };
  }
  // GIF
  if (
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38 &&
    (buffer[4] === 0x37 || buffer[4] === 0x39) &&
    buffer[5] === 0x61
  ) {
    const width = buffer.readUInt16LE(6);
    const height = buffer.readUInt16LE(8);
    return { mime: 'image/gif', width, height };
  }
  // WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP' &&
    buffer.length >= 30
  ) {
    const chunkType = buffer.subarray(12, 16).toString('ascii');
    if (chunkType === 'VP8X') {
      const width = 1 + buffer.readUIntLE(24, 3);
      const height = 1 + buffer.readUIntLE(27, 3);
      return { mime: 'image/webp', width, height };
    }
    if (chunkType === 'VP8 ') {
      const width = buffer.readUInt16LE(26) & 0x3fff;
      const height = buffer.readUInt16LE(28) & 0x3fff;
      return { mime: 'image/webp', width, height };
    }
    if (chunkType === 'VP8L') {
      const b0 = buffer[21];
      const b1 = buffer[22];
      const b2 = buffer[23];
      const b3 = buffer[24];
      const width = 1 + (((b1 & 0x3f) << 8) | b0);
      const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
      return { mime: 'image/webp', width, height };
    }
  }
  // JPEG
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = buffer[offset + 1];
      if (marker === 0xff) {
        offset += 1;
        continue;
      }
      if (marker === 0xd8 || marker === 0xd9) {
        offset += 2;
        continue;
      }
      const segLen = buffer.readUInt16BE(offset + 2);
      if (segLen < 2 || offset + 2 + segLen > buffer.length) {
        break;
      }
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        const height = buffer.readUInt16BE(offset + 5);
        const width = buffer.readUInt16BE(offset + 7);
        return { mime: 'image/jpeg', width, height };
      }
      offset += 2 + segLen;
    }
  }
  return null;
}

function decodeStrictUtf8Text(buffer) {
  let hasBom = false;
  let contentBuf = buffer;
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xef &&
    buffer[1] === 0xbb &&
    buffer[2] === 0xbf
  ) {
    hasBom = true;
    contentBuf = buffer.subarray(3);
  }

  // Reject binary NUL bytes
  if (contentBuf.includes(0x00)) {
    throw new DesktopError(
      422,
      'UNSUPPORTED_ENCODING',
      '文件包含二进制 NUL 字节，不支持作为 UTF-8 文本编辑'
    );
  }

  let text;
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    text = decoder.decode(contentBuf);
  } catch {
    throw new DesktopError(
      422,
      'UNSUPPORTED_ENCODING',
      '文件不是合法的 UTF-8 编码文本，已禁止截断或乱码保存'
    );
  }

  let crlfCount = 0;
  let lfOnlyCount = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\n') {
      if (i > 0 && text[i - 1] === '\r') {
        crlfCount += 1;
      } else {
        lfOnlyCount += 1;
      }
    }
  }

  let newline = 'lf';
  if (crlfCount > 0 && lfOnlyCount > 0) {
    newline = 'mixed';
  } else if (crlfCount > 0) {
    newline = 'crlf';
  }

  return {
    text,
    bom: hasBom,
    newline
  };
}

function encodeTextForSave({ text, bom, newline }) {
  if (typeof text !== 'string') {
    throw new DesktopError(400, 'INVALID_INPUT', 'text 必须是字符串');
  }
  if (newline !== 'lf' && newline !== 'crlf') {
    throw new DesktopError(
      422,
      'INVALID_INPUT',
      '保存时必须明确指定换行格式为 lf 或 crlf'
    );
  }
  const normalizedLf = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const finalStr = newline === 'crlf' ? normalizedLf.replace(/\n/g, '\r\n') : normalizedLf;
  const bodyBuf = Buffer.from(finalStr, 'utf8');
  if (bom) {
    return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bodyBuf]);
  }
  return bodyBuf;
}

function sftpCall(sftp, method, ...args) {
  return new Promise((resolve, reject) => {
    if (typeof sftp[method] !== 'function') {
      return reject(new Error(`SFTP method ${method} not supported`));
    }
    let settled = false;
    const done = (err, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sftp.removeListener?.('close', onClosed);
      sftp.removeListener?.('error', onClosed);
      if (err) reject(err); else resolve(result);
    };
    const onClosed = () => done(new DesktopError(502, 'CONNECTION_CLOSED', 'SFTP 通道已中断'));
    const timer = setTimeout(() => {
      done(new DesktopError(504, 'TIMEOUT', `SFTP ${method} 超时，结果需重新核对`));
      try { sftp.end?.(); } catch { /* connection may be gone */ }
    }, sftp.desktopReadTimeoutMs || 15000);
    timer.unref?.();
    sftp.once?.('close', onClosed);
    sftp.once?.('error', onClosed);
    try { sftp[method](...args, done); } catch (err) { done(err); }
  });
}

function mapSftpError(err, fallbackMsg = '远端文件操作失败') {
  if (err instanceof DesktopError) return err;
  const code = err?.code;
  const msg = String(err?.message || fallbackMsg);
  if (code === 2 || /no such file/i.test(msg)) {
    return new DesktopError(404, 'RESOURCE_NOT_FOUND', '远端文件或目录不存在');
  }
  if (code === 3 || /permission denied/i.test(msg)) {
    return new DesktopError(403, 'PERMISSION_DENIED', 'SSH 账号无权限访问该路径');
  }
  if (/no space|enospc/i.test(msg)) {
    return new DesktopError(507, 'DISK_FULL', '目标磁盘空间不足');
  }
  return new DesktopError(502, 'TARGET_IO_ERROR', msg);
}

function summarizeDeniedPaths(deniedNames) {
  const unique = [...new Set(deniedNames.filter(Boolean))];
  if (unique.length === 0) return '无权限操作';
  if (unique.length === 1) return `无权限操作：“${unique[0]}”`;
  return `“${unique[0]}”等 ${unique.length} 个文件或目录无权限操作`;
}

function createFileService({
  config,
  desktopRepo,
  taskRegistry,
  connectionManager
}) {
  // snapshotId -> { snapshotId, connectionId, path, entries, expiresAt }
  const directorySnapshots = new Map();
  // lockKey (targetIdentity|path) -> Promise chain
  const writeLocks = new Map();
  // uploadSessions: operationId -> upload state
  const uploadSessions = new Map();
  // downloadTickets: ticket -> download state
  const downloadTickets = new Map();
  const activeDownloads = new Map();

  async function withWriteLock(lockKey, fn) {
    const prev = writeLocks.get(lockKey) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => current);
    writeLocks.set(lockKey, chained);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (writeLocks.get(lockKey) === chained) {
        writeLocks.delete(lockKey);
      }
    }
  }

  function buildFileEntryDto({ conn, entryPath, name, attrs, lstatAttrs, linkTarget = null, brokenLink = false }) {
    const effectiveAttrs = attrs || lstatAttrs || {};
    const mode = typeof effectiveAttrs.mode === 'number' ? effectiveAttrs.mode : null;
    const isSymlink = lstatAttrs && detectKindFromMode(lstatAttrs.mode) === 'symlink';
    const kind = isSymlink ? 'symlink' : detectKindFromMode(mode);
    const size =
      typeof effectiveAttrs.size === 'number' ? String(effectiveAttrs.size) : null;
    const mtime =
      typeof effectiveAttrs.mtime === 'number' ? effectiveAttrs.mtime * 1000 : null;
    const uid = typeof effectiveAttrs.uid === 'number' ? effectiveAttrs.uid : null;
    const gid = typeof effectiveAttrs.gid === 'number' ? effectiveAttrs.gid : null;

    const version =
      kind === 'file'
        ? computeStatVersion({
            targetIdentity: conn.targetIdentity,
            filePath: entryPath,
            kind,
            size,
            mtime,
            mode
          })
        : null;

    return {
      name,
      path: entryPath,
      kind,
      readable: brokenLink ? false : mode !== null ? Boolean(mode & 0o444) : null,
      writable: brokenLink ? false : mode !== null ? Boolean(mode & 0o222) : null,
      size,
      mtime,
      mode,
      uid,
      gid,
      linkTarget,
      brokenLink: brokenLink || undefined,
      version,
      versionStrength: version ? 'stat' : null
    };
  }

  async function statPathInternal(conn, sftp, targetPath) {
    let lstatAttrs;
    try {
      lstatAttrs = await sftpCall(sftp, 'lstat', targetPath);
    } catch (err) {
      throw mapSftpError(err, '无法读取路径状态');
    }

    const lstatKind = detectKindFromMode(lstatAttrs.mode);
    let attrs = lstatAttrs;
    let linkTarget = null;
    let brokenLink = false;

    if (lstatKind === 'symlink') {
      try {
        linkTarget = await sftpCall(sftp, 'readlink', targetPath);
      } catch {
        linkTarget = null;
      }
      try {
        attrs = await sftpCall(sftp, 'stat', targetPath);
      } catch {
        brokenLink = true;
      }
    }

    const name = targetPath === '/' ? '/' : path.basename(targetPath);
    const entry = buildFileEntryDto({
      conn,
      entryPath: targetPath,
      name,
      attrs,
      lstatAttrs,
      linkTarget,
      brokenLink
    });
    if (lstatKind === 'symlink' && !brokenLink) {
      entry.resolvedPath = await sftpCall(sftp, 'realpath', targetPath);
      entry.targetKind = detectKindFromMode(attrs.mode);
    }
    return entry;
  }

  async function statFile(connectionId, owner, rawPath) {
    const conn = connectionManager.getConnectionForOwner(connectionId, {
      ...owner,
      requireConnected: true
    });
    const sftp = await connectionManager.ensureSftp(conn);
    const normalizedPath = normalizePosixRemotePath(rawPath);
    return statPathInternal(conn, sftp, normalizedPath);
  }

  function sortDirectoryEntries(entries, sort = 'name', order = 'asc') {
    const dirFactor = order === 'desc' ? -1 : 1;
    return [...entries].sort((a, b) => {
      const aIsDir = a.kind === 'directory' ? 0 : 1;
      const bIsDir = b.kind === 'directory' ? 0 : 1;
      if (aIsDir !== bIsDir) {
        return aIsDir - bIsDir;
      }
      let cmp = 0;
      if (sort === 'size') {
        const sa = BigInt(a.size || '0');
        const sb = BigInt(b.size || '0');
        cmp = sa < sb ? -1 : sa > sb ? 1 : 0;
      } else if (sort === 'mtime') {
        const ma = Number(a.mtime || 0);
        const mb = Number(b.mtime || 0);
        cmp = ma < mb ? -1 : ma > mb ? 1 : 0;
      } else if (sort === 'kind') {
        cmp = a.kind.localeCompare(b.kind);
      }
      if (cmp === 0) {
        cmp = a.name.localeCompare(b.name, 'zh-CN');
      }
      if (cmp === 0) {
        cmp = a.path.localeCompare(b.path);
      }
      return cmp * dirFactor;
    });
  }

  async function enumerateDirectoryBounded(conn, sftp, dirPath) {
    let handle;
    try {
      handle = await sftpCall(sftp, 'opendir', dirPath);
    } catch (err) {
      throw mapSftpError(err, '无法打开远端目录');
    }

    const entries = [];
    try {
      while (true) {
        let batch;
        try {
          // Keep dot entries so a dot-only batch cannot look like end-of-list.
          batch = await sftpCall(sftp, 'readdir', handle, { full: true });
        } catch (err) {
          if (err?.code === 1) break; // SSH_FX_EOF is normal for READDIR only.
          throw mapSftpError(err, '无法读取远端目录');
        }
        if (!batch || batch.length === 0) {
          break;
        }
        for (const item of batch) {
          const filename = String(item.filename || '');
          if (!filename || filename === '.' || filename === '..') {
            continue;
          }
          if (entries.length >= config.maxDirectoryEntries) {
            throw new DesktopError(
              413,
              'DIRECTORY_TOO_LARGE',
              `目录条目超过上限 (${config.maxDirectoryEntries})，请使用终端工具操作`
            );
          }
          const entryPath = dirPath === '/' ? `/${filename}` : `${dirPath}/${filename}`;
          const attrs = item.attrs || {};
          // ssh2 decodes names as UTF-8. A replacement character cannot be
          // safely round-tripped; never expose a writable replacement path.
          if (filename.includes('\ufffd')) {
            entries.push({ name: JSON.stringify(filename), path: '', kind: detectKindFromMode(attrs.mode),
              unsupportedName: true, readable: false, writable: false, size: null, mtime: null,
              mode: null, uid: null, gid: null, linkTarget: null, version: null, versionStrength: null });
            continue;
          }
          entries.push(
            buildFileEntryDto({
              conn,
              entryPath,
              name: filename,
              attrs,
              lstatAttrs: attrs
            })
          );
        }
      }
    } finally {
      try {
        await sftpCall(sftp, 'close', handle);
      } catch {
        // ignore close errors
      }
    }

    return entries;
  }

  async function listDirectory(
    connectionId,
    owner,
    {
      path: rawPath,
      sort = 'name',
      order = 'asc',
      hidden = '0',
      filter = '',
      cursor = null
    } = {}
  ) {
    const conn = connectionManager.getConnectionForOwner(connectionId, {
      ...owner,
      requireConnected: true
    });
    const sftp = await connectionManager.ensureSftp(conn);

    if (!['name', 'size', 'mtime', 'kind'].includes(sort)) {
      throw new DesktopError(400, 'INVALID_INPUT', '不支持的排序字段');
    }
    if (!['asc', 'desc'].includes(order)) {
      throw new DesktopError(400, 'INVALID_INPUT', '不支持的排序方向');
    }
    const showHidden = String(hidden) === '1' || hidden === true;
    const filterText = typeof filter === 'string' ? filter.trim().toLowerCase() : '';
    const targetPath = rawPath
      ? normalizePosixRemotePath(rawPath)
      : conn.homePath;
    if (!targetPath) throw new DesktopError(422, 'HOME_PATH_UNAVAILABLE', 'SFTP 无法确定 home 目录，请输入有权限访问的绝对路径');

    const now = Date.now();
    for (const [k, snap] of directorySnapshots.entries()) {
      if (snap.expiresAt <= now) {
        directorySnapshots.delete(k);
      }
    }

    let snapshot = null;
    let offset = 0;

    if (cursor) {
      let decoded;
      try {
        decoded = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8'));
      } catch {
        throw new DesktopError(400, 'INVALID_INPUT', '目录分页 cursor 无效');
      }
      snapshot = directorySnapshots.get(decoded.snapshotId);
      if (!snapshot || snapshot.expiresAt <= now || snapshot.connectionId !== conn.connectionId) {
        throw new DesktopError(410, 'SNAPSHOT_EXPIRED', '目录快照已过期，请刷新目录');
      }
      if (
        snapshot.path !== targetPath ||
        decoded.sort !== sort ||
        decoded.order !== order ||
        Boolean(decoded.hidden) !== showHidden ||
        (decoded.filter || '') !== filterText
      ) {
        throw new DesktopError(
          400,
          'INVALID_INPUT',
          '改变目录、排序或过滤条件后必须重新获取第一页'
        );
      }
      offset = Number(decoded.offset) || 0;
    } else {
      const rawEntries = await enumerateDirectoryBounded(conn, sftp, targetPath);
      const snapshotId = `snap_${nanoid(16)}`;
      snapshot = {
        snapshotId,
        connectionId: conn.connectionId,
        path: targetPath,
        entries: rawEntries,
        expiresAt: now + config.directorySnapshotTtlMs
      };
      directorySnapshots.set(snapshotId, snapshot);
    }

    let filtered = snapshot.entries;
    if (!showHidden) {
      filtered = filtered.filter((e) => !e.name.startsWith('.'));
    }
    const directoryCounts = { totalCount: filtered.length, fileCount: 0, directoryCount: 0, otherCount: 0 };
    for (const entry of filtered) {
      if (entry.kind === 'file') directoryCounts.fileCount++;
      else if (entry.kind === 'directory') directoryCounts.directoryCount++;
      else directoryCounts.otherCount++;
    }
    if (filterText) {
      filtered = filtered.filter((e) => e.name.toLowerCase().includes(filterText));
    }
    const sorted = sortDirectoryEntries(filtered, sort, order);
    const pageSize = config.directoryPageSize;
    const pageEntries = sorted.slice(offset, offset + pageSize);
    const nextOffset = offset + pageSize;
    const nextCursor =
      nextOffset < sorted.length
        ? Buffer.from(
            JSON.stringify({
              snapshotId: snapshot.snapshotId,
              sort,
              order,
              hidden: showHidden,
              filter: filterText,
              offset: nextOffset
            }),
            'utf8'
          ).toString('base64url')
        : null;

    return {
      snapshotId: snapshot.snapshotId,
      path: targetPath,
      entries: pageEntries,
      totalCount: sorted.length,
      directoryCounts,
      nextCursor,
      expiresAt: snapshot.expiresAt
    };
  }

  async function createEntry(connectionId, owner, { directory: rawDirectory, name: rawName, kind }) {
    if (!['file', 'directory'].includes(kind)) throw new DesktopError(400, 'INVALID_INPUT', '新建类型无效');
    const directory = normalizePosixRemotePath(rawDirectory);
    const name = validateUploadFileName(rawName);
    const conn = connectionManager.getConnectionForOwner(connectionId, { ...owner, requireConnected: true });
    const sftp = await connectionManager.ensureSftp(conn);
    const parent = await statPathInternal(conn, sftp, directory);
    if ((parent.targetKind || parent.kind) !== 'directory') throw new DesktopError(400, 'INVALID_INPUT', '父路径不是目录');
    let canonicalDirectory;
    try { canonicalDirectory = await sftpCall(sftp, 'realpath', directory); }
    catch (err) { throw mapSftpError(err, '无法解析父目录'); }
    const targetPath = path.join(canonicalDirectory, name);
    return withWriteLock(`${conn.targetIdentity}|${targetPath}`, async () => {
      try {
        await sftpCall(sftp, 'lstat', targetPath);
        throw new DesktopError(409, 'FILE_CONFLICT', '同名文件或文件夹已存在，不会覆盖');
      } catch (err) {
        if (err?.code !== 2) throw mapSftpError(err, '无法检查新建目标');
      }
      const operation = taskRegistry.createTask({
        ownerUserId: owner.userId, siteSessionId: owner.siteSessionId, desktopId: conn.desktopId,
        connectionId, targetIdentity: conn.targetIdentity, kind: 'file.create', state: 'committing',
        cancellable: false, result: { path: targetPath, kind }, metadata: { path: targetPath, kind }
      });
      let mutationSent = false;
      let created = false;
      let handle = null;
      try {
        if (await sftpCall(sftp, 'realpath', directory) !== canonicalDirectory) {
          throw new DesktopError(409, 'FILE_CONFLICT', '父目录位置已变化，请刷新后重试');
        }
        mutationSent = true;
        if (kind === 'directory') {
          await sftpCall(sftp, 'mkdir', targetPath, { mode: 0o777 });
        } else {
          handle = await sftpCall(sftp, 'open', targetPath, 'wx', 0o666);
        }
        created = true;
        if (handle !== null) {
          const closing = handle;
          handle = null;
          await sftpCall(sftp, 'close', closing);
        }
        const entry = await statPathInternal(conn, sftp, targetPath);
        if (entry.kind !== kind || (kind === 'file' && entry.size !== '0')) {
          throw new DesktopError(409, 'FILE_CHANGED', '新建目标已变化，请刷新核对');
        }
        return taskRegistry.updateTask(operation.operationId, { state: 'succeeded', result: { path: targetPath, kind, entry } });
      } catch (err) {
        if (handle !== null) { try { await sftpCall(sftp, 'close', handle); } catch { /* never delete a created user object */ } }
        let mapped = mapSftpError(err, '创建失败');
        if (!created && mutationSent && (err?.code === 4 || err?.code === 11)) {
          try {
            await sftpCall(sftp, 'lstat', targetPath);
            mapped = new DesktopError(409, 'FILE_CONFLICT', '同名对象已存在，不会覆盖');
          } catch { /* original SFTP failure remains authoritative */ }
        }
        const uncertain = created || (mutationSent && ![2, 3, 11].includes(err?.code) && mapped.code !== 'FILE_CONFLICT');
        const updated = taskRegistry.updateTask(operation.operationId, {
          state: uncertain ? 'unknown' : 'failed', errorCode: mapped.code, errorMessage: mapped.message,
          result: { path: targetPath, kind }
        });
        if (uncertain) return updated;
        throw mapped;
      }
    });
  }

  async function precheckTreePermissions(conn, sftp, targetPath, mode = 'delete') {
    const denied = [];
    const maxVisited = config.maxDirectoryEntries || 10000;
    let visited = 0;

    const parentDir = path.dirname(targetPath);
    if (mode === 'delete' || mode === 'cut') {
      try {
        const parentEntry = await statPathInternal(conn, sftp, parentDir);
        if (parentEntry.writable === false) {
          denied.push(path.basename(targetPath));
        }
      } catch (err) {
        if (err?.code === 'PERMISSION_DENIED' || err?.status === 403) {
          denied.push(path.basename(targetPath));
        } else {
          throw err;
        }
      }
    }

    async function walk(currPath, parentWritable) {
      visited += 1;
      if (visited > maxVisited) {
        throw new DesktopError(
          413,
          'DIRECTORY_TOO_LARGE',
          `目录包含条目超过安全检查上限 (${maxVisited})，请使用终端工具操作`
        );
      }
      let entry;
      try {
        entry = await statPathInternal(conn, sftp, currPath);
      } catch (err) {
        if (err?.code === 'PERMISSION_DENIED' || err?.status === 403) {
          denied.push(path.basename(currPath));
          return;
        }
        throw err;
      }

      if ((mode === 'delete' || mode === 'cut') && parentWritable === false) {
        denied.push(entry.name);
      }
      if (mode === 'copy' && entry.kind === 'file' && entry.readable === false) {
        denied.push(entry.name);
      }

      if (entry.kind === 'directory') {
        if (entry.readable === false || (mode === 'delete' && entry.writable === false)) {
          denied.push(entry.name);
          return;
        }
        let children = [];
        try {
          children = await enumerateDirectoryBounded(conn, sftp, currPath);
        } catch (err) {
          if (err?.code === 'PERMISSION_DENIED' || err?.status === 403) {
            denied.push(entry.name);
            return;
          }
          throw err;
        }
        for (const child of children) {
          if (child.unsupportedName || !child.path) {
            denied.push(child.name);
            continue;
          }
          await walk(child.path, entry.writable !== false);
        }
      }
    }

    await walk(targetPath, true);
    if (denied.length > 0) {
      throw new DesktopError(403, 'PERMISSION_DENIED', summarizeDeniedPaths(denied), {
        details: {
          deniedCount: denied.length,
          firstDenied: denied[0]
        }
      });
    }
  }

  async function removeTreeRecursive(conn, sftp, currPath) {
    const entry = await statPathInternal(conn, sftp, currPath);
    if (entry.kind === 'directory') {
      const children = await enumerateDirectoryBounded(conn, sftp, currPath);
      for (const child of children) {
        if (!child.path) {
          throw new DesktopError(422, 'INVALID_INPUT', `无法删除包含非法编码名称的条目: ${child.name}`);
        }
        await removeTreeRecursive(conn, sftp, child.path);
      }
      try {
        await sftpCall(sftp, 'rmdir', currPath);
      } catch (err) {
        throw mapSftpError(err, `删除目录失败: ${entry.name}`);
      }
    } else {
      try {
        await sftpCall(sftp, 'unlink', currPath);
      } catch (err) {
        throw mapSftpError(err, `删除文件失败: ${entry.name}`);
      }
    }
  }

  async function deleteEntry(connectionId, owner, { path: rawPath }) {
    const targetPath = normalizePosixRemotePath(rawPath);
    if (targetPath === '/') {
      throw new DesktopError(403, 'PERMISSION_DENIED', '禁止删除根目录');
    }
    const conn = connectionManager.getConnectionForOwner(connectionId, { ...owner, requireConnected: true });
    const sftp = await connectionManager.ensureSftp(conn);
    const entry = await statPathInternal(conn, sftp, targetPath);

    await precheckTreePermissions(conn, sftp, targetPath, 'delete');

    return withWriteLock(`${conn.targetIdentity}|${targetPath}`, async () => {
      const operation = taskRegistry.createTask({
        ownerUserId: owner.userId,
        siteSessionId: owner.siteSessionId,
        desktopId: conn.desktopId,
        connectionId,
        targetIdentity: conn.targetIdentity,
        kind: 'file.delete',
        state: 'committing',
        cancellable: false,
        result: { path: targetPath, kind: entry.kind },
        metadata: { path: targetPath, kind: entry.kind }
      });
      try {
        await removeTreeRecursive(conn, sftp, targetPath);
        return taskRegistry.updateTask(operation.operationId, {
          state: 'succeeded',
          result: { path: targetPath, kind: entry.kind }
        });
      } catch (err) {
        const mapped = mapSftpError(err, '删除失败');
        taskRegistry.updateTask(operation.operationId, {
          state: 'failed',
          errorCode: mapped.code,
          errorMessage: mapped.message,
          result: { path: targetPath, kind: entry.kind }
        });
        throw mapped;
      }
    });
  }

  async function copyFileDataBounded(sftp, srcPath, destPath, mode) {
    const srcStat = await sftpCall(sftp, 'stat', srcPath);
    const size = Number(srcStat.size || 0);
    if (size > config.maxTransferBytes) {
      throw new DesktopError(413, 'LIMIT_EXCEEDED', `文件大小超过单文件复制上限 (${config.maxTransferBytes} 字节)`);
    }
    let readHandle = null;
    let writeHandle = null;
    try {
      readHandle = await sftpCall(sftp, 'open', srcPath, 'r', 0);
      writeHandle = await sftpCall(sftp, 'open', destPath, 'wx', mode ? (mode & 0o777) : 0o644);
      let offset = 0;
      const chunkSize = 65536;
      while (offset < size) {
        const toRead = Math.min(chunkSize, size - offset);
        const buf = Buffer.allocUnsafe(toRead);
        const bytesRead = await sftpCall(sftp, 'read', readHandle, buf, 0, toRead, offset);
        if (!bytesRead || bytesRead <= 0) break;
        const slice = buf.subarray(0, bytesRead);
        await sftpCall(sftp, 'write', writeHandle, slice, 0, slice.length, offset);
        offset += bytesRead;
      }
    } finally {
      if (readHandle !== null) {
        try { await sftpCall(sftp, 'close', readHandle); } catch { /* ignore */ }
      }
      if (writeHandle !== null) {
        try { await sftpCall(sftp, 'close', writeHandle); } catch { /* ignore */ }
      }
    }
  }

  async function copyTreeRecursive(conn, sftp, srcPath, destPath) {
    const entry = await statPathInternal(conn, sftp, srcPath);
    if (entry.kind === 'directory') {
      await sftpCall(sftp, 'mkdir', destPath, { mode: entry.mode ? (entry.mode & 0o777) : 0o755 });
      const children = await enumerateDirectoryBounded(conn, sftp, srcPath);
      for (const child of children) {
        if (!child.path) {
          throw new DesktopError(422, 'INVALID_INPUT', `无法复制包含非法编码名称的条目: ${child.name}`);
        }
        await copyTreeRecursive(conn, sftp, child.path, path.join(destPath, child.name));
      }
    } else if (entry.kind === 'file') {
      await copyFileDataBounded(sftp, srcPath, destPath, entry.mode);
    } else {
      throw new DesktopError(422, 'INVALID_INPUT', `不支持复制特殊类型文件: ${entry.name}`);
    }
  }

  async function transferEntry(
    connectionId,
    owner,
    { sourcePath: rawSourcePath, targetDirectory: rawTargetDir, targetName: rawTargetName, mode = 'copy' }
  ) {
    if (mode !== 'copy' && mode !== 'cut') {
      throw new DesktopError(400, 'INVALID_INPUT', '操作模式必须是 copy 或 cut');
    }
    const sourcePath = normalizePosixRemotePath(rawSourcePath);
    if (sourcePath === '/') {
      throw new DesktopError(403, 'PERMISSION_DENIED', '禁止复制或移动根目录');
    }
    const targetDirectory = normalizePosixRemotePath(rawTargetDir);
    const conn = connectionManager.getConnectionForOwner(connectionId, { ...owner, requireConnected: true });
    const sftp = await connectionManager.ensureSftp(conn);

    const srcEntry = await statPathInternal(conn, sftp, sourcePath);
    const targetDirEntry = await statPathInternal(conn, sftp, targetDirectory);
    if ((targetDirEntry.targetKind || targetDirEntry.kind) !== 'directory') {
      throw new DesktopError(400, 'INVALID_INPUT', '粘贴目标不是目录');
    }
    if (targetDirEntry.writable === false) {
      throw new DesktopError(403, 'PERMISSION_DENIED', summarizeDeniedPaths([targetDirEntry.name]));
    }

    await precheckTreePermissions(conn, sftp, sourcePath, mode === 'cut' ? 'cut' : 'copy');

    let finalName = rawTargetName ? validateUploadFileName(rawTargetName) : srcEntry.name;
    let destPath = path.join(targetDirectory, finalName);

    if (srcEntry.kind === 'directory' && (destPath === sourcePath || destPath.startsWith(`${sourcePath}/`))) {
      throw new DesktopError(409, 'INVALID_STATE', '不能将文件夹粘贴到其自身或子目录中');
    }
    if (mode === 'cut' && destPath === sourcePath) {
      return taskRegistry.createTask({
        ownerUserId: owner.userId,
        siteSessionId: owner.siteSessionId,
        desktopId: conn.desktopId,
        connectionId,
        targetIdentity: conn.targetIdentity,
        kind: 'file.move',
        state: 'succeeded',
        cancellable: false,
        result: { sourcePath, path: destPath, kind: srcEntry.kind, entry: srcEntry },
        metadata: { sourcePath, path: destPath, mode }
      });
    }

    if (mode === 'copy' && !rawTargetName) {
      let suffix = 0;
      const ext = srcEntry.kind === 'file' ? path.extname(srcEntry.name) : '';
      const stem = ext ? srcEntry.name.slice(0, -ext.length) : srcEntry.name;
      while (true) {
        try {
          await sftpCall(sftp, 'lstat', destPath);
          suffix += 1;
          finalName = suffix === 1 ? `${stem} - 副本${ext}` : `${stem} - 副本 (${suffix})${ext}`;
          destPath = path.join(targetDirectory, finalName);
        } catch (err) {
          if (err?.code === 2) break;
          throw mapSftpError(err, '无法检查粘贴目标');
        }
      }
    } else {
      try {
        await sftpCall(sftp, 'lstat', destPath);
        throw new DesktopError(409, 'FILE_CONFLICT', '目标位置已存在同名文件或文件夹');
      } catch (err) {
        if (err instanceof DesktopError) throw err;
        if (err?.code !== 2) throw mapSftpError(err, '无法检查粘贴目标');
      }
    }

    return withWriteLock(`${conn.targetIdentity}|${destPath}`, async () => {
      const operation = taskRegistry.createTask({
        ownerUserId: owner.userId,
        siteSessionId: owner.siteSessionId,
        desktopId: conn.desktopId,
        connectionId,
        targetIdentity: conn.targetIdentity,
        kind: mode === 'cut' ? 'file.move' : 'file.copy',
        state: 'committing',
        cancellable: false,
        result: { sourcePath, path: destPath, kind: srcEntry.kind },
        metadata: { sourcePath, path: destPath, mode }
      });
      try {
        if (mode === 'cut') {
          try {
            await sftpCall(sftp, 'rename', sourcePath, destPath);
          } catch {
            await copyTreeRecursive(conn, sftp, sourcePath, destPath);
            await removeTreeRecursive(conn, sftp, sourcePath);
          }
        } else {
          await copyTreeRecursive(conn, sftp, sourcePath, destPath);
        }
        const entry = await statPathInternal(conn, sftp, destPath);
        return taskRegistry.updateTask(operation.operationId, {
          state: 'succeeded',
          result: { sourcePath, path: destPath, kind: entry.kind, entry }
        });
      } catch (err) {
        const mapped = mapSftpError(err, mode === 'cut' ? '移动失败' : '复制失败');
        taskRegistry.updateTask(operation.operationId, {
          state: 'failed',
          errorCode: mapped.code,
          errorMessage: mapped.message,
          result: { sourcePath, path: destPath, kind: srcEntry.kind }
        });
        throw mapped;
      }
    });
  }

  function parseXdgUserDirs(rawText, homePath) {
    const map = {};
    if (typeof rawText !== 'string' || !homePath) return map;
    const lines = rawText.split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const m = /^XDG_([A-Z0-9_]+)_DIR\s*=\s*"([^"]*)"/.exec(line);
      if (!m) continue;
      const key = m[1];
      let val = m[2].trim();
      if (!val) continue;
      if (val === '$HOME' || val === '${HOME}') {
        val = homePath;
      } else if (val.startsWith('$HOME/')) {
        val = path.posix.join(homePath, val.slice(6));
      } else if (val.startsWith('${HOME}/')) {
        val = path.posix.join(homePath, val.slice(8));
      } else if (!val.startsWith('/')) {
        val = path.posix.join(homePath, val);
      }
      try {
        map[key] = normalizePosixRemotePath(val);
      } catch {
        // ignore invalid path
      }
    }
    return map;
  }

  async function isExistingDirectory(conn, sftp, dirPath) {
    try {
      const entry = await statPathInternal(conn, sftp, dirPath);
      return entry && entry.kind === 'directory' && entry.readable !== false;
    } catch {
      return false;
    }
  }

  async function shortcutDirectoryStatus(conn, sftp, dirPath) {
    try {
      const entry = await statPathInternal(conn, sftp, dirPath);
      if (entry.brokenLink) return 'unknown';
      if ((entry.targetKind || entry.kind) !== 'directory') return 'missing';
      return entry.readable === false ? 'unknown' : 'available';
    } catch (err) { return err.code === 'RESOURCE_NOT_FOUND' ? 'missing' : 'unknown'; }
  }

  async function discoverShortcuts(connectionId, owner) {
    const conn = connectionManager.getConnectionForOwner(connectionId, {
      ...owner,
      requireConnected: true
    });
    const sftp = await connectionManager.ensureSftp(conn);

    let homePath = conn.homePath || null;
    let homeSource = homePath ? 'sftp-realpath' : 'fallback';
    const username = conn.username || conn.target?.username || '';

    if ((!homePath || homePath === '/') && username) {
      try {
        const passwdBuf = await readBoundedBytes(sftp, '/etc/passwd', 131072);
        const passwdText = passwdBuf.toString('utf8');
        for (const line of passwdText.split(/\r?\n/)) {
          if (!line || line.startsWith('#')) continue;
          const parts = line.split(':');
          if (parts[0] === username && parts[5] && parts[5].startsWith('/')) {
            const candidate = normalizePosixRemotePath(parts[5]);
            if (await isExistingDirectory(conn, sftp, candidate)) {
              homePath = candidate;
              homeSource = 'passwd';
              conn.homePath = candidate;
            }
            break;
          }
        }
      } catch {
        // ignore /etc/passwd read failure
      }
    }

    if ((!homePath || homePath === '/') && username) {
      const fallbackCandidate = username === 'root' ? '/root' : `/home/${username}`;
      try {
        const normalized = normalizePosixRemotePath(fallbackCandidate);
        if (await isExistingDirectory(conn, sftp, normalized)) {
          homePath = normalized;
          homeSource = 'fallback';
          conn.homePath = normalized;
        }
      } catch {
        // ignore
      }
    }

    const localePromise = discoverFileLocale(conn, homePath, async file => (await readBoundedBytes(sftp, file, 8192)).toString('utf8'));
    const directories = [];
    const missingIds = [];
    const seenPaths = new Set();
    const pushDir = (id, label, dirPath, kind) => {
      if (!dirPath || directories.some(directory => directory.id === id)) return;
      seenPaths.add(dirPath);
      directories.push({ id, label, path: dirPath, kind, availability: 'available' });
    };

    if (homePath) {
      pushDir('home', '用户目录', homePath, 'home');
    }

    let xdgMap = {}, xdgUnknown = false;
    if (homePath) {
      try {
        const xdgPath = path.posix.join(homePath, '.config/user-dirs.dirs');
        const buf = await readBoundedBytes(sftp, xdgPath, 32768);
        xdgMap = parseXdgUserDirs(buf.toString('utf8'), homePath);
      } catch (err) {
        xdgUnknown = err.code !== 'RESOURCE_NOT_FOUND';
      }
    }

    const standardDefs = [
      { id: 'desktop', label: '桌面', xdg: 'DESKTOP', names: ['Desktop', '桌面'] },
      { id: 'downloads', label: '下载', xdg: 'DOWNLOAD', names: ['Downloads', 'Download', '下载'] },
      { id: 'documents', label: '文档', xdg: 'DOCUMENTS', names: ['Documents', '文档'] },
      { id: 'pictures', label: '图片', xdg: 'PICTURES', names: ['Pictures', '图片'] },
      { id: 'music', label: '音乐', xdg: 'MUSIC', names: ['Music', '音乐'] },
      { id: 'videos', label: '视频', xdg: 'VIDEOS', names: ['Videos', '视频'] }
    ];

    let desktopPath = null;

    if (homePath) {
      for (const def of standardDefs) {
        const candidates = [];
        const xdgCandidate = xdgMap[def.xdg];
        if (xdgCandidate && xdgCandidate !== homePath) {
          candidates.push(xdgCandidate);
        }
        for (const name of def.names) {
          candidates.push(path.posix.join(homePath, name));
        }
        let found = false, unknown = xdgUnknown;
        for (const candidate of [...new Set(candidates)]) {
          const status = await shortcutDirectoryStatus(conn, sftp, candidate);
          if (status === 'unknown') unknown = true;
          if (status === 'available') {
            pushDir(def.id, def.label, candidate, 'standard');
            if (def.id === 'desktop') desktopPath = candidate;
            found = true;
            break;
          }
        }
        if (!found) {
          if (unknown) directories.push({ id: def.id, label: def.label, path: '', kind: 'standard', availability: 'unknown', reason: '目录核验失败或权限不足，请刷新重试' });
          else missingIds.push(def.id);
        }
      }

      const customDefs = [
        { id: 'docker', label: 'Docker', names: ['Docker', 'docker'] },
        { id: 'file', label: 'File', names: ['File', 'file'] }
      ];
      for (const custom of customDefs) {
        for (const name of custom.names) {
          const candidate = path.posix.join(homePath, name);
          if (seenPaths.has(candidate)) continue;
          if (await isExistingDirectory(conn, sftp, candidate)) {
            pushDir(custom.id, custom.label, candidate, 'custom');
            break;
          }
        }
      }
    }

    pushDir('root', '文件系统根目录 (/)', '/', 'root');

    if (!homePath) {
      directories.unshift({ id: 'home', label: '用户目录', path: '', kind: 'home', availability: 'unknown', reason: '无法确定用户目录' });
      for (const def of standardDefs) directories.push({ id: def.id, label: def.label, path: '', kind: 'standard', availability: 'unknown', reason: '无法确定用户目录，请输入绝对路径' });
    }
    const localeInfo = await localePromise;
    if (localeInfo.language === 'en') {
      const labels = { home: 'Home', desktop: 'Desktop', downloads: 'Downloads', documents: 'Documents', pictures: 'Pictures', music: 'Music', videos: 'Videos', root: 'File system (/)' };
      for (const directory of directories) directory.label = labels[directory.id] || directory.label;
    }

    return {
      ...localeInfo,
      missingIds,
      homePath,
      homeSource,
      desktopPath,
      directories,
      observedAt: Date.now()
    };
  }

  async function readBoundedBytes(sftp, targetPath, maxBytes) {
    let handle;
    try {
      handle = await sftpCall(sftp, 'open', targetPath, 'r', 0);
    } catch (err) {
      throw mapSftpError(err, '无法打开文件读取');
    }

    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const toRead = Math.min(65536, maxBytes + 1 - total);
        if (toRead <= 0) break;
        const buf = Buffer.allocUnsafe(toRead);
        const bytesRead = await sftpCall(sftp, 'read', handle, buf, 0, toRead, total);
        if (!bytesRead || bytesRead <= 0) {
          break;
        }
        total += bytesRead;
        if (total > maxBytes) {
          throw new DesktopError(
            413,
            'LIMIT_EXCEEDED',
            `文件大小超过在线读取上限 (${maxBytes} 字节)`
          );
        }
        chunks.push(buf.subarray(0, bytesRead));
      }
    } finally {
      try {
        await sftpCall(sftp, 'close', handle);
      } catch {
        // ignore
      }
    }

    return Buffer.concat(chunks, total);
  }

  async function readTextDocument(connectionId, owner, rawPath) {
    const conn = connectionManager.getConnectionForOwner(connectionId, {
      ...owner,
      requireConnected: true
    });
    const sftp = await connectionManager.ensureSftp(conn);
    const targetPath = normalizePosixRemotePath(rawPath);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const beforeStat = await statPathInternal(conn, sftp, targetPath);
      if (beforeStat.kind !== 'file') {
        throw new DesktopError(422, 'INVALID_INPUT', '只能将普通文件作为文本打开');
      }
      if (BigInt(beforeStat.size || '0') > BigInt(config.maxTextBytes)) {
        throw new DesktopError(
          413,
          'LIMIT_EXCEEDED',
          `文件大小超过文本查看/编辑上限 (${config.maxTextBytes} 字节)`
        );
      }

      const buffer = await readBoundedBytes(sftp, targetPath, config.maxTextBytes);
      const afterStat = await statPathInternal(conn, sftp, targetPath);

      if (beforeStat.size === afterStat.size && beforeStat.mtime === afterStat.mtime) {
        const decoded = decodeStrictUtf8Text(buffer);
        const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
        const version = computeContentVersion({
          targetIdentity: conn.targetIdentity,
          filePath: targetPath,
          sha256
        });

        return {
          path: targetPath,
          text: decoded.text,
          version,
          versionStrength: 'content-hash',
          encoding: 'utf-8',
          bom: decoded.bom,
          newline: decoded.newline,
          size: String(buffer.length),
          contentType: 'text/plain; charset=utf-8'
        };
      }
    }

    throw new DesktopError(
      409,
      'FILE_CHANGED',
      '文件在读取过程中正在被修改，请稍后重试'
    );
  }

  async function saveTextDocument(
    connectionId,
    owner,
    { path: rawPath, baseVersion, text, bom = false, newline = 'lf', createOrReplace = false }
  ) {
    const conn = connectionManager.getConnectionForOwner(connectionId, {
      ...owner,
      requireConnected: true
    });
    const sftp = await connectionManager.ensureSftp(conn);
    const targetPath = normalizePosixRemotePath(rawPath);

    if ((!createOrReplace || baseVersion !== null) && !conn.supportsPosixRename) {
      throw new DesktopError(
        409,
        'ATOMIC_REPLACE_UNAVAILABLE',
        '目标 SFTP 服务不支持 OpenSSH posix-rename 原子替换扩展，已拒绝不安全覆盖'
      );
    }

    const encodedBuffer = encodeTextForSave({ text, bom: Boolean(bom), newline });
    if (encodedBuffer.length > config.maxTextBytes) {
      throw new DesktopError(
        413,
        'LIMIT_EXCEEDED',
        `保存内容超过文本大小上限 (${config.maxTextBytes} 字节)`
      );
    }

    let lockPath;
    if (createOrReplace) {
      try {
        lockPath = await sftpCall(sftp, 'realpath', targetPath);
      } catch (err) {
        if (err?.code === 2) {
          const parentRaw = path.dirname(targetPath);
          const canonicalParent = await sftpCall(sftp, 'realpath', parentRaw);
          lockPath = path.join(canonicalParent, path.basename(targetPath));
        } else {
          throw mapSftpError(err, '无法解析目标路径');
        }
      }
    } else {
      lockPath = await sftpCall(sftp, 'realpath', targetPath);
    }
    const lockKey = `${conn.targetIdentity}|${lockPath}`;
    return withWriteLock(lockKey, async () => {
      // Resolve symlink target if targetPath is a symlink
      let canonicalTargetPath = lockPath;
      let currentStat = null;
      if (createOrReplace) {
        try {
          const initialEntry = await statPathInternal(conn, sftp, targetPath);
          if (initialEntry.kind === 'symlink') {
            try {
              canonicalTargetPath = await sftpCall(sftp, 'realpath', targetPath);
            } catch (err) {
              throw mapSftpError(err, '无法解析符号链接目标路径');
            }
          }
          currentStat = await statPathInternal(conn, sftp, canonicalTargetPath);
          if (currentStat.kind !== 'file') {
            throw new DesktopError(409, 'INVALID_STATE', '目标路径不是普通文件，无法保存');
          }
        } catch (err) {
          if (err instanceof DesktopError && err.status !== 404) throw err;
          if (!(err instanceof DesktopError) && err?.code !== 2) throw mapSftpError(err, '无法检查保存目标');
          currentStat = null;
        }
      } else {
        const initialEntry = await statPathInternal(conn, sftp, targetPath);
        if (initialEntry.kind === 'symlink') {
          try {
            canonicalTargetPath = await sftpCall(sftp, 'realpath', targetPath);
          } catch (err) {
            throw mapSftpError(err, '无法解析符号链接目标路径');
          }
        }
        if (canonicalTargetPath !== lockPath) throw new DesktopError(409, 'FILE_CONFLICT', '保存目标路径已变化');

        currentStat = await statPathInternal(conn, sftp, canonicalTargetPath);
        if (currentStat.kind !== 'file') {
          throw new DesktopError(409, 'INVALID_STATE', '目标路径不是普通文件，无法保存');
        }

      }

      if (createOrReplace && !currentStat && baseVersion !== null) {
        throw new DesktopError(409, 'FILE_CONFLICT', '预期覆盖的目标文件已不存在');
      }
      if (currentStat) {
        if (createOrReplace && baseVersion === null) {
          throw new DesktopError(409, 'FILE_CONFLICT', '目标文件已存在，请确认后覆盖');
        }
        if (canonicalTargetPath !== lockPath) throw new DesktopError(409, 'FILE_CONFLICT', '保存目标路径已变化');
        const currentBytes = await readBoundedBytes(sftp, canonicalTargetPath, config.maxTextBytes);
        const currentHash = crypto.createHash('sha256').update(currentBytes).digest('hex');
        const currentVersion = computeContentVersion({
          targetIdentity: conn.targetIdentity,
          filePath: targetPath,
          sha256: currentHash
        });

        if (baseVersion !== currentVersion) {
          throw new DesktopError(409, 'FILE_CONFLICT', '文件已被外部修改，草稿已保留', {
            details: {
              currentVersion
            }
          });
        }
      }

      const operation = taskRegistry.createTask({
        ownerUserId: owner.userId,
        siteSessionId: owner.siteSessionId,
        desktopId: conn.desktopId,
        connectionId: conn.connectionId,
        targetIdentity: conn.targetIdentity,
        kind: 'file.save',
        state: 'committing',
        cancellable: false,
        progress: {
          completedBytes: '0',
          totalBytes: String(encodedBuffer.length)
        },
        metadata: {
          path: targetPath
        }
      });

      const parentDir = path.dirname(canonicalTargetPath);
      const tempPath = path.join(parentDir, `.chery-tmp-${nanoid(24)}`);

      let tempHandle = null;
      let replaced = false;
      let created = false;
      let renameSent = false;
      try {
        tempHandle = await sftpCall(
          sftp,
          'open',
          tempPath,
          'wx',
          0o600
        );
        created = true;
        desktopRepo.registerTemporaryFile({ operationId: operation.operationId, ownerUserId: owner.userId,
          targetIdentity: conn.targetIdentity, remoteTempPath: tempPath, expectedOwner: conn.username });

        let offset = 0;
        while (offset < encodedBuffer.length) {
          const chunk = encodedBuffer.subarray(
            offset,
            Math.min(offset + 65536, encodedBuffer.length)
          );
          await sftpCall(sftp, 'write', tempHandle, chunk, 0, chunk.length, offset);
          offset += chunk.length;
        }

        await sftpCall(sftp, 'close', tempHandle);
        tempHandle = null;

        // Verify temp file bytes & hash before atomic rename
        const tempVerifyBytes = await readBoundedBytes(sftp, tempPath, config.maxTextBytes);
        const expectedHash = crypto.createHash('sha256').update(encodedBuffer).digest('hex');
        const tempHash = crypto.createHash('sha256').update(tempVerifyBytes).digest('hex');
        if (tempHash !== expectedHash) {
          throw new DesktopError(502, 'TARGET_IO_ERROR', '临时文件写入校验不一致，已中止提交');
        }

        if (currentStat) {
          const tempAttrs = await sftpCall(sftp, 'stat', tempPath);
          if (currentStat.uid !== null && currentStat.gid !== null &&
            (tempAttrs.uid !== currentStat.uid || tempAttrs.gid !== currentStat.gid)) {
            try { await sftpCall(sftp, 'chown', tempPath, currentStat.uid, currentStat.gid); }
            catch { throw new DesktopError(403, 'PERMISSION_DENIED', '无法保留目标文件 owner/group，已中止替换'); }
          }
          if (currentStat.mode !== null) {
            try {
              await sftpCall(sftp, 'chmod', tempPath, currentStat.mode & 0o7777);
            } catch {
              throw new DesktopError(
                403,
                'PERMISSION_DENIED',
                '无法保留目标文件权限属性，已中止替换'
              );
            }
          }
        }

        if (currentStat) {
          // Recheck target version & symlink stability right before atomic rename
          {
            const latestReal = await sftpCall(sftp, 'realpath', targetPath);
            if (latestReal !== canonicalTargetPath) {
              throw new DesktopError(409, 'FILE_CONFLICT', '符号链接目标在保存期间发生变化');
            }
          }
          const latestStat = await statPathInternal(conn, sftp, canonicalTargetPath);
          if (latestStat.kind !== 'file' || latestStat.mode !== currentStat.mode || latestStat.uid !== currentStat.uid || latestStat.gid !== currentStat.gid) {
            throw new DesktopError(409, 'FILE_CONFLICT', '文件类型或权限属性在保存期间发生变化');
          }
          const preCommitBytes = await readBoundedBytes(
            sftp,
            canonicalTargetPath,
            config.maxTextBytes
          );
          const preCommitHash = crypto.createHash('sha256').update(preCommitBytes).digest('hex');
          const preCommitVersion = computeContentVersion({
            targetIdentity: conn.targetIdentity,
            filePath: targetPath,
            sha256: preCommitHash
          });
          if (preCommitVersion !== baseVersion) {
            throw new DesktopError(409, 'FILE_CONFLICT', '文件在保存提交前被修改，草稿已保留', {
              details: { currentVersion: preCommitVersion }
            });
          }
        } else {
          const latestParent = await sftpCall(sftp, 'realpath', path.dirname(targetPath));
          if (latestParent !== path.dirname(canonicalTargetPath)) {
            throw new DesktopError(409, 'FILE_CONFLICT', '保存目录在提交前发生变化');
          }
        }

        if (!['connected', 'degraded'].includes(conn.state)) throw new DesktopError(409, 'CONNECTION_CLOSED', '保存前连接已断开');
        renameSent = true;
        await sftpCall(sftp, currentStat ? 'ext_openssh_rename' : 'rename', tempPath, canonicalTargetPath);
        replaced = true;
        desktopRepo.markTemporaryFileCleaned({
          operationId: operation.operationId,
          remoteTempPath: tempPath,
          state: 'committed'
        });

        // Read back after replacement
        const postCommitBytes = await readBoundedBytes(
          sftp,
          canonicalTargetPath,
          config.maxTextBytes
        );
        const postCommitHash = crypto.createHash('sha256').update(postCommitBytes).digest('hex');
        if (postCommitHash !== expectedHash || !['connected', 'degraded'].includes(conn.state)) {
          return taskRegistry.updateTask(operation.operationId, {
            state: 'unknown',
            errorCode: 'VERIFY_MISMATCH',
            errorMessage: '原子替换已完成但回读内容不一致，请重新读取核对'
          });
        }

        const newVersion = computeContentVersion({
          targetIdentity: conn.targetIdentity,
          filePath: targetPath,
          sha256: postCommitHash
        });

        let savedEntry = null;
        try {
          savedEntry = await statPathInternal(conn, sftp, targetPath);
        } catch {
          // ignore
        }

        return taskRegistry.updateTask(operation.operationId, {
          state: 'succeeded',
          progress: {
            completedBytes: String(encodedBuffer.length),
            totalBytes: String(encodedBuffer.length)
          },
          result: {
            path: targetPath,
            newVersion,
            versionStrength: 'content-hash',
            size: String(encodedBuffer.length),
            entry: savedEntry
          }
        });
      } catch (err) {
        if (tempHandle !== null) {
          try {
            await sftpCall(sftp, 'close', tempHandle);
          } catch {
            // ignore
          }
        }

        if (replaced || (renameSent && !Number.isInteger(err?.code))) {
          return taskRegistry.updateTask(operation.operationId, {
            state: 'unknown',
            errorCode: 'READBACK_FAILED',
            errorMessage: '文件替换已执行，但回读确认失败，请重新打开核对'
          });
        }

        let cleanupPending = false;
        try {
          if (!created) throw new Error('temporary file was not created');
          await sftpCall(sftp, 'unlink', tempPath);
          desktopRepo.markTemporaryFileCleaned({
            operationId: operation.operationId,
            remoteTempPath: tempPath,
            state: 'cleaned'
          });
        } catch {
          cleanupPending = created;
        }

        const mapped = mapSftpError(err, '保存文件失败');
        taskRegistry.updateTask(operation.operationId, {
          state: 'failed',
          cleanupPending,
          errorCode: mapped.code,
          errorMessage: mapped.message
        });
        throw mapped;
      }
    });
  }

  async function previewFile(connectionId, owner, { path: rawPath, kind }) {
    if (kind !== 'image') {
      throw new DesktopError(400, 'INVALID_INPUT', '目前仅支持 image 预览类型');
    }
    const conn = connectionManager.getConnectionForOwner(connectionId, {
      ...owner,
      requireConnected: true
    });
    const sftp = await connectionManager.ensureSftp(conn);
    const targetPath = normalizePosixRemotePath(rawPath);

    const stat = await statPathInternal(conn, sftp, targetPath);
    if (stat.kind !== 'file') {
      throw new DesktopError(422, 'INVALID_INPUT', '只能预览普通文件');
    }
    if (BigInt(stat.size || '0') > BigInt(config.maxImageBytes)) {
      throw new DesktopError(
        413,
        'LIMIT_EXCEEDED',
        `图片大小超过在线预览上限 (${config.maxImageBytes} 字节)`
      );
    }

    const buffer = await readBoundedBytes(sftp, targetPath, config.maxImageBytes);
    const imageMeta = detectImageMeta(buffer);
    if (!imageMeta || !imageMeta.width || !imageMeta.height) {
      throw new DesktopError(
        422,
        'UNSUPPORTED_IMAGE_FORMAT',
        '无法可靠识别图片格式或像素尺寸，请下载查看'
      );
    }
    if (imageMeta.width * imageMeta.height > config.maxImagePixels) {
      throw new DesktopError(
        413,
        'LIMIT_EXCEEDED',
        `图片像素 (${imageMeta.width}x${imageMeta.height}) 超过安全预览上限`
      );
    }

    return {
      buffer,
      mime: imageMeta.mime,
      width: imageMeta.width,
      height: imageMeta.height
    };
  }

  // ==================== Uploads ====================

  function getActiveTransfersForConnection(connectionId) {
    let count = 0;
    for (const s of uploadSessions.values()) {
      if (s.connectionId === connectionId && !s.finished) {
        count += 1;
      }
    }
    for (const d of activeDownloads.values()) {
      if (d.connectionId === connectionId && !d.cancelled) {
        count += 1;
      }
    }
    return count;
  }

  function createUpload(connectionId, owner, params) {
    return withWriteLock(`transfer-init:${connectionId}`, () => createUploadInternal(connectionId, owner, params));
  }

  async function createUploadInternal(
    connectionId,
    owner,
    { directory: rawDir, name: rawName, size: rawSize, conflict = 'reject', expectedVersion }
  ) {
    const conn = connectionManager.getConnectionForOwner(connectionId, {
      ...owner,
      requireConnected: true
    });
    const sftp = await connectionManager.ensureSftp(conn);

    if (getActiveTransfersForConnection(connectionId) >= config.activeTransfersPerConnection) {
      throw new DesktopError(
        429,
        'LIMIT_EXCEEDED',
        `当前连接并发传输任务已达上限 (${config.activeTransfersPerConnection})`
      );
    }

    const directory = normalizePosixRemotePath(rawDir);
    const name = validateUploadFileName(rawName);
    const sizeStr = validateNonNegativeDecimalString(String(rawSize ?? ''), 'size');
    const totalBytes = Number(sizeStr);
    if (!Number.isSafeInteger(totalBytes) || totalBytes > config.maxTransferBytes) {
      throw new DesktopError(
        413,
        'LIMIT_EXCEEDED',
        `文件大小超过单文件传输上限 (${config.maxTransferBytes} 字节)`
      );
    }
    if (conflict !== 'reject' && conflict !== 'replace') {
      throw new DesktopError(400, 'INVALID_INPUT', 'conflict 策略必须是 reject 或 replace');
    }

    const dirStat = await statPathInternal(conn, sftp, directory);
    if (dirStat.kind !== 'directory') {
      throw new DesktopError(400, 'INVALID_INPUT', '上传目标路径不是目录');
    }

    const targetPath = directory === '/' ? `/${name}` : `${directory}/${name}`;
    const canonicalDirectory = await sftpCall(sftp, 'realpath', directory);
    const lockPath = path.join(canonicalDirectory, name);
    let existingEntry = null;
    try {
      existingEntry = await statPathInternal(conn, sftp, targetPath);
    } catch (err) {
      if (err.status !== 404) {
        throw err;
      }
    }

    if (existingEntry) {
      if (conflict === 'reject') {
        throw new DesktopError(409, 'FILE_CONFLICT', '目标目录已存在同名文件', {
          details: {
            existingVersion: existingEntry.version,
            path: targetPath
          }
        });
      }
      if (existingEntry.kind !== 'file') {
        throw new DesktopError(409, 'INVALID_STATE', '同名目标是目录或特殊文件，无法覆盖');
      }
      if (!expectedVersion || expectedVersion !== existingEntry.version) {
        throw new DesktopError(
          409,
          'FILE_CONFLICT',
          '覆盖上传必须绑定最新观察到的目标文件版本',
          {
            details: {
              currentVersion: existingEntry.version
            }
          }
        );
      }
      if (!conn.supportsPosixRename) {
        throw new DesktopError(
          409,
          'ATOMIC_REPLACE_UNAVAILABLE',
          '目标 SFTP 不支持原子替换，拒绝覆盖已有文件'
        );
      }
    } else if (conflict === 'replace' && expectedVersion) {
      throw new DesktopError(409, 'FILE_CONFLICT', '预期覆盖的目标文件已不存在');
    }

    const tempPath = path.join(canonicalDirectory, `.chery-upload-${nanoid(24)}`);
    const operation = taskRegistry.createTask({
      ownerUserId: owner.userId,
      siteSessionId: owner.siteSessionId,
      desktopId: conn.desktopId,
      connectionId: conn.connectionId,
      targetIdentity: conn.targetIdentity,
      kind: 'file.upload',
      state: 'transferring',
      cancellable: true,
      progress: {
        completedBytes: '0',
        totalBytes: sizeStr
      },
      metadata: {
        directory,
        name,
        path: targetPath,
        conflict
      }
    });

    let tempHandle = null;
    try {
      // Register synchronously after exclusive creation, even if SSH closed
      // while open was pending. Never register somebody else's EEXIST path.
      tempHandle = await sftpCall(sftp, 'open', tempPath, 'wx', 0o600);
      desktopRepo.registerTemporaryFile({
      operationId: operation.operationId,
      ownerUserId: owner.userId,
      targetIdentity: conn.targetIdentity,
      remoteTempPath: tempPath,
      expectedOwner: conn.username
      });
      if (!['connected', 'degraded'].includes(conn.state)) throw new DesktopError(409, 'CONNECTION_CLOSED', '创建上传时 SSH 已断开');
    } catch (err) {
      let cleanupPending = tempHandle !== null;
      if (tempHandle !== null) {
        try { await sftpCall(sftp, 'close', tempHandle); } catch { /* connection may be gone */ }
        try {
          await sftpCall(sftp, 'unlink', tempPath);
          desktopRepo.markTemporaryFileCleaned({ operationId: operation.operationId, remoteTempPath: tempPath });
          cleanupPending = false;
        } catch { /* retry on same-target reconnect */ }
      }
      const mapped = mapSftpError(err, '无法创建上传临时文件');
      taskRegistry.updateTask(operation.operationId, { state: 'failed', cancellable: false, cleanupPending, errorCode: mapped.code, errorMessage: mapped.message });
      throw mapped;
    }

    const session = {
      operationId: operation.operationId,
      ownerUserId: owner.userId,
      siteSessionId: owner.siteSessionId,
      desktopId: conn.desktopId,
      connectionId: conn.connectionId,
      conn,
      sftp,
      directory,
      name,
      targetPath,
      lockPath,
      canonicalDirectory,
      tempPath,
      tempHandle,
      totalBytes,
      receivedBytes: 0,
      conflict,
      expectedVersion: expectedVersion || null,
      hasher: crypto.createHash('sha256'),
      lastChunkAck: null, // { offset, length, sha256, nextOffset }
      busyWriting: false,
      committing: false,
      finished: false,
      idleTimer: null
    };

    const resetIdleTimer = () => {
      if (session.idleTimer) {
        clearTimeout(session.idleTimer);
      }
      session.idleTimer = setTimeout(() => {
        if (!session.finished && !session.committing) {
          abortUploadSession(session, 'TIMEOUT', '上传分块空闲超时', 'failed');
        }
      }, config.transferIdleMs);
      if (typeof session.idleTimer.unref === 'function') {
        session.idleTimer.unref();
      }
    };

    session.resetIdleTimer = resetIdleTimer;
    resetIdleTimer();
    uploadSessions.set(operation.operationId, session);

    taskRegistry.registerRuntimeHandler(operation.operationId, {
      cancel: async () => {
        if (session.committing) throw new DesktopError(409, 'INVALID_STATE', '文件正在核验或提交，不能取消');
        await abortUploadSession(session, 'CANCELLED', '用户取消了上传任务', 'cancelled');
      },
      onDisconnect: () => {
        session.finished = true;
        if (session.idleTimer) clearTimeout(session.idleTimer);
        uploadSessions.delete(session.operationId);
      }
    });

    return {
      operation,
      chunkBytes: config.transferChunkBytes,
      nextOffset: '0'
    };
  }

  async function abortUploadSession(session, errorCode, errorMessage, targetState = 'failed') {
    if (session.finished) return;
    session.finished = true;
    session.abortParsing?.();
    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }
    uploadSessions.delete(session.operationId);

    if (session.tempHandle !== null) {
      const h = session.tempHandle;
      session.tempHandle = null;
      try {
        await sftpCall(session.sftp, 'close', h);
      } catch {
        // ignore
      }
    }

    let cleanupPending = false;
    try {
      await sftpCall(session.sftp, 'unlink', session.tempPath);
      desktopRepo.markTemporaryFileCleaned({
        operationId: session.operationId,
        remoteTempPath: session.tempPath,
        state: 'cleaned'
      });
    } catch {
      cleanupPending = true;
    }

    taskRegistry.updateTask(session.operationId, {
      state: targetState,
      cancellable: false,
      cleanupPending,
      errorCode,
      errorMessage
    });
  }

  function parseSingleChunkMultipart(req, maxChunkBytes, session) {
    return new Promise((resolve, reject) => {
      let busboy;
      try {
        busboy = Busboy({
          headers: req.headers,
          limits: {
            fields: 2,
            fieldSize: 256,
            files: 1,
            fileSize: maxChunkBytes,
            // Busboy emits partsLimit as soon as this count is reached.
            parts: 4
          }
        });
      } catch {
        return reject(new DesktopError(400, 'INVALID_INPUT', '无效的 multipart/form-data 请求头'));
      }

      const fields = {};
      let settled = false;
      let totalRequestBytes = 0;
      const cleanup = () => {
        req.removeListener('aborted', onAborted);
        req.removeListener('error', onAborted);
        req.removeListener('data', onBytes);
        session.abortParsing = null;
      };
      const fail = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        req.unpipe?.(busboy);
        req.pause?.();
        // Busboy callbacks may still be on its parser stack.
        process.nextTick(() => busboy.destroy());
        reject(err);
      };
      const onAborted = () => fail(new DesktopError(400, 'CLIENT_ABORTED', '上传请求已中断'));
      const onBytes = (bytes) => {
        totalRequestBytes += bytes.length;
        if (totalRequestBytes > maxChunkBytes + 16384) fail(new DesktopError(413, 'LIMIT_EXCEEDED', '上传请求超过分块及表单开销上限'));
      };
      session.abortParsing = () => fail(new DesktopError(409, 'INVALID_STATE', '上传任务已取消或中断'));
      let fileBuffer = null;
      let fileTruncated = false;
      let fileCount = 0;

      busboy.on('field', (name, val, info) => {
        if (info.valueTruncated || info.nameTruncated) {
          return fail(new DesktopError(413, 'LIMIT_EXCEEDED', `字段 ${name} 超出长度限制`));
        }
        if (name !== 'offset' && name !== 'sha256') {
          return fail(new DesktopError(400, 'INVALID_INPUT', `未知表单字段: ${name}`));
        }
        if (Object.hasOwn(fields, name)) return fail(new DesktopError(400, 'INVALID_INPUT', '表单字段不允许重复'));
        fields[name] = val;
      });

      busboy.on('file', (name, stream) => {
        stream.on('error', () => fail(new DesktopError(400, 'INVALID_INPUT', '分块数据流中断')));
        fileCount += 1;
        if (name !== 'chunk' || fileCount > 1) {
          stream.resume();
          return fail(
            new DesktopError(400, 'INVALID_INPUT', '仅允许单个名为 chunk 的文件分块')
          );
        }
        const chunks = [];
        let total = 0;
        stream.on('data', (d) => {
          if (settled) return;
          total += d.length;
          chunks.push(d);
        });
        stream.on('limit', () => {
          fileTruncated = true;
          fail(new DesktopError(413, 'LIMIT_EXCEEDED', '单块大小超过上限'));
        });
        stream.on('end', () => {
          fileBuffer = Buffer.concat(chunks, total);
        });
      });

      busboy.on('partsLimit', () => {
        fail(new DesktopError(413, 'LIMIT_EXCEEDED', 'multipart 部分数量超出限制'));
      });
      busboy.on('filesLimit', () => {
        fail(new DesktopError(400, 'INVALID_INPUT', '单次请求只能上传一个分块'));
      });
      busboy.on('fieldsLimit', () => {
        fail(new DesktopError(400, 'INVALID_INPUT', '表单字段数量超出限制'));
      });
      busboy.on('error', (err) => {
        fail(new DesktopError(400, 'INVALID_INPUT', err?.message || 'multipart 解析失败'));
      });
      const onDone = () => {
        if (settled) return;
        if (fileTruncated) {
          return fail(
            new DesktopError(
              413,
              'LIMIT_EXCEEDED',
              `单块大小超过上限 (${maxChunkBytes} 字节)`
            )
          );
        }
        if (!fileBuffer) {
          return fail(new DesktopError(400, 'INVALID_INPUT', '缺少 chunk 文件分块数据'));
        }
        settled = true;
        cleanup();
        resolve({
          offsetStr: fields.offset,
          sha256: fields.sha256,
          chunk: fileBuffer
        });
      };
      req.once('aborted', onAborted);
      req.once('error', onAborted);
      req.on('data', onBytes);
      busboy.once('close', onDone);

      if (Buffer.isBuffer(req._rawMultipartBuffer)) {
        process.nextTick(() => {
          onBytes(req._rawMultipartBuffer);
          if (!settled) busboy.end(req._rawMultipartBuffer);
        });
      } else {
        req.pipe(busboy);
      }
    });
  }

  async function uploadChunk(operationId, owner, req) {
    const session = uploadSessions.get(operationId);
    if (
      !session ||
      session.ownerUserId !== owner.userId ||
      session.siteSessionId !== owner.siteSessionId ||
      (owner.desktopId && session.desktopId !== owner.desktopId)
    ) {
      throw new DesktopError(404, 'RESOURCE_NOT_FOUND', '上传任务不存在或已结束');
    }
    if (session.finished || session.committing) {
      throw new DesktopError(409, 'INVALID_STATE', '上传任务当前不在可接收分块状态');
    }
    if (session.busyWriting) {
      throw new DesktopError(409, 'RESOURCE_BUSY', '上一分块仍在写入，请按序提交');
    }

    session.busyWriting = true;
    try {
    session.resetIdleTimer();
    const { offsetStr, sha256, chunk } = await parseSingleChunkMultipart(
      req,
      config.transferChunkBytes,
      session
    );
    if (session.finished) throw new DesktopError(409, 'INVALID_STATE', '上传任务已取消或中断');

    validateNonNegativeDecimalString(String(offsetStr ?? ''), 'offset');
    const offset = Number(offsetStr);
    if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256)) {
      throw new DesktopError(400, 'INVALID_INPUT', 'sha256 必须是 64 位十六进制摘要');
    }
    const normalizedSha = sha256.toLowerCase();
    const actualSha = crypto.createHash('sha256').update(chunk).digest('hex');
    if (actualSha !== normalizedSha) {
      throw new DesktopError(422, 'CHECKSUM_MISMATCH', '分块 SHA-256 校验不一致');
    }

    // Idempotent retry of the exact last chunk
    if (
      session.lastChunkAck &&
      session.lastChunkAck.offset === offset &&
      session.lastChunkAck.length === chunk.length
    ) {
      if (session.lastChunkAck.sha256 !== normalizedSha) {
        throw new DesktopError(
          409,
          'IDEMPOTENCY_CONFLICT',
          '相同 offset 重试分块的 SHA-256 与已接收分块不一致'
        );
      }
      return {
        nextOffset: String(session.receivedBytes),
        receivedBytes: String(session.receivedBytes)
      };
    }

    if (offset !== session.receivedBytes) {
      throw new DesktopError(
        409,
        'OFFSET_MISMATCH',
        `分块 offset 不连续，期望 ${session.receivedBytes}，收到 ${offset}`,
        {
          details: {
            nextOffset: String(session.receivedBytes)
          }
        }
      );
    }

    if (session.receivedBytes + chunk.length > session.totalBytes) {
      throw new DesktopError(413, 'LIMIT_EXCEEDED', '累计上传字节超出声明的文件总大小');
    }

    try {
      let written = 0;
      while (written < chunk.length) {
        const sub = chunk.subarray(written, Math.min(written + 65536, chunk.length));
        await sftpCall(session.sftp, 'write',
            session.tempHandle,
            sub,
            0,
            sub.length,
            offset + written
          );
        if (session.finished) throw new DesktopError(409, 'INVALID_STATE', '上传任务已取消或中断');
        written += sub.length;
      }

      session.hasher.update(chunk);
      session.receivedBytes += chunk.length;
      session.lastChunkAck = {
        offset,
        length: chunk.length,
        sha256: normalizedSha,
        nextOffset: session.receivedBytes
      };
      session.resetIdleTimer();

      taskRegistry.updateTask(session.operationId, {
        state: 'transferring',
        progress: {
          completedBytes: String(session.receivedBytes),
          totalBytes: String(session.totalBytes)
        }
      });

      return {
        nextOffset: String(session.receivedBytes),
        receivedBytes: String(session.receivedBytes)
      };
    } catch (err) {
      const mapped = mapSftpError(err, '写入远端临时文件失败');
      await abortUploadSession(session, mapped.code, mapped.message, 'failed');
      throw mapped;
    }
    } finally {
      session.busyWriting = false;
    }
  }

  function completeUpload(operationId, owner, params) {
    const session = uploadSessions.get(operationId);
    if (!session) return completeUploadInternal(operationId, owner, params);
    return withWriteLock(`${session.conn.targetIdentity}|${session.lockPath}`, () => completeUploadInternal(operationId, owner, params));
  }

  async function completeUploadInternal(operationId, owner, { size: rawSize, sha256 }) {
    const session = uploadSessions.get(operationId);
    if (
      !session ||
      session.ownerUserId !== owner.userId ||
      session.siteSessionId !== owner.siteSessionId ||
      (owner.desktopId && session.desktopId !== owner.desktopId)
    ) {
      const existingRaw = desktopRepo.getOperationRaw(operationId);
      if (existingRaw && existingRaw.owner_user_id === owner.userId && existingRaw.site_session_id === owner.siteSessionId &&
          (!owner.desktopId || existingRaw.desktop_id === owner.desktopId) && existingRaw.kind === 'file.upload') {
        return existingRaw.dto;
      }
      throw new DesktopError(404, 'RESOURCE_NOT_FOUND', '上传任务不存在');
    }

    if (session.finished || session.committing || session.busyWriting) {
      throw new DesktopError(409, 'RESOURCE_BUSY', '上传已结束、正在接收分块或正在提交，请查询任务状态');
    }

    validateNonNegativeDecimalString(String(rawSize ?? ''), 'size');
    const declaredSize = Number(rawSize);
    if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256)) {
      throw new DesktopError(400, 'INVALID_INPUT', 'sha256 必须是 64 位十六进制摘要');
    }

    if (declaredSize !== session.totalBytes || session.receivedBytes !== session.totalBytes) {
      throw new DesktopError(
        409,
        'INCOMPLETE_UPLOAD',
        `上传字节尚未收齐 (${session.receivedBytes}/${session.totalBytes})`
      );
    }

    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }

    session.committing = true;
    taskRegistry.updateTask(session.operationId, {
      state: 'verifying',
      cancellable: false
    });

    let committed = false;
    let renameSent = false;
    try {
      const h = session.tempHandle;
      session.tempHandle = null;
      if (h !== null) {
        await sftpCall(session.sftp, 'close', h);
      }

      const finalDigest = session.hasher.digest('hex');
      if (finalDigest !== sha256.toLowerCase()) {
        throw new DesktopError(422, 'CHECKSUM_MISMATCH', '整体文件 SHA-256 与声明不一致');
      }

      const tempStat = await statPathInternal(session.conn, session.sftp, session.tempPath);
      if (Number(tempStat.size) !== session.totalBytes) {
        throw new DesktopError(502, 'TARGET_IO_ERROR', '远端临时文件长度核验不匹配');
      }
      if (session.finished) throw new DesktopError(409, 'CONNECTION_CLOSED', '上传已中断');

      taskRegistry.updateTask(session.operationId, {
        state: 'committing',
        cancellable: false
      });

      // Verify target conflict condition right before commit
      let currentTarget = null;
      try {
        currentTarget = await statPathInternal(session.conn, session.sftp, session.targetPath);
      } catch (err) {
        if (err.status !== 404) throw err;
      }
      if (await sftpCall(session.sftp, 'realpath', session.directory) !== session.canonicalDirectory) throw new DesktopError(409, 'FILE_CONFLICT', '上传目录路径已变化');
      if (session.finished || !['connected', 'degraded'].includes(session.conn.state)) throw new DesktopError(409, 'CONNECTION_CLOSED', '提交前连接已断开');

      if (session.conflict === 'replace') {
        if (!currentTarget || currentTarget.version !== session.expectedVersion) {
          throw new DesktopError(
            409,
            'FILE_CONFLICT',
            '目标文件在上传期间已发生变化，已中止覆盖',
            {
              details: {
                currentVersion: currentTarget ? currentTarget.version : null
              }
            }
          );
        }
        renameSent = true;
        await sftpCall(
          session.sftp,
          'ext_openssh_rename',
          session.tempPath,
          session.lockPath
        );
      } else {
        if (currentTarget) {
          throw new DesktopError(409, 'FILE_CONFLICT', '目标路径已存在同名文件，无法提交');
        }
        // Standard SFTP v3 rename fails if destination exists on OpenSSH
        renameSent = true;
        await sftpCall(session.sftp, 'rename', session.tempPath, session.lockPath);
      }

      committed = true;

      desktopRepo.markTemporaryFileCleaned({
        operationId: session.operationId,
        remoteTempPath: session.tempPath,
        state: 'committed'
      });

      const finalStat = await statPathInternal(session.conn, session.sftp, session.targetPath);
      if (await sftpCall(session.sftp, 'realpath', session.directory) !== session.canonicalDirectory) throw new DesktopError(409, 'READBACK_FAILED', '提交后上传目录路径已变化，请重新核对');
      if (session.finished || finalStat.kind !== 'file' || Number(finalStat.size) !== session.totalBytes || !['connected', 'degraded'].includes(session.conn.state)) {
        throw new DesktopError(502, 'READBACK_FAILED', '提交后文件类型或大小已变化');
      }
      session.finished = true;
      uploadSessions.delete(session.operationId);

      return taskRegistry.updateTask(session.operationId, {
        state: 'succeeded',
        cancellable: false,
        progress: {
          completedBytes: String(session.totalBytes),
          totalBytes: String(session.totalBytes)
        },
        result: {
          path: session.targetPath,
          size: String(session.totalBytes),
          sha256: finalDigest,
          version: finalStat.version,
          versionStrength: 'stat'
        }
      });
    } catch (err) {
      if (committed || (renameSent && !Number.isInteger(err?.code))) {
        session.finished = true;
        uploadSessions.delete(session.operationId);
        return taskRegistry.updateTask(session.operationId, { state: 'unknown', cancellable: false,
          errorCode: 'READBACK_FAILED', errorMessage: '文件提交已执行，但回读未确认，请重新读取目标，不要直接重传。' });
      }
      const mapped = mapSftpError(err, '提交上传文件失败');
      await abortUploadSession(session, mapped.code, mapped.message, 'failed');
      throw mapped;
    }
  }

  // ==================== Downloads ====================

  function createDownload(connectionId, owner, params) {
    return withWriteLock(`transfer-init:${connectionId}`, () => createDownloadInternal(connectionId, owner, params));
  }

  async function createDownloadInternal(connectionId, owner, { path: rawPath, expectedVersion }) {
    const conn = connectionManager.getConnectionForOwner(connectionId, {
      ...owner,
      requireConnected: true
    });
    const sftp = await connectionManager.ensureSftp(conn);

    if (getActiveTransfersForConnection(connectionId) >= config.activeTransfersPerConnection) {
      throw new DesktopError(
        429,
        'LIMIT_EXCEEDED',
        `当前连接并发传输任务已达上限 (${config.activeTransfersPerConnection})`
      );
    }

    const targetPath = normalizePosixRemotePath(rawPath);
    const stat = await statPathInternal(conn, sftp, targetPath);
    if (stat.kind !== 'file') {
      throw new DesktopError(422, 'INVALID_INPUT', '只能下载普通文件，不支持目录或特殊设备文件');
    }
    const fileSize = Number(stat.size || '0');
    if (fileSize > config.maxTransferBytes) {
      throw new DesktopError(
        413,
        'LIMIT_EXCEEDED',
        `文件大小超过单文件传输上限 (${config.maxTransferBytes} 字节)`
      );
    }
    if (expectedVersion && stat.version !== expectedVersion) {
      throw new DesktopError(409, 'FILE_CONFLICT', '目标文件版本已变化，请刷新后再下载', {
        details: { currentVersion: stat.version }
      });
    }

    const operation = taskRegistry.createTask({
      ownerUserId: owner.userId,
      siteSessionId: owner.siteSessionId,
      desktopId: conn.desktopId,
      connectionId: conn.connectionId,
      targetIdentity: conn.targetIdentity,
      kind: 'file.download',
      state: 'queued',
      cancellable: true,
      progress: {
        completedBytes: '0',
        totalBytes: String(fileSize)
      },
      metadata: {
        path: targetPath,
        name: stat.name
      }
    });

    const now = Date.now();
    for (const [k, v] of downloadTickets.entries()) {
      if (v.expiresAt <= now && !v.streaming) {
        downloadTickets.delete(k);
      }
    }

    const ticket = `dlt_${nanoid(24)}`;
    const expiresAt = now + config.downloadTicketTtlMs;
    const record = {
      ticket,
      operationId: operation.operationId,
      ownerUserId: owner.userId,
      siteSessionId: owner.siteSessionId,
      desktopId: conn.desktopId,
      connectionId: conn.connectionId,
      accessToken: owner.accessToken || null,
      conn,
      sftp,
      targetPath,
      fileName: stat.name,
      expectedSize: fileSize,
      initialVersion: stat.version,
      expiresAt,
      consumed: false,
      streaming: false,
      cancelled: false,
      abortStream: null
    };

    downloadTickets.set(ticket, record);
    activeDownloads.set(operation.operationId, record);
    const expiryTimer = setTimeout(() => {
      if (record.consumed) return;
      downloadTickets.delete(ticket);
      activeDownloads.delete(record.operationId);
      taskRegistry.updateTask(record.operationId, { state: 'failed', cancellable: false, errorCode: 'TICKET_EXPIRED', errorMessage: '浏览器未在期限内开始下载，请重新发起' });
    }, config.downloadTicketTtlMs);
    expiryTimer.unref?.();
    record.expiryTimer = expiryTimer;

    taskRegistry.registerRuntimeHandler(operation.operationId, {
      cancel: async () => {
        record.cancelled = true;
        clearTimeout(expiryTimer);
        activeDownloads.delete(record.operationId);
        downloadTickets.delete(ticket);
        if (typeof record.abortStream === 'function') {
          record.abortStream();
        }
      },
      onDisconnect: () => {
        record.cancelled = true;
        clearTimeout(expiryTimer);
        activeDownloads.delete(record.operationId);
        downloadTickets.delete(ticket);
        if (typeof record.abortStream === 'function') {
          record.abortStream();
        }
      }
    });

    return {
      operation,
      ticket,
      expiresAt
    };
  }

  async function streamDownloadContent(operationId, rawTicket, introspectClient, req, res, assertResourceSource = null) {
    if (typeof rawTicket !== 'string' || !rawTicket.trim()) {
      throw new DesktopError(400, 'INVALID_INPUT', '缺少下载票据 ticket');
    }
    const ticket = rawTicket.trim();
    const record = downloadTickets.get(ticket);
    if (!record || record.operationId !== operationId) {
      throw new DesktopError(410, 'TICKET_EXPIRED', '下载票据无效或已使用');
    }
    if (record.consumed || record.expiresAt <= Date.now()) {
      downloadTickets.delete(ticket);
      throw new DesktopError(410, 'TICKET_EXPIRED', '下载票据已过期，请重新发起下载');
    }

    record.consumed = true;
    clearTimeout(record.expiryTimer);
    downloadTickets.delete(ticket);

    let handle = null;
    let closed = false;
    let sentBytes = 0;
    const closeRemoteHandle = async () => {
      if (handle === null) return;
      const h = handle;
      handle = null;
      try { await sftpCall(record.sftp, 'close', h); } catch { /* SSH may be gone */ }
    };
    const onClose = () => {
      if (res.writableFinished || closed) return;
      closed = true;
      void closeRemoteHandle();
      if (!record.cancelled) taskRegistry.updateTask(operationId, { state: 'interrupted', cancellable: false,
        errorCode: 'CLIENT_ABORTED', errorMessage: '浏览器下载连接已中断' });
    };
    record.abortStream = () => { closed = true; void closeRemoteHandle(); res.destroy(); };
    res.on('close', onClose);
    res.on('error', onClose);
    try {

    // Re-verify original site session via introspectClient
    const desktop = connectionManager.desktops.get(record.desktopId);
    const tokenToVerify = desktop?.accessToken || record.accessToken;
    if (!desktop || desktop.state === 'closed' || !tokenToVerify) {
      throw new DesktopError(401, 'SESSION_REVOKED', '桌面会话已关闭');
    }
    const identity = await introspectClient.introspect(tokenToVerify, record.siteSessionId);
    if (identity.userId !== record.ownerUserId) throw new DesktopError(401, 'SESSION_REVOKED', '下载会话身份不匹配');
    if (assertResourceSource) assertResourceSource(req, identity);

    if (record.conn.state !== 'connected' && record.conn.state !== 'degraded') {
      throw new DesktopError(409, 'INVALID_STATE', 'SSH 连接已断开');
    }

    const preStat = await statPathInternal(record.conn, record.sftp, record.targetPath);
    if (preStat.kind !== 'file' || preStat.version !== record.initialVersion) {
      throw new DesktopError(409, 'FILE_CONFLICT', '下载目标已变化，请刷新后重新下载');
    }
    if (record.cancelled || closed || res.destroyed) return;

    try {
      handle = await sftpCall(record.sftp, 'open', record.targetPath, 'r', 0);
    } catch (err) {
      const mapped = mapSftpError(err, '无法打开远端文件下载');
      if (!record.cancelled && !closed) taskRegistry.updateTask(operationId, {
        state: 'failed',
        cancellable: false,
        errorCode: mapped.code,
        errorMessage: mapped.message
      });
      throw mapped;
    }
    if (record.cancelled || closed || res.destroyed) return;

    record.streaming = true;
    const encodedName = encodeURIComponent(record.fileName).replace(
      /['()*]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
    );
    const asciiFallback = record.fileName.replace(/[^\x20-\x7e]|["\\]/g, '_') || 'download';

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Length', String(record.expectedSize));

    taskRegistry.updateTask(operationId, {
      state: 'transferring',
      cancellable: true,
      progress: {
        completedBytes: '0',
        totalBytes: String(record.expectedSize)
      }
    });

    try {
      const chunkSize = 65536;
      while (!closed && sentBytes < record.expectedSize) {
        const toRead = Math.min(chunkSize, record.expectedSize - sentBytes);
        const buf = Buffer.allocUnsafe(toRead);
        const bytesRead = await sftpCall(record.sftp, 'read', handle, buf, 0, toRead, sentBytes);

        if (closed || record.cancelled) break;

        if (!bytesRead || bytesRead <= 0) {
          throw new DesktopError(409, 'FILE_CHANGED', '下载源文件变短，下载未完整发送');
        }

        const slice = buf.subarray(0, bytesRead);
        const canContinue = res.write(slice);
        sentBytes += bytesRead;

        taskRegistry.updateTask(operationId, {
          state: 'transferring',
          cancellable: true,
          progress: {
            completedBytes: String(sentBytes),
            totalBytes: String(record.expectedSize)
          }
        });

        if (!canContinue && !closed) {
          await new Promise((resolve, reject) => {
            const timer = setTimeout(() => { cleanup(); reject(new DesktopError(504, 'TIMEOUT', '浏览器长时间未消费下载流')); }, config.transferIdleMs);
            timer.unref?.();
            const cleanup = () => { clearTimeout(timer); res.removeListener('drain', done); res.removeListener('close', done); res.removeListener('error', done); };
            const done = () => { cleanup(); resolve(); };
            if (res.writableNeedDrain) {
              res.once('drain', done);
              res.once('close', done);
              res.once('error', done);
            } else {
              process.nextTick(done);
            }
          });
        }
      }

      await closeRemoteHandle();

      if (record.cancelled || closed) {
        try {
          res.destroy();
        } catch {
          // ignore
        }
        return;
      }

      let sourceChanged = false;
      try {
        const postStat = await statPathInternal(record.conn, record.sftp, record.targetPath);
        if (postStat.version !== record.initialVersion || sentBytes !== record.expectedSize) {
          sourceChanged = true;
        }
      } catch {
        sourceChanged = true;
      }

      if (record.cancelled || closed || res.destroyed) return;
      await new Promise((resolve) => {
        const done = () => { res.removeListener('finish', done); res.removeListener('close', done); resolve(); };
        res.once('finish', done);
        res.once('close', done);
        res.end();
      });
      if (record.cancelled || closed || !res.writableFinished) return;
      taskRegistry.updateTask(operationId, {
        state: 'sent-to-browser',
        cancellable: false,
        progress: {
          completedBytes: String(sentBytes),
          totalBytes: String(record.expectedSize)
        },
        result: {
          path: record.targetPath,
          sentBytes: String(sentBytes),
          sourceChanged,
          note: '服务端已发送至浏览器，本地磁盘保存完成状态由浏览器管理'
        }
      });
    } catch (err) {
      await closeRemoteHandle();
      if (!closed) {
        const mapped = mapSftpError(err, '读取远端下载流失败');
        taskRegistry.updateTask(operationId, {
          state: 'failed',
          cancellable: false,
          errorCode: mapped.code,
          errorMessage: mapped.message
        });
        closed = true;
        try {
          res.destroy();
        } catch {
          // ignore
        }
      }
    } finally {
      record.streaming = false;
      record.abortStream = null;
    }
    } catch (err) {
      if (!record.cancelled && !closed) taskRegistry.updateTask(operationId, { state: 'failed', cancellable: false,
        errorCode: err.code || 'DOWNLOAD_FAILED', errorMessage: err.message || '下载准备失败' });
      throw err;
    } finally {
      await closeRemoteHandle();
      res.removeListener('close', onClose);
      res.removeListener('error', onClose);
      record.abortStream = null;
      record.streaming = false;
      activeDownloads.delete(operationId);
    }
  }

  async function reconcilePendingTemporaryFiles(conn) {
    try {
      const pending = desktopRepo.listPendingTemporaryFiles({
        ownerUserId: conn.userId,
        targetIdentity: conn.targetIdentity
      });
      if (!pending.length) return;
      const sftp = await connectionManager.ensureSftp(conn);
      for (const item of pending) {
        if (uploadSessions.has(item.operation_id) || ['running', 'verifying', 'committing'].includes(desktopRepo.getOperationRaw(item.operation_id)?.state)) continue;
        if (item.expected_owner !== conn.username) continue;
        const baseName = path.basename(item.remote_temp_path);
        if (!baseName.startsWith('.chery-tmp-') && !baseName.startsWith('.chery-upload-')) {
          continue;
        }
        try {
          const lstatAttrs = await sftpCall(sftp, 'lstat', item.remote_temp_path);
          if (detectKindFromMode(lstatAttrs.mode) === 'file') {
            await sftpCall(sftp, 'unlink', item.remote_temp_path);
          }
          desktopRepo.markTemporaryFileCleaned({
            operationId: item.operation_id,
            remoteTempPath: item.remote_temp_path,
            state: 'cleaned'
          });
        } catch (err) {
          if (err?.code === 2 || /no such file/i.test(String(err?.message || ''))) {
            desktopRepo.markTemporaryFileCleaned({
              operationId: item.operation_id,
              remoteTempPath: item.remote_temp_path,
              state: 'cleaned'
            });
          }
        }
      }
    } catch {
      // ignore background cleanup failures
    }
  }

  function handleConnectionClosed(conn) {
    for (const [k, snap] of directorySnapshots.entries()) {
      if (snap.connectionId === conn.connectionId) {
        directorySnapshots.delete(k);
      }
    }
    for (const [k, s] of uploadSessions.entries()) {
      if (s.connectionId === conn.connectionId) {
        s.finished = true;
        s.abortParsing?.();
        if (s.idleTimer) clearTimeout(s.idleTimer);
        uploadSessions.delete(k);
      }
    }
    for (const [k, d] of downloadTickets.entries()) {
      if (d.connectionId === conn.connectionId) {
        downloadTickets.delete(k);
      }
    }
    for (const [id, d] of activeDownloads) {
      if (d.connectionId !== conn.connectionId) continue;
      d.cancelled = true;
      clearTimeout(d.expiryTimer);
      d.abortStream?.();
      activeDownloads.delete(id);
    }
  }

  return {
    discoverShortcuts,
    listDirectory,
    statFile,
    readTextDocument,
    saveTextDocument,
    previewFile,
    createUpload,
    uploadChunk,
    createEntry,
    deleteEntry,
    transferEntry,
    completeUpload,
    createDownload,
    streamDownloadContent,
    reconcilePendingTemporaryFiles,
    handleConnectionClosed
  };
}

module.exports = {
  createFileService,
  decodeStrictUtf8Text,
  encodeTextForSave,
  detectImageMeta
};
