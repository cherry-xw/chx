const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const { Duplex, EventEmitter, PassThrough, Writable } = require('node:stream');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const { createApp } = require('../../app');
const { createDesktopApp } = require('../../desktop/app');
const { loadDesktopConfig } = require('../../desktop/config');
const { aesEncrypt } = require('../../utils/hashers');
const { createFileService } = require('../../desktop/files/fileService');

class MemorySocket extends Duplex {
  _read() {}
  _write(_chunk, _encoding, callback) {
    callback();
  }
}

function invokeApp(app, { method = 'GET', url = '/', headers = {}, body, rawBuffer } = {}) {
  return new Promise((resolve, reject) => {
    const socket = new MemorySocket();
    socket.remoteAddress = '127.0.0.1';
    const req = new http.IncomingMessage(socket);
    req.method = method.toUpperCase();
    req.url = url;
    req.headers = {};

    for (const [k, v] of Object.entries(headers)) {
      if (v !== undefined && v !== null) {
        req.headers[k.toLowerCase()] = String(v);
      }
    }

    let payloadBuf = null;
    if (rawBuffer) {
      payloadBuf = Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(rawBuffer);
      req.headers['content-length'] = String(payloadBuf.length);
      req._rawMultipartBuffer = payloadBuf;
    } else if (body !== undefined) {
      const rawBody = typeof body === 'string' ? body : JSON.stringify(body);
      if (!req.headers['content-type']) {
        req.headers['content-type'] = 'application/json';
      }
      payloadBuf = Buffer.from(rawBody, 'utf8');
      req.headers['content-length'] = String(payloadBuf.length);
    }

    const res = new http.ServerResponse(req);
    res.assignSocket(socket);

    const chunks = [];
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);

    res.write = (chunk, encoding, cb) => {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      }
      return origWrite(chunk, encoding, cb);
    };

    res.end = (chunk, encoding, cb) => {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      }
      origEnd(chunk, encoding, cb);
      const rawBufferOut = Buffer.concat(chunks);
      const rawText = rawBufferOut.toString('utf8');
      const headersObj = res.getHeaders();
      const headerLine = res._header || '';
      const firstLine = headerLine.split('\r\n')[0] || '';
      const statusMatch = firstLine.match(/^HTTP\/\d\.\d\s+(\d+)/);
      const status = statusMatch ? Number(statusMatch[1]) : res.statusCode;

      let json = null;
      try {
        json = rawText ? JSON.parse(rawText) : null;
      } catch {
        json = null;
      }

      resolve({
        status,
        headers: headersObj,
        buffer: rawBufferOut,
        text: rawText,
        json
      });
    };

    res.on('error', reject);

    app.handle(req, res, reject);

    process.nextTick(() => {
      if (!rawBuffer) {
        if (payloadBuf) {
          req.push(payloadBuf);
        }
        req.complete = true;
        req.push(null);
      }
    });
  });
}

function buildMultipartChunk({ offset, sha256, chunkBuffer }) {
  const boundary = '----CheryDesktopBoundary7MA4YWxkTrZu0gW';
  const parts = [];
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="offset"\r\n\r\n${offset}\r\n` +
        `--${boundary}\r\nContent-Disposition: form-data; name="sha256"\r\n\r\n${sha256}\r\n` +
        `--${boundary}\r\nContent-Disposition: form-data; name="chunk"; filename="chunk.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`,
      'utf8'
    )
  );
  parts.push(chunkBuffer);
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'));
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    buffer: Buffer.concat(parts)
  };
}

function createInMemorySftp({ posixRenameSupported = true, homePath = '/home/ubuntu' } = {}) {
  const files = new Map();
  const dirs = new Set(['/', '/home', homePath, `${homePath}/configs`, `${homePath}/Desktop`, `${homePath}/Docker`]);
  const symlinks = new Map();
  const handles = new Map();
  let nextHandleId = 1;

  const S_IFREG = 0o100000;
  const S_IFDIR = 0o040000;
  const S_IFLNK = 0o120000;

  files.set(`${homePath}/configs/app.conf`, {
    content: Buffer.from('port=8080\r\nhost=127.0.0.1\r\n', 'utf8'),
    mode: S_IFREG | 0o644,
    mtime: 1710000000,
    uid: 1000,
    gid: 1000
  });

  // Valid 16x16 PNG header bytes
  const pngBuf = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x10, 0x00, 0x00, 0x00, 0x10,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0xf3, 0xff, 0x61
  ]);
  files.set(`${homePath}/logo.png`, {
    content: pngBuf,
    mode: S_IFREG | 0o644,
    mtime: 1710000100,
    uid: 1000,
    gid: 1000
  });

  symlinks.set(`${homePath}/broken-link`, '/nonexistent/target');

  const sftp = {
    _isMockPosixRenameSupported: posixRenameSupported,
    _files: files,
    _dirs: dirs,
    _handles: handles,
    realpath(p, cb) {
      if (p === '.') return cb(null, homePath);
      if (symlinks.has(p)) {
        const target = symlinks.get(p);
        if (!files.has(target) && !dirs.has(target)) {
          return cb(Object.assign(new Error('No such file'), { code: 2 }));
        }
        return cb(null, target);
      }
      cb(null, p);
    },
    lstat(p, cb) {
      if (symlinks.has(p)) {
        return cb(null, { mode: S_IFLNK | 0o777, size: 10, mtime: 1710000000, uid: 1000, gid: 1000 });
      }
      return this.stat(p, cb);
    },
    stat(p, cb) {
      if (dirs.has(p)) {
        return cb(null, { mode: S_IFDIR | 0o755, size: 4096, mtime: 1710000000, uid: 1000, gid: 1000 });
      }
      if (files.has(p)) {
        const f = files.get(p);
        return cb(null, {
          mode: f.mode,
          size: f.content.length,
          mtime: f.mtime,
          uid: f.uid,
          gid: f.gid
        });
      }
      return cb(Object.assign(new Error('No such file'), { code: 2 }));
    },
    readlink(p, cb) {
      if (symlinks.has(p)) return cb(null, symlinks.get(p));
      return cb(Object.assign(new Error('Invalid argument'), { code: 4 }));
    },
    opendir(p, cb) {
      if (!dirs.has(p)) {
        return cb(Object.assign(new Error('No such directory'), { code: 2 }));
      }
      const id = `dir_${nextHandleId++}`;
      const items = [];
      const prefix = p === '/' ? '/' : `${p}/`;
      for (const d of dirs) {
        if (d !== p && d.startsWith(prefix)) {
          const rest = d.slice(prefix.length);
          if (!rest.includes('/')) {
            items.push({
              filename: rest,
              attrs: { mode: S_IFDIR | 0o755, size: 4096, mtime: 1710000000, uid: 1000, gid: 1000 }
            });
          }
        }
      }
      for (const [fp, f] of files.entries()) {
        if (fp.startsWith(prefix)) {
          const rest = fp.slice(prefix.length);
          if (!rest.includes('/')) {
            items.push({
              filename: rest,
              attrs: { mode: f.mode, size: f.content.length, mtime: f.mtime, uid: f.uid, gid: f.gid }
            });
          }
        }
      }
      for (const [sp] of symlinks.entries()) {
        if (sp.startsWith(prefix)) {
          const rest = sp.slice(prefix.length);
          if (!rest.includes('/')) {
            items.push({
              filename: rest,
              attrs: { mode: S_IFLNK | 0o777, size: 10, mtime: 1710000000, uid: 1000, gid: 1000 }
            });
          }
        }
      }
      handles.set(id, { kind: 'dir', items, readDone: false });
      cb(null, id);
    },
    readdir(handle, options, cb) {
      assert.equal(options.full, true);
      const h = handles.get(handle);
      if (!h || h.kind !== 'dir') return cb(new Error('Bad handle'));
      if (h.readDone) return cb(Object.assign(new Error('End of file'), { code: 1 }));
      h.readDone = true;
      cb(null, h.items);
    },
    open(p, flags, mode, cb) {
      if (flags.includes('x') && (files.has(p) || dirs.has(p) || symlinks.has(p))) {
        return cb(Object.assign(new Error('File exists'), { code: 4 }));
      }
      if (flags === 'r' && !files.has(p)) {
        return cb(Object.assign(new Error('No such file'), { code: 2 }));
      }
      if (!files.has(p)) {
        files.set(p, {
          content: Buffer.alloc(0),
          mode: S_IFREG | (mode || 0o644),
          mtime: Math.floor(Date.now() / 1000),
          uid: 1000,
          gid: 1000
        });
      }
      const id = `file_${nextHandleId++}`;
      handles.set(id, { kind: 'file', path: p });
      cb(null, id);
    },
    mkdir(p, attrs, cb) {
      if (dirs.has(p) || files.has(p) || symlinks.has(p)) return cb(Object.assign(new Error('File exists'), { code: 4 }));
      if (!dirs.has(path.posix.dirname(p))) return cb(Object.assign(new Error('No such directory'), { code: 2 }));
      dirs.add(p);
      cb(null);
    },
    read(handle, buf, offset, length, position, cb) {
      const h = handles.get(handle);
      if (!h || h.kind !== 'file' || !files.has(h.path)) {
        return cb(new Error('Bad file handle'));
      }
      const content = files.get(h.path).content;
      if (position >= content.length) {
        return cb(null, 0);
      }
      const slice = content.subarray(position, Math.min(position + length, content.length));
      slice.copy(buf, offset);
      cb(null, slice.length);
    },
    write(handle, buf, offset, length, position, cb) {
      const h = handles.get(handle);
      if (!h || h.kind !== 'file' || !files.has(h.path)) {
        return cb(new Error('Bad file handle'));
      }
      const entry = files.get(h.path);
      const slice = buf.subarray(offset, offset + length);
      const neededLen = Math.max(entry.content.length, position + slice.length);
      const nextBuf = Buffer.alloc(neededLen);
      entry.content.copy(nextBuf, 0);
      slice.copy(nextBuf, position);
      entry.content = nextBuf;
      entry.mtime = Math.floor(Date.now() / 1000);
      cb(null);
    },
    chmod(p, mode, cb) {
      if (!files.has(p)) return cb(Object.assign(new Error('No such file'), { code: 2 }));
      files.get(p).mode = S_IFREG | (mode & 0o7777);
      cb(null);
    },
    unlink(p, cb) {
      if (!files.has(p)) return cb(Object.assign(new Error('No such file'), { code: 2 }));
      files.delete(p);
      cb(null);
    },
    rename(src, dest, cb) {
      if (!files.has(src)) return cb(Object.assign(new Error('No such file'), { code: 2 }));
      if (files.has(dest)) return cb(Object.assign(new Error('Destination exists'), { code: 4 }));
      files.set(dest, files.get(src));
      files.delete(src);
      cb(null);
    },
    ext_openssh_rename(src, dest, cb) {
      if (!posixRenameSupported) {
        return cb(new Error('posix-rename not supported'));
      }
      if (!files.has(src)) return cb(Object.assign(new Error('No such file'), { code: 2 }));
      files.set(dest, files.get(src));
      files.delete(src);
      cb(null);
    },
    close(handle, cb) {
      handles.delete(handle);
      cb(null);
    },
    end() {}
  };

  return sftp;
}

function createFakeSshClient({
  fingerprint = 'SHA256:testHostFingerprint001',
  algorithm = 'ssh-ed25519',
  expectedPassword = 'ubuntu-password-123',
  sftpInstance = createInMemorySftp(),
  useRealPythonHelper = true
} = {}) {
  const emitter = new EventEmitter();
  let ended = false;
  const authAttempts = [];

  emitter.authAttempts = authAttempts;
  emitter.sftpInstance = sftpInstance;

  emitter.connect = (cfg) => {
    emitter._sock = { remoteAddress: cfg.host, remotePort: cfg.port };
    process.nextTick(() => {
      if (ended) return;
      cfg.hostVerifier(
        { algorithm, fingerprint },
        (accepted) => {
          if (!accepted || ended) {
            emitter.emit('close');
            return;
          }
          const runAuth = () => {
            cfg.authHandler(['password'], false, (decision) => {
              if (!decision || decision === false || ended) {
                emitter.emit('error', Object.assign(new Error('All configured authentication methods failed'), { level: 'client-authentication' }));
                emitter.emit('close');
                return;
              }
              authAttempts.push(decision);
              if (decision.type === 'password' && decision.password === expectedPassword) {
                emitter.emit('ready');
              } else {
                // Trigger authHandler second time so connectionManager detects SSH_AUTH_FAILED
                runAuth();
              }
            });
          };
          runAuth();
        }
      );
    });
  };

  emitter.sftp = (cb) => {
    process.nextTick(() => cb(null, sftpInstance));
  };

  emitter.shell = (opts, cb) => {
    const stream = new EventEmitter();
    stream.stderr = new EventEmitter();
    stream.paused = false;
    stream.windowCols = opts.cols;
    stream.windowRows = opts.rows;
    stream.write = (data) => {
      // Echo back to verify PTY loop
      stream.emit('data', Buffer.from(`ECHO:${data}`, 'utf8'));
    };
    stream.setWindow = (rows, cols) => {
      stream.windowRows = rows;
      stream.windowCols = cols;
    };
    stream.pause = () => {
      stream.paused = true;
    };
    stream.resume = () => {
      stream.paused = false;
    };
    stream.close = () => {
      stream.emit('exit', 0, null);
      stream.emit('close');
    };
    process.nextTick(() => cb(null, stream));
  };

  emitter.exec = (_cmd, _opts, cb) => {
    if (!useRealPythonHelper) {
      return process.nextTick(() => cb(new Error('helper disabled')));
    }
    const helperPath = path.resolve(__dirname, '../../desktop/helper/desktop_helper.py');
    const child = spawn('python3', [helperPath, 'stdio'], {
      env: { ...process.env, CHERY_HELPER_MOCK: '1' },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    if (typeof child.unref === 'function') {
      child.unref();
    }
    const stream = new EventEmitter();
    stream.stderr = child.stderr;
    child.stdout.on('data', (chunk) => stream.emit('data', chunk));
    child.on('close', (code) => stream.emit('close', code));
    stream.write = (data, enc) => child.stdin.write(data, enc);
    stream.end = () => child.stdin.end();
    stream.close = () => {
      try {
        child.kill();
      } catch {
        // ignore
      }
    };
    process.nextTick(() => cb(null, stream));
  };

  emitter.end = () => {
    ended = true;
    emitter.emit('close');
  };

  return emitter;
}

test('public HTTP/WS/download identity isolates guests, preserves cloud data, blocks CSRF, revokes and expires resources', async (t) => {
  let now = Date.now();
  const clients = [];
  const app = createDesktopApp({ config: { sqlitePath: ':memory:', sshTargetMode: 'public', frontendOrigin: 'https://desktop.example.test' },
    guestSessionOptions: { now: () => now },
    dnsLookup: async () => [{ address: '8.8.4.4' }],
    sshClientFactory: () => { const c = createFakeSshClient({ useRealPythonHelper: false }); clients.push(c); return c; },
    directIntrospect: async ({ authorization }) => authorization === 'account-token'
      ? { ok: true, status: 200, data: { userId: 'account', siteSessionId: 'account-session', accessExpiresAt: now + 100000 } }
      : { ok: false, status: 401 }
  });
  t.after(() => { app.shutdown(); app.locals.db.close(); });
  const request = (path, method = 'GET', body, headers = {}) => invokeApp(app, { url: `/api/desktop${path}`, method, body, headers: { Origin: 'https://desktop.example.test', ...headers } });
  const wrongOrigin = await request('/guest-session', 'POST', {}, { Origin: 'https://evil.example' });
  assert.equal(wrongOrigin.status, 403);
  assert.equal((await request('/guest-session', 'POST', {}, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await request('/guest-session', 'POST', {}, { Origin: '' })).status, 403);
  const a = await request('/guest-session', 'POST', {}), b = await request('/guest-session', 'POST', {});
  assert.equal(a.status, 201); assert.equal(a.headers['cache-control'], 'no-store');
  const authA = { Authorization: `Guest ${a.json.data.token}` }, authB = { Authorization: `Guest ${b.json.data.token}` };
  const d = await request('/desktops', 'POST', { clientInstanceId: 'guest-tab' }, authA);
  assert.equal(d.status, 201);
  const id = d.json.data.desktopId;
  const owner = { ...authA, 'X-Desktop-ID': id };
  assert.equal((await request(`/desktops/${id}/ws-tickets`, 'POST', {}, authB)).status, 404);
  assert.equal((await request(`/desktops/${id}`, 'DELETE', undefined, authB)).status, 404);
  assert.equal((await request('/profiles', 'GET', undefined, authA)).status, 403);
  assert.equal((await request('/profiles', 'POST', { host: '8.8.4.4', username: 'u' }, authA)).status, 403);
  const saved = app.locals.desktopRepo.createProfile('account', { label: 'old', host: '8.8.8.8', port: 22, username: 'old-user' });
  assert.equal((await request('/profiles', 'GET', undefined, { Authorization: 'account-token', 'X-Desktop-ID': id })).status, 404);
  assert.equal(app.locals.desktopRepo.getProfile('account', saved.id).username, 'old-user');
  assert.equal((await request('/desktops', 'POST', { clientInstanceId: 'bad-account' }, { Authorization: 'bad-account' })).status, 401);
  assert.equal((await request(`/desktops/${id}/reauthorize`, 'POST', {}, authA)).status, 409);
  const ticket = await request(`/desktops/${id}/ws-tickets`, 'POST', {}, authA);
  const consumed = app.locals.connectionManager.consumeWsTicket(ticket.json.data.ticket);
  assert.ok(consumed); assert.equal(app.locals.connectionManager.consumeWsTicket(ticket.json.data.ticket), null);
  assert.equal((await request('/connection-attempts', 'POST', { host: '127.1', port: 4010, username: 'u' }, owner)).status, 403);
  const started = await request('/connection-attempts', 'POST', { host: 'public.example', port: 22, username: 'ubuntu' }, owner);
  assert.equal(started.status, 202);
  await new Promise((done) => setImmediate(done));
  const attemptId = started.json.data.attemptId;
  const attempt = app.locals.connectionManager.attempts.get(attemptId);
  assert.equal(clients[0].authAttempts.length, 0);
  assert.equal((await request(`/connection-attempts/${attemptId}`, 'GET', undefined, { ...authB, 'X-Desktop-ID': id })).status, 404);
  const confirmed = await request(`/connection-attempts/${attemptId}/confirm-host`, 'POST', { ...attempt.hostKey, knownFingerprint: undefined, accept: true }, owner);
  assert.equal(confirmed.status, 200);
  assert.equal((await request(`/connection-attempts/${attemptId}/authenticate`, 'POST', { password: 'ubuntu-password-123' }, owner)).status, 202);
  const connId = attempt.connectionId;
  assert.ok(connId);
  const trust = await request('/host-trust', 'GET', undefined, authA);
  assert.equal(trust.json.data.items.length, 1);
  assert.equal(app.locals.db.prepare('SELECT count(*) AS n FROM host_trust WHERE user_id LIKE ?').get('guest:%').n, 0);
  assert.deepEqual((await request('/host-trust', 'GET', undefined, authB)).json.data.items, []);
  const download = await request(`/connections/${connId}/downloads`, 'POST', { path: '/home/ubuntu/configs/app.conf' }, owner);
  assert.equal(download.status, 201);
  const contentPath = `/downloads/${download.json.data.operation.operationId}/content`;
  assert.equal((await request(contentPath, 'POST', { ticket: download.json.data.ticket })).status, 200);
  assert.equal((await request(contentPath, 'POST', { ticket: download.json.data.ticket })).status, 410);
  const secondDownload = await request(`/connections/${connId}/downloads`, 'POST', { path: '/home/ubuntu/configs/app.conf' }, owner);
  assert.equal(secondDownload.status, 201);
  assert.equal((await request('/guest-session', 'DELETE', undefined, authA)).status, 200);
  assert.equal(app.locals.connectionManager.connections.get(connId).state, 'closed');
  assert.equal(app.locals.desktopRepo.listHostTrust(d.json.data.ownerUserId).length, 0);
  assert.equal((await request(`/downloads/${secondDownload.json.data.operation.operationId}/content`, 'POST', { ticket: secondDownload.json.data.ticket })).status >= 400, true);
  assert.equal((await request('/host-trust', 'GET', undefined, authA)).status, 401);
  now += 8 * 3600000;
  assert.equal((await request('/host-trust', 'GET', undefined, authB)).status, 401);
});

async function setupHarness({ sshFactory } = {}) {
  const internalSecret = 'desktop-internal-secret-test';
  const authApp = createApp({
    enableLogger: false,
    config: {
      sqlitePath: ':memory:',
      accessTokenSecret: 'test-access-secret',
      refreshTokenSecret: 'test-refresh-secret',
      desktopInternalSecret: internalSecret
    }
  });

  // Register admin chery and a normal user alice
  const code1 = await invokeApp(authApp, { method: 'GET', url: '/api/verifycode' });
  const cheryReg = await invokeApp(authApp, {
    method: 'POST',
    url: '/api/regist',
    body: {
      username: aesEncrypt('chery', code1.json.data.value),
      password: aesEncrypt('cherypass', code1.json.data.value),
      verifyCodeKey: code1.json.data.key,
      name: 'chery'
    }
  });
  const cheryToken = cheryReg.json.data.accessToken;

  const inviteRes = await invokeApp(authApp, {
    method: 'POST',
    url: '/api/admin/invite-codes',
    headers: { Authorization: cheryToken },
    body: { note: 'for alice' }
  });
  const code2 = await invokeApp(authApp, { method: 'GET', url: '/api/verifycode' });
  const aliceReg = await invokeApp(authApp, {
    method: 'POST',
    url: '/api/regist',
    body: {
      username: aesEncrypt('alice', code2.json.data.value),
      password: aesEncrypt('alicepass', code2.json.data.value),
      verifyCodeKey: code2.json.data.key,
      name: 'alice',
      inviteCode: inviteRes.json.data.code
    }
  });
  const aliceToken = aliceReg.json.data.accessToken;

  const createdClients = [];
  const desktopApp = createDesktopApp({
    config: {
      sqlitePath: ':memory:',
      authInternalBaseUrl: 'http://127.0.0.1:4000',
      authInternalSecret: internalSecret,
      sshAllowedTargets: '127.0.0.1,localhost,192.168.0.0/16,ubuntu.local'
    },
    dnsLookup: async () => '192.168.1.50',
    sshClientFactory:
      sshFactory ||
      (() => {
        const c = createFakeSshClient();
        createdClients.push(c);
        return c;
      }),
    directIntrospect: async ({ authorization, serviceKey, expectedSessionId }) => {
      const res = await invokeApp(authApp, {
        method: 'POST',
        url: '/api/internal/desktop-auth/introspect',
        headers: {
          Authorization: authorization,
          'X-Desktop-Service-Key': serviceKey
        },
        body: expectedSessionId ? { expectedSessionId } : {}
      });
      return {
        ok: res.status === 200 && res.json?.status === true,
        status: res.status,
        code: res.json?.data?.code,
        msg: res.json?.msg,
        data: res.json?.data
      };
    }
  });

  return {
    authApp,
    desktopApp,
    cheryToken,
    cheryRefresh: cheryReg.json.data.refreshToken,
    aliceToken,
    createdClients
  };
}

function trustHarness(t, { guest = false } = {}) {
  const fixture = { clients: [], fingerprint: 'SHA256:original', holdReady: false, lookup: async () => '192.168.1.50' };
  const app = createDesktopApp({
    config: { sqlitePath: ':memory:', frontendOrigin: 'https://trust.example.test', sshTargetMode: guest ? 'public' : 'allowlist', sshAllowedTargets: 'ubuntu.local,192.168.0.0/16' },
    dnsLookup: (...args) => fixture.lookup(...args),
    directIntrospect: async ({ authorization }) => ({ ok: true, status: 200, data: { userId: authorization, siteSessionId: `${authorization}-sid`, accessExpiresAt: Date.now() + 3600000 } }),
    sshClientFactory: () => {
      const client = createFakeSshClient({ fingerprint: fixture.fingerprint, useRealPythonHelper: false });
      const emit = client.emit.bind(client);
      const hold = fixture.holdReady;
      client.emit = (event, ...args) => {
        if (event === 'ready' && hold) { client.releaseReady = () => emit(event, ...args); return true; }
        return emit(event, ...args);
      };
      fixture.clients.push(client);
      return client;
    }
  });
  t.after(() => { app.shutdown(); app.locals.db.close(); });
  let serial = 0;
  fixture.app = app;
  fixture.repo = app.locals.desktopRepo;
  fixture.manager = app.locals.connectionManager;
  fixture.request = (path, method = 'GET', body, headers = {}) => invokeApp(app, {
    url: `/api/desktop${path}`, method, body,
    headers: { Origin: 'https://trust.example.test', Authorization: 'account', 'Idempotency-Key': `trust-test-${++serial}`, ...headers }
  });
  fixture.desktop = async (authorization = 'account') => {
    const res = await fixture.request('/desktops', 'POST', { clientInstanceId: `tab-${++serial}` }, { Authorization: authorization });
    assert.equal(res.status, 201);
    return { Authorization: authorization, 'X-Desktop-ID': res.json.data.desktopId, userId: res.json.data.ownerUserId };
  };
  fixture.start = async (owner, payload = {}) => {
    const res = await fixture.request('/connection-attempts', 'POST', { host: 'ubuntu.local', port: 22, username: 'ubuntu', ...payload }, owner);
    assert.equal(res.status, 202);
    await new Promise(resolve => setImmediate(resolve));
    return fixture.manager.attempts.get(res.json.data.attemptId);
  };
  fixture.confirm = async (owner, attempt) => {
    const res = await fixture.request(`/connection-attempts/${attempt.attemptId}/confirm-host`, 'POST', { algorithm: attempt.hostKey.algorithm, fingerprint: attempt.hostKey.fingerprint, accept: true }, owner);
    assert.equal(res.status, 200);
  };
  fixture.authenticate = (owner, attempt, password = 'ubuntu-password-123') => fixture.request(`/connection-attempts/${attempt.attemptId}/authenticate`, 'POST', { password }, owner);
  return fixture;
}

test('terminal Git HTTP routes use the owned SSH connection without opening or writing a PTY', async (t) => {
  const h = trustHarness(t);
  const routeCheck = await invokeApp(h.app, { url: '/api/desktop/connections/route-check/git/status', method: 'POST', body: {} });
  assert.equal(routeCheck.status, 400);
  assert.equal(routeCheck.json.data.code, 'INVALID_INPUT');
  assert.equal(routeCheck.json.data.details.field, 'X-Desktop-ID');
  assert.equal(h.clients.length, 0);
  const owner = await h.desktop();
  const otherDesktop = await h.desktop('other-account');
  const attempt = await h.start(owner);
  await h.confirm(owner, attempt);
  await h.authenticate(owner, attempt);
  assert.equal(attempt.state, 'connected');

  const cwd = '/work/project/src';
  const root = '/work/project';
  const head = 'a'.repeat(40);
  const calls = [];
  let staged = false;
  let terminalUses = 0;
  const client = h.clients[0];
  client.shell = () => { terminalUses += 1; throw new Error('unexpected PTY'); };
  const originalExec = client.exec;
  client.exec = (command, options, callback) => {
    if (!command.includes('--literal-pathspecs')) return originalExec(command, options, callback);
    assert.equal(options.pty, false);
    const stream = new EventEmitter();
    stream.stderr = new EventEmitter();
    stream.close = () => {};
    stream.end = (bytes) => {
      const args = bytes.toString('utf8').slice(0, -1).split('\0');
      let operation;
      let output = '';
      if (command.includes(' rev-parse ')) {
        operation = 'root';
        output = `${root}\n`;
      } else if (command.includes(' status ')) {
        operation = 'status';
        const entry = staged ? ['1 A. N...', '000000', '100644', '100644', '0'.repeat(40), head, 'src/file.txt'].join(' ') : '? src/file.txt';
        output = [`# branch.oid ${head}`, '# branch.head main', entry, ''].join('\0');
      } else if (command.includes(' add ')) {
        operation = 'stage';
        staged = true;
      } else if (command.includes(' restore ')) {
        operation = 'unstage';
        staged = false;
      } else if (command.includes(' log ')) {
        operation = 'history';
        output = [head, '2026-11-19T10:00:00Z', 'Author', 'Subject', 'Subject\n\nMessage\n', ''].join('\0');
      } else if (command.includes(' diff-tree ')) {
        operation = 'commitFiles';
        output = ['A', 'src/file.txt', ''].join('\0');
      }
      calls.push({ operation, args });
      queueMicrotask(() => {
        if (output) stream.emit('data', Buffer.from(output));
        stream.emit('exit', operation ? 0 : 1);
        stream.emit('close');
      });
    };
    callback(null, stream);
  };

  const git = `/connections/${attempt.connectionId}/git`;
  const requestGit = (operation, body, headers = owner) => h.request(`${git}/${operation}`, 'POST', body, headers);
  const noRoute = await requestGit('unregistered', { cwd });
  assert.equal(noRoute.status, 404);
  assert.equal(noRoute.json.msg, '桌面接口不存在');
  const notOwned = await requestGit('status', { cwd }, otherDesktop);
  assert.equal(notOwned.status, 404);
  assert.equal(notOwned.json.msg, 'SSH 连接不存在');
  assert.equal(calls.length, 0);

  const result = await requestGit('status', { cwd });
  assert.equal(result.status, 200);
  const initial = result.json.data.repository;
  assert.equal(initial.root, root);
  assert.equal(initial.entries[0].unstaged, '?');
  const args = { cwd, root, version: initial.version, action: 'stage', scope: { kind: 'folder', path: 'src' } };
  const changed = await requestGit('index', args);
  assert.equal(changed.status, 200);
  const afterStage = changed.json.data.repository;
  assert.equal(afterStage.entries[0].staged, 'A');
  const stale = await requestGit('index', args);
  assert.equal(stale.status, 409);
  assert.equal(stale.json.data.code, 'GIT_SNAPSHOT_CHANGED');
  const undone = await requestGit('index', { ...args, version: afterStage.version, action: 'unstage', scope: { kind: 'files', paths: ['src/file.txt'] } });
  assert.equal(undone.status, 200);
  assert.equal(undone.json.data.repository.entries[0].staged, null);
  const history = await requestGit('history', { cwd, root, head, offset: 0 });
  assert.equal(history.status, 200);
  assert.equal(history.json.data.commits[0].message, 'Subject\n\nMessage\n');
  assert.equal(history.json.data.nextOffset, null);
  const detailBody = { cwd, root, commit: head };
  const deniedDetail = await requestGit('history', detailBody, otherDesktop);
  assert.equal(deniedDetail.status, 404);
  const detail = await requestGit('history', detailBody);
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.json.data, { files: [{ path: 'src/file.txt', status: 'A' }] });
  assert.deepEqual(calls.filter(({ operation }) => ['stage', 'unstage', 'history', 'commitFiles'].includes(operation)), [
    { operation: 'stage', args: [root, 'src/file.txt'] }, { operation: 'unstage', args: [root, 'src/file.txt'] },
    { operation: 'history', args: [root, head, '0'] }, { operation: 'commitFiles', args: [root, head] }
  ]);
  assert.equal(terminalUses, 0);
});

test('P-11 profile HTTP boolean validation, legacy defaults, update preservation and idempotent strategy replay', async (t) => {
  const h = trustHarness(t);
  const values = { label: 'entry', host: 'ubuntu.local', port: 22, username: 'ubuntu' };
  const owner = await h.desktop();
  for (const rememberHostKey of [null, 'false', 0, 1, {}, []]) {
    assert.equal((await h.request('/profiles', 'POST', { ...values, rememberHostKey })).status, 400);
    assert.equal((await h.request('/connection-attempts', 'POST', { ...values, label: undefined, rememberHostKey }, owner)).status, 400);
  }
  const legacy = (await h.request('/profiles', 'POST', values)).json.data;
  assert.equal(legacy.rememberHostKey, true);
  const created = await h.request('/profiles', 'POST', { ...values, rememberHostKey: false }, { 'Idempotency-Key': 'profile-false' });
  assert.equal(created.status, 201);
  const profile = created.json.data;
  const updated = await h.request(`/profiles/${profile.id}`, 'PUT', values);
  assert.equal(updated.json.data.rememberHostKey, false);
  await h.request(`/profiles/${profile.id}`, 'PUT', { ...values, rememberHostKey: true });
  const replay = await h.request('/profiles', 'POST', { ...values, rememberHostKey: false }, { 'Idempotency-Key': 'profile-false' });
  assert.equal(replay.json.data.rememberHostKey, false);
  assert.equal(replay.json.data.id, profile.id);
  assert.equal((await h.request('/profiles', 'POST', { ...values, rememberHostKey: true }, { 'Idempotency-Key': 'profile-false' })).status, 409);
  assert.equal((await h.request('/connection-attempts', 'POST', { ...values, label: undefined, profileId: profile.id, rememberHostKey: false }, owner)).status, 400);
  assert.equal(h.clients.length, 0);
});

for (const guest of [false, true]) test(`P-11 ${guest ? 'guest' : 'account'} false never writes new trust, true remembers only after SSH success, and existing records still block`, async (t) => {
  const h = trustHarness(t, { guest });
  const authorization = guest ? `Guest ${(await h.request('/guest-session', 'POST', {})).json.data.token}` : 'account';
  const owner = await h.desktop(authorization);
  let attempt = await h.start(owner, { rememberHostKey: false });
  assert.equal(attempt.state, 'awaiting-host-confirmation');
  assert.equal(h.clients[0].authAttempts.length, 0);
  await h.confirm(owner, attempt);
  assert.equal(h.repo.listHostTrust(owner.userId).length, 0);
  await h.authenticate(owner, attempt);
  assert.equal(attempt.state, 'connected');
  assert.equal(h.repo.listHostTrust(owner.userId).length, 0);
  const dto = (await h.request(`/connection-attempts/${attempt.attemptId}`, 'GET', undefined, owner)).json.data;
  assert.equal(dto.rememberHostKey, false);
  await h.request(`/connections/${attempt.connectionId}`, 'DELETE', undefined, owner);
  if (!guest) {
    attempt = await h.start(owner, { rememberHostKey: true });
    await h.confirm(owner, attempt);
    await h.authenticate(owner, attempt, 'incorrect');
    assert.equal(attempt.state, 'failed');
    assert.equal(h.repo.listHostTrust(owner.userId).length, 0);
  }
  attempt = await h.start(owner, { rememberHostKey: true });
  await h.confirm(owner, attempt);
  await h.request(`/connection-attempts/${attempt.attemptId}`, 'DELETE', undefined, owner);
  h.clients.at(-1).emit('ready');
  assert.equal(h.repo.listHostTrust(owner.userId).length, 0);
  attempt = await h.start(owner); // old request defaults true
  assert.equal(attempt.rememberHostKey, true);
  await h.confirm(owner, attempt);
  await h.authenticate(owner, attempt);
  const trusted = h.repo.listHostTrust(owner.userId)[0];
  assert.equal(Boolean(trusted), true);
  assert.equal(h.app.locals.db.prepare('SELECT count(*) AS n FROM host_trust').get().n, guest ? 0 : 1);
  await h.request(`/connections/${attempt.connectionId}`, 'DELETE', undefined, owner);
  attempt = await h.start(owner, { rememberHostKey: false });
  assert.equal(attempt.state, 'awaiting-password');
  await h.authenticate(owner, attempt);
  assert.deepEqual(h.repo.listHostTrust(owner.userId), [trusted]);
  await h.request(`/connections/${attempt.connectionId}`, 'DELETE', undefined, owner);
  h.fingerprint = 'SHA256:changed';
  attempt = await h.start(owner, { rememberHostKey: false });
  assert.equal(attempt.error.code, 'HOST_KEY_CHANGED');
  assert.equal(h.clients.at(-1).authAttempts.length, 0);
});

test('P-11 cloud attempts capture omitted false strategy before DNS and profile edits; false still fails concurrent conflicts/storage errors', async (t) => {
  const h = trustHarness(t);
  const owner = await h.desktop();
  const values = { label: 'profile', host: 'ubuntu.local', port: 22, username: 'ubuntu', rememberHostKey: false };
  const profile = h.repo.createProfile(owner.userId, values);
  let resolveDns;
  h.lookup = () => new Promise(resolve => { resolveDns = resolve; });
  const starting = h.request('/connection-attempts', 'POST', { ...values, label: undefined, rememberHostKey: undefined, profileId: profile.id }, owner);
  await new Promise(resolve => setImmediate(resolve));
  h.repo.updateProfile(owner.userId, profile.id, { ...values, rememberHostKey: true });
  resolveDns('192.168.1.50');
  const res = await starting;
  await new Promise(resolve => setImmediate(resolve));
  const attempt = h.manager.attempts.get(res.json.data.attemptId);
  assert.equal(res.json.data.rememberHostKey, false);
  await h.confirm(owner, attempt);
  h.repo.saveTrustedHost({ userId: owner.userId, canonicalHost: 'ubuntu.local', port: 22, algorithm: 'ssh-ed25519', fingerprint: 'SHA256:concurrent' });
  await h.authenticate(owner, attempt);
  assert.equal(attempt.error.code, 'HOST_KEY_CHANGED');
  assert.equal(attempt.connectionId, null);
  assert.equal(attempt.hostKey.knownFingerprint, 'SHA256:concurrent');
  h.lookup = async () => '192.168.1.50';
  const list = h.repo.listHostTrust;
  h.repo.listHostTrust = () => { throw new Error('read unavailable'); };
  const failedRead = await h.start(owner, { rememberHostKey: false });
  assert.equal(failedRead.error.code, 'HOST_TRUST_STORE_ERROR');
  h.repo.listHostTrust = list;
  const failingWrite = await h.start(owner, { port: 2222, rememberHostKey: false });
  await h.confirm(owner, failingWrite);
  h.repo.saveTrustedHost = () => { throw new Error('transaction unavailable'); };
  await h.authenticate(owner, failingWrite);
  assert.equal(failingWrite.error.code, 'HOST_TRUST_STORE_ERROR');
  assert.equal(failingWrite.connectionId, null);
});

test('P-11 reset requires owner/expected fingerprint, closes matching connections and cancels auth/DNS attempts without accepting late ready', async (t) => {
  const h = trustHarness(t);
  const connectedOwner = await h.desktop();
  const connected = await h.start(connectedOwner);
  await h.confirm(connectedOwner, connected);
  await h.authenticate(connectedOwner, connected);
  const trust = h.repo.listHostTrust(connectedOwner.userId)[0];
  const pendingOwner = await h.desktop();
  const pending = await h.start(pendingOwner, { rememberHostKey: false });
  h.holdReady = true;
  const authenticatingOwner = await h.desktop();
  const authenticating = await h.start(authenticatingOwner);
  await h.authenticate(authenticatingOwner, authenticating);
  const lateClient = h.clients.at(-1);
  assert.equal(authenticating.state, 'authenticating');
  const isolatedOwner = await h.desktop('other');
  const isolated = await h.start(isolatedOwner);
  let resolveDns;
  h.lookup = () => new Promise(resolve => { resolveDns = resolve; });
  const dnsOwner = await h.desktop();
  const dnsAttempt = h.request('/connection-attempts', 'POST', { host: 'ubuntu.local', port: 22, username: 'u' }, dnsOwner);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await h.request(`/host-trust/${trust.id}`, 'DELETE', { expectedFingerprint: trust.fingerprint }, { Authorization: 'other' })).status, 404);
  assert.equal((await h.request(`/host-trust/${trust.id}`, 'DELETE', { expectedFingerprint: 'wrong' })).status, 409);
  assert.equal(pending.state, 'awaiting-password');
  assert.equal((await h.request(`/host-trust/${trust.id}`, 'DELETE', { expectedFingerprint: trust.fingerprint })).status, 200);
  assert.equal(h.manager.connections.get(connected.connectionId).state, 'closed');
  assert.equal(pending.state, 'cancelled');
  assert.equal(authenticating.state, 'cancelled');
  lateClient.releaseReady();
  assert.equal(authenticating.connectionId, null);
  assert.equal(h.repo.listHostTrust(connectedOwner.userId).length, 0);
  assert.equal(isolated.state, 'awaiting-host-confirmation');
  resolveDns('192.168.1.50');
  assert.equal((await dnsAttempt).status, 409);
});

test('V-CONN & V-OWNER: 分阶段连接尝试、未确认指纹前绝不发送密码、指纹变化阻断、主人隔离与遗忘主机信任', async () => {
  const { desktopApp, cheryToken, aliceToken, createdClients } = await setupHarness();

  // 1. 创建桌面实例（带 Idempotency-Key 重放验证）
  const createDsk1 = await invokeApp(desktopApp, {
    method: 'POST',
    url: '/api/desktop/desktops',
    headers: {
      Authorization: cheryToken,
      'Idempotency-Key': 'idem-create-desktop-1'
    },
    body: { clientInstanceId: 'tab_001' }
  });
  assert.equal(createDsk1.status, 201);
  const desktopId = createDsk1.json.data.desktopId;

  const createDskReplay = await invokeApp(desktopApp, {
    method: 'POST',
    url: '/api/desktop/desktops',
    headers: {
      Authorization: cheryToken,
      'Idempotency-Key': 'idem-create-desktop-1'
    },
    body: { clientInstanceId: 'tab_001' }
  });
  assert.equal(createDskReplay.status, 201);
  assert.equal(createDskReplay.json.data.desktopId, desktopId);

  // 同键不同载荷返回 409 IDEMPOTENCY_CONFLICT
  const idemConflict = await invokeApp(desktopApp, {
    method: 'POST',
    url: '/api/desktop/desktops',
    headers: {
      Authorization: cheryToken,
      'Idempotency-Key': 'idem-create-desktop-1'
    },
    body: { clientInstanceId: 'tab_002_different' }
  });
  assert.equal(idemConflict.status, 409);
  assert.equal(idemConflict.json.data.code, 'IDEMPOTENCY_CONFLICT');

  // 2. 另一用户 alice 不能访问 chery 的 desktopId
  const aliceHijack = await invokeApp(desktopApp, {
    method: 'POST',
    url: `/api/desktop/desktops/${desktopId}/ws-tickets`,
    headers: { Authorization: aliceToken },
    body: {}
  });
  assert.equal(aliceHijack.status, 404);

  // 3. 创建连接档案（验证无密码字段）
  const prfRes = await invokeApp(desktopApp, {
    method: 'POST',
    url: '/api/desktop/profiles',
    headers: { Authorization: cheryToken },
    body: {
      label: 'Ubuntu 24 Server',
      host: 'ubuntu.local',
      port: 22,
      username: 'ubuntu'
    }
  });
  assert.equal(prfRes.status, 201);
  const profileId = prfRes.json.data.id;

  // 4. 发起首次连接尝试 -> 暂停在 awaiting-host-confirmation
  const attRes = await invokeApp(desktopApp, {
    method: 'POST',
    url: '/api/desktop/connection-attempts',
    headers: {
      Authorization: cheryToken,
      'X-Desktop-ID': desktopId
    },
    body: {
      profileId,
      host: 'ubuntu.local',
      port: 22,
      username: 'ubuntu'
    }
  });
  assert.equal(attRes.status, 202);
  const attemptId = attRes.json.data.attemptId;

  const getAtt1 = await invokeApp(desktopApp, {
    method: 'GET',
    url: `/api/desktop/connection-attempts/${attemptId}`,
    headers: {
      Authorization: cheryToken,
      'X-Desktop-ID': desktopId
    }
  });
  assert.equal(getAtt1.json.data.state, 'awaiting-host-confirmation');
  assert.equal(getAtt1.json.data.hostKey.fingerprint, 'SHA256:testHostFingerprint001');

  // 未确认指纹前尝试提交密码 -> 409 INVALID_STATE，且底层 SSH 未收到任何密码尝试
  const prematureAuth = await invokeApp(desktopApp, {
    method: 'POST',
    url: `/api/desktop/connection-attempts/${attemptId}/authenticate`,
    headers: {
      Authorization: cheryToken,
      'X-Desktop-ID': desktopId
    },
    body: { password: 'ubuntu-password-123' }
  });
  assert.equal(prematureAuth.status, 409);
  assert.equal(createdClients[0].authAttempts.length, 0);

  // 5. 确认指纹 -> 进入 awaiting-password -> 提交密码 -> connected
  const confirmRes = await invokeApp(desktopApp, {
    method: 'POST',
    url: `/api/desktop/connection-attempts/${attemptId}/confirm-host`,
    headers: {
      Authorization: cheryToken,
      'X-Desktop-ID': desktopId
    },
    body: {
      algorithm: 'ssh-ed25519',
      fingerprint: 'SHA256:testHostFingerprint001',
      accept: true
    }
  });
  assert.equal(confirmRes.status, 200);
  assert.equal(confirmRes.json.data.state, 'awaiting-password');

  const authRes = await invokeApp(desktopApp, {
    method: 'POST',
    url: `/api/desktop/connection-attempts/${attemptId}/authenticate`,
    headers: {
      Authorization: cheryToken,
      'X-Desktop-ID': desktopId
    },
    body: { password: 'ubuntu-password-123' }
  });
  assert.equal(authRes.status, 202);
  assert.equal(authRes.json.data.state, 'connected');
  const connectionId = authRes.json.data.connectionId;
  assert.ok(connectionId);

  // 6. 断开当前连接，模拟远端主机指纹变化 -> 立即阻断返回 HOST_KEY_CHANGED
  await invokeApp(desktopApp, {
    method: 'DELETE',
    url: `/api/desktop/connections/${connectionId}`,
    headers: {
      Authorization: cheryToken,
      'X-Desktop-ID': desktopId
    }
  });

  // 替换下一次 SSH 客户端指纹
  const origFactory = desktopApp.locals.connectionManager;
  assert.ok(origFactory);
  const changedHarness = await setupHarness({
    sshFactory: () =>
      createFakeSshClient({
        fingerprint: 'SHA256:DIFFERENT_HOST_KEY_999'
      })
  });
  // 先在 changedHarness 中写入旧信任
  changedHarness.desktopApp.locals.desktopRepo.saveTrustedHost({
    userId: createDsk1.json.data ? (await invokeApp(changedHarness.authApp, { method: 'GET', url: '/api/userinfo', headers: { Authorization: changedHarness.cheryToken } })).json.data.id : 'u1',
    canonicalHost: 'ubuntu.local',
    port: 22,
    algorithm: 'ssh-ed25519',
    fingerprint: 'SHA256:OLD_TRUSTED_KEY_001'
  });
  const dsk2Res = await invokeApp(changedHarness.desktopApp, {
    method: 'POST',
    url: '/api/desktop/desktops',
    headers: { Authorization: changedHarness.cheryToken },
    body: { clientInstanceId: 'tab_changed' }
  });
  const dsk2 = dsk2Res.json.data.desktopId;
  const attChanged = await invokeApp(changedHarness.desktopApp, {
    method: 'POST',
    url: '/api/desktop/connection-attempts',
    headers: {
      Authorization: changedHarness.cheryToken,
      'X-Desktop-ID': dsk2
    },
    body: {
      host: 'ubuntu.local',
      port: 22,
      username: 'ubuntu'
    }
  });
  const checkChanged = await invokeApp(changedHarness.desktopApp, {
    method: 'GET',
    url: `/api/desktop/connection-attempts/${attChanged.json.data.attemptId}`,
    headers: {
      Authorization: changedHarness.cheryToken,
      'X-Desktop-ID': dsk2
    }
  });
  assert.equal(checkChanged.json.data.state, 'failed');
  assert.equal(checkChanged.json.data.error.code, 'HOST_KEY_CHANGED');
  assert.equal(
    checkChanged.json.data.hostKey.knownFingerprint,
    'SHA256:OLD_TRUSTED_KEY_001'
  );

  // 显式遗忘旧信任后可重新连接
  const trustList = await invokeApp(changedHarness.desktopApp, {
    method: 'GET',
    url: '/api/desktop/host-trust?host=ubuntu.local&port=22',
    headers: { Authorization: changedHarness.cheryToken }
  });
  assert.equal(trustList.json.data.items.length, 1);
  const delTrust = await invokeApp(changedHarness.desktopApp, {
    method: 'DELETE',
    url: `/api/desktop/host-trust/${trustList.json.data.items[0].id}`,
    headers: { Authorization: changedHarness.cheryToken },
    body: { expectedFingerprint: 'SHA256:OLD_TRUSTED_KEY_001' }
  });
  assert.equal(delTrust.status, 200);

  desktopApp.shutdown();
  changedHarness.desktopApp.shutdown();
});

test('V-TERM, V-FILES, V-EDIT, V-TRANSFER & V-SYS: 终端背压/ACK、SFTP 目录/原子保存/冲突保留、分块上传、票据流式下载与 Ubuntu helper 系统动作', async (t) => {
  const { desktopApp, cheryToken } = await setupHarness();
  t.after(() => desktopApp.shutdown());

  const dskRes = await invokeApp(desktopApp, {
    method: 'POST',
    url: '/api/desktop/desktops',
    headers: { Authorization: cheryToken },
    body: { clientInstanceId: 'tab_full_e2e' }
  });
  const desktopId = dskRes.json.data.desktopId;

  const attRes = await invokeApp(desktopApp, {
    method: 'POST',
    url: '/api/desktop/connection-attempts',
    headers: { Authorization: cheryToken, 'X-Desktop-ID': desktopId },
    body: { host: 'ubuntu.local', port: 22, username: 'ubuntu' }
  });
  const attemptId = attRes.json.data.attemptId;

  await invokeApp(desktopApp, {
    method: 'POST',
    url: `/api/desktop/connection-attempts/${attemptId}/confirm-host`,
    headers: { Authorization: cheryToken, 'X-Desktop-ID': desktopId },
    body: {
      algorithm: 'ssh-ed25519',
      fingerprint: 'SHA256:testHostFingerprint001',
      accept: true
    }
  });

  const authRes = await invokeApp(desktopApp, {
    method: 'POST',
    url: `/api/desktop/connection-attempts/${attemptId}/authenticate`,
    headers: { Authorization: cheryToken, 'X-Desktop-ID': desktopId },
    body: { password: 'ubuntu-password-123' }
  });
  const connectionId = authRes.json.data.connectionId;

  // 等待异步 capability 探测完成
  await new Promise((r) => setTimeout(r, 150));

  // 1. V-TERM: 创建终端、WS 票据认证、输入序号校验与 ACK 背压
  const wsTicketRes = await invokeApp(desktopApp, {
    method: 'POST',
    url: `/api/desktop/desktops/${desktopId}/ws-tickets`,
    headers: { Authorization: cheryToken },
    body: {}
  });
  assert.equal(wsTicketRes.status, 200);
  const wsTicket = wsTicketRes.json.data.ticket;

  const sentWsFrames = [];
  const fakeWs = {
    readyState: 1,
    bufferedAmount: 0,
    send(str) {
      sentWsFrames.push(JSON.parse(str));
    },
    close() {
      this.readyState = 3;
    }
  };
  const wsState = { authenticated: false, desktopId: null, entry: null, authTimer: null };
  await desktopApp.locals.wsServer.handleClientMessage(
    fakeWs,
    wsState,
    Buffer.from(JSON.stringify({ v: 1, type: 'authenticate', ticket: wsTicket })),
    false
  );
  assert.equal(wsState.authenticated, true);
  assert.equal(sentWsFrames[0].type, 'ready');

  const createTermRes = await invokeApp(desktopApp, {
    method: 'POST',
    url: `/api/desktop/connections/${connectionId}/terminals`,
    headers: { Authorization: cheryToken, 'X-Desktop-ID': desktopId },
    body: { cols: 100, rows: 30 }
  });
  assert.equal(createTermRes.status, 202);
  const terminalId = createTermRes.json.data.terminalId;

  await new Promise((r) => setTimeout(r, 20));
  const readyFrame = sentWsFrames.find((f) => f.type === 'terminal.ready');
  assert.ok(readyFrame);

  // 发送 inputSeq=1 成功并收到 terminal.output
  await desktopApp.locals.wsServer.handleClientMessage(
    fakeWs,
    wsState,
    Buffer.from(
      JSON.stringify({
        v: 1,
        type: 'terminal.input',
        connectionId,
        terminalId,
        payload: { inputSeq: 1, data: 'ls -la\n' }
      })
    ),
    false
  );
  const outFrame = sentWsFrames.find((f) => f.type === 'terminal.output');
  assert.ok(outFrame);
  assert.equal(
    Buffer.from(outFrame.payload.dataBase64, 'base64').toString('utf8'),
    'ECHO:ls -la\n'
  );

  // 确认 ACK
  await desktopApp.locals.wsServer.handleClientMessage(
    fakeWs,
    wsState,
    Buffer.from(
      JSON.stringify({
        v: 1,
        type: 'terminal.ack',
        connectionId,
        terminalId,
        payload: { outputSeq: outFrame.payload.outputSeq, processedBytes: outFrame.payload.byteLength }
      })
    ),
    false
  );

  // 2. V-FILES: 快捷目录发现、目录浏览、排序与图片预览
  const shortcutsRes = await invokeApp(desktopApp, {
    method: 'GET',
    url: `/api/desktop/connections/${connectionId}/files/shortcuts`,
    headers: { Authorization: cheryToken, 'X-Desktop-ID': desktopId }
  });
  assert.equal(shortcutsRes.status, 200);
  assert.equal(shortcutsRes.json.data.homePath, '/home/ubuntu');
  assert.equal(shortcutsRes.json.data.desktopPath, '/home/ubuntu/Desktop');
  assert.deepEqual(
    shortcutsRes.json.data.directories.map((d) => d.id),
    ['home', 'desktop', 'docker', 'root']
  );

  const listDirRes = await invokeApp(desktopApp, {
    method: 'GET',
    url: `/api/desktop/connections/${connectionId}/files?sort=name&order=asc`,
    headers: { Authorization: cheryToken, 'X-Desktop-ID': desktopId }
  });
  assert.equal(listDirRes.status, 200);
  assert.equal(listDirRes.json.data.path, '/home/ubuntu');
  assert.equal(listDirRes.json.data.entries[0].kind, 'directory');
  assert.equal(listDirRes.json.data.entries[0].name, 'configs');
  assert.deepEqual(
    listDirRes.json.data.entries.filter((e) => e.kind === 'directory').map((e) => e.name),
    ['configs', 'Desktop', 'Docker']
  );
  assert.deepEqual(listDirRes.json.data.directoryCounts, { totalCount: 5, fileCount: 1, directoryCount: 3, otherCount: 1 });

  const entryRequest = { method: 'POST', url: `/api/desktop/connections/${connectionId}/files/entries`,
    headers: { Authorization: cheryToken, 'X-Desktop-ID': desktopId, 'Idempotency-Key': 'create-entry-once' },
    body: { directory: '/home/ubuntu/configs', name: 'created-by-api.txt', kind: 'file' } };
  assert.equal((await invokeApp(desktopApp, { ...entryRequest, headers: { 'X-Desktop-ID': desktopId } })).status, 401);
  assert.equal((await invokeApp(desktopApp, { ...entryRequest, headers: { Authorization: cheryToken, 'X-Desktop-ID': desktopId } })).status, 400);
  const createdEntry = await invokeApp(desktopApp, entryRequest);
  assert.equal(createdEntry.status, 201);
  assert.equal(createdEntry.json.data.state, 'succeeded');
  assert.equal(createdEntry.json.data.result.entry.size, '0');
  const replay = await invokeApp(desktopApp, entryRequest);
  assert.equal(replay.json.data.operationId, createdEntry.json.data.operationId);
  const changedPayload = await invokeApp(desktopApp, { ...entryRequest, body: { ...entryRequest.body, name: 'different.txt' } });
  assert.equal(changedPayload.json.data.code, 'IDEMPOTENCY_CONFLICT');
  const sameName = await invokeApp(desktopApp, { ...entryRequest, headers: { ...entryRequest.headers, 'Idempotency-Key': 'different-request' } });
  assert.equal(sameName.status, 409);
  assert.equal(sameName.json.data.code, 'FILE_CONFLICT');

  const previewRes = await invokeApp(desktopApp, {
    method: 'POST',
    url: `/api/desktop/connections/${connectionId}/files/preview`,
    headers: { Authorization: cheryToken, 'X-Desktop-ID': desktopId },
    body: { path: '/home/ubuntu/logo.png', kind: 'image' }
  });
  assert.equal(previewRes.status, 200);
  assert.equal(previewRes.headers['content-type'], 'image/png');
  assert.equal(previewRes.headers['x-image-width'], '16');

  // 3. V-EDIT: 读取 CRLF 文本、保存并保留换行、旧 baseVersion 冲突检测
  const readTxt = await invokeApp(desktopApp, {
    method: 'POST',
    url: `/api/desktop/connections/${connectionId}/files/text`,
    headers: { Authorization: cheryToken, 'X-Desktop-ID': desktopId },
    body: { path: '/home/ubuntu/configs/app.conf' }
  });
  assert.equal(readTxt.status, 200);
  assert.equal(readTxt.json.data.newline, 'crlf');
  assert.equal(readTxt.json.data.versionStrength, 'content-hash');
  const v1 = readTxt.json.data.version;

  const saveTxt = await invokeApp(desktopApp, {
    method: 'PUT',
    url: `/api/desktop/connections/${connectionId}/files/text`,
    headers: { Authorization: cheryToken, 'X-Desktop-ID': desktopId },
    body: {
      path: '/home/ubuntu/configs/app.conf',
      baseVersion: v1,
      text: 'port=9090\nhost=0.0.0.0\n',
      bom: false,
      newline: 'crlf'
    }
  });
  assert.equal(saveTxt.status, 202);
  assert.equal(saveTxt.json.data.state, 'succeeded');
  const v2 = saveTxt.json.data.result.newVersion;
  assert.notEqual(v2, v1);

  // 使用过期 v1 再次保存 -> 409 FILE_CONFLICT 且返回 currentVersion: v2
  const conflictSave = await invokeApp(desktopApp, {
    method: 'PUT',
    url: `/api/desktop/connections/${connectionId}/files/text`,
    headers: { Authorization: cheryToken, 'X-Desktop-ID': desktopId },
    body: {
      path: '/home/ubuntu/configs/app.conf',
      baseVersion: v1,
      text: 'port=7070\n',
      bom: false,
      newline: 'crlf'
    }
  });
  assert.equal(conflictSave.status, 409);
  assert.equal(conflictSave.json.data.code, 'FILE_CONFLICT');
  assert.equal(conflictSave.json.data.details.currentVersion, v2);

  // 4. V-TRANSFER: 分块上传（含同块重试幂等）与短票据流式下载
  const uploadPayload = Buffer.from('Hello Ubuntu 24 Headless Upload Stream!\n', 'utf8');
  const uploadSha256 = crypto.createHash('sha256').update(uploadPayload).digest('hex');

  const initUpload = await invokeApp(desktopApp, {
    method: 'POST',
    url: `/api/desktop/connections/${connectionId}/uploads`,
    headers: { Authorization: cheryToken, 'X-Desktop-ID': desktopId },
    body: {
      directory: '/home/ubuntu/configs',
      name: 'uploaded.txt',
      size: String(uploadPayload.length),
      conflict: 'reject'
    }
  });
  assert.equal(initUpload.status, 201);
  const uploadOpId = initUpload.json.data.operation.operationId;

  const mp = buildMultipartChunk({
    offset: '0',
    sha256: uploadSha256,
    chunkBuffer: uploadPayload
  });
  const chunkRes1 = await invokeApp(desktopApp, {
    method: 'PUT',
    url: `/api/desktop/uploads/${uploadOpId}/chunks`,
    headers: {
      Authorization: cheryToken,
      'X-Desktop-ID': desktopId,
      'Content-Type': mp.contentType
    },
    rawBuffer: mp.buffer
  });
  assert.equal(chunkRes1.status, 200);
  assert.equal(chunkRes1.json.data.nextOffset, String(uploadPayload.length));

  // 重试同一分块 -> 幂等返回相同 nextOffset
  const chunkResRetry = await invokeApp(desktopApp, {
    method: 'PUT',
    url: `/api/desktop/uploads/${uploadOpId}/chunks`,
    headers: {
      Authorization: cheryToken,
      'X-Desktop-ID': desktopId,
      'Content-Type': mp.contentType
    },
    rawBuffer: mp.buffer
  });
  assert.equal(chunkResRetry.status, 200);
  assert.equal(chunkResRetry.json.data.nextOffset, String(uploadPayload.length));

  const completeUp = await invokeApp(desktopApp, {
    method: 'POST',
    url: `/api/desktop/uploads/${uploadOpId}/complete`,
    headers: { Authorization: cheryToken, 'X-Desktop-ID': desktopId },
    body: {
      size: String(uploadPayload.length),
      sha256: uploadSha256
    }
  });
  assert.equal(completeUp.status, 202);
  assert.equal(completeUp.json.data.state, 'succeeded');

  // 创建下载并消费一次性票据
  const createDl = await invokeApp(desktopApp, {
    method: 'POST',
    url: `/api/desktop/connections/${connectionId}/downloads`,
    headers: { Authorization: cheryToken, 'X-Desktop-ID': desktopId },
    body: { path: '/home/ubuntu/configs/uploaded.txt' }
  });
  assert.equal(createDl.status, 201);
  const dlOpId = createDl.json.data.operation.operationId;
  const dlTicket = createDl.json.data.ticket;

  const streamDl = await invokeApp(desktopApp, {
    method: 'POST',
    url: `/api/desktop/downloads/${dlOpId}/content`,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `ticket=${encodeURIComponent(dlTicket)}`
  });
  assert.equal(streamDl.status, 200, streamDl.text);
  assert.equal(streamDl.text, uploadPayload.toString('utf8'));

  // 重复使用同一一次性下载票据 -> 410 TICKET_EXPIRED
  const replayDl = await invokeApp(desktopApp, {
    method: 'POST',
    url: `/api/desktop/downloads/${dlOpId}/content`,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `ticket=${encodeURIComponent(dlTicket)}`
  });
  assert.equal(replayDl.status, 410);

  // 下载任务状态为 sent-to-browser
  const dlOpState = await invokeApp(desktopApp, {
    method: 'GET',
    url: `/api/desktop/operations/${dlOpId}`,
    headers: { Authorization: cheryToken, 'X-Desktop-ID': desktopId }
  });
  assert.equal(dlOpState.json.data.state, 'sent-to-browser');

  // 5. V-SYS: Ubuntu Python helper 状态读取、Wi-Fi checkpoint 切网确认、蓝牙配对挑战与音量控制
  const audioState = await invokeApp(desktopApp, {
    method: 'GET',
    url: `/api/desktop/connections/${connectionId}/system/state?section=audio`,
    headers: { Authorization: cheryToken, 'X-Desktop-ID': desktopId }
  });
  assert.equal(audioState.status, 200);
  assert.equal(audioState.json.data.defaultSink.id, '42');

  // 修改音量并验证写后读回及过期 sinkSerial 阻断
  const setVol = await invokeApp(desktopApp, {
    method: 'POST',
    url: `/api/desktop/connections/${connectionId}/system/actions`,
    headers: { Authorization: cheryToken, 'X-Desktop-ID': desktopId },
    body: {
      action: 'audio.set-volume',
      params: { sinkId: '42', sinkSerial: 'sink_serial_42', volumePercent: 80 }
    }
  });
  assert.equal(setVol.status, 202);
  assert.equal(setVol.json.data.state, 'succeeded');
  assert.equal(setVol.json.data.result.volumePercent, 80);

  const staleSinkVol = await invokeApp(desktopApp, {
    method: 'POST',
    url: `/api/desktop/connections/${connectionId}/system/actions`,
    headers: { Authorization: cheryToken, 'X-Desktop-ID': desktopId },
    body: {
      action: 'audio.set-volume',
      params: { sinkId: '42', sinkSerial: 'wrong_serial', volumePercent: 50 }
    }
  });
  assert.equal(staleSinkVol.status, 409);
  assert.equal(staleSinkVol.json.data.code, 'DEVICE_CHANGED');

  // 未声明 checkpoint 事务协议的 helper 不得执行 Wi-Fi 切换
  const wifiConn = await invokeApp(desktopApp, {
    method: 'POST',
    url: `/api/desktop/connections/${connectionId}/system/actions`,
    headers: { Authorization: cheryToken, 'X-Desktop-ID': desktopId },
    body: {
      action: 'network.connect',
      params: {
        adapterId: 'wlan0',
        networkId: 'net_guest_open',
        remember: false
      }
    }
  });
  assert.equal(wifiConn.status, 503);
  assert.equal(wifiConn.json.data.code, 'CHECKPOINT_UNAVAILABLE');

  // 蓝牙配对产生 challenge.created 事件并接受挑战
  const btPair = await invokeApp(desktopApp, {
    method: 'POST',
    url: `/api/desktop/connections/${connectionId}/system/actions`,
    headers: { Authorization: cheryToken, 'X-Desktop-ID': desktopId },
    body: {
      action: 'bluetooth.pair',
      params: { adapterId: 'hci0', deviceId: 'dev_speaker_01' }
    }
  });
  assert.equal(btPair.status, 202);
  const btOpId = btPair.json.data.operationId;
  const challengeFrame = sentWsFrames.find(
    (f) => f.type === 'challenge.created' && f.operationId === btOpId
  );
  assert.ok(challengeFrame);

  const respondChallenge = await invokeApp(desktopApp, {
    method: 'POST',
    url: `/api/desktop/operations/${btOpId}/challenges/${challengeFrame.payload.challengeId}/respond`,
    headers: { Authorization: cheryToken, 'X-Desktop-ID': desktopId },
    body: { decision: 'accept' }
  });
  assert.equal(respondChallenge.status, 200);
  assert.equal(respondChallenge.json.data.state, 'succeeded');
  assert.equal(respondChallenge.json.data.result.paired, true);

  desktopApp.shutdown();
});

test('V-ARCH: 配置边界检查与发布包构建产物包含 desktop 及 start:desktop', () => {
  assert.throws(
    () =>
      loadDesktopConfig({
        terminalOutputLowBytes: 2000000,
        terminalOutputHighBytes: 1000000
      }),
    /Invalid terminal backpressure watermarks/
  );

  const pkgPath = path.resolve(__dirname, '../../package.json');
  const rawPkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  assert.equal(rawPkg.scripts['start:desktop'], 'node ./desktop/bin/www.js');
});

function fileHarness(overrides = {}) {
  const sftp = createInMemorySftp();
  const tasks = new Map();
  const handlers = new Map();
  const temps = new Map();
  const owner = { userId: 'u', siteSessionId: 's', desktopId: 'd' };
  const conn = { state: 'connected', connectionId: 'c', desktopId: 'd', userId: 'u', username: 'ubuntu', targetIdentity: 'target', supportsPosixRename: true };
  let next = 0;
  const service = createFileService({ config: loadDesktopConfig({ activeTransfersPerConnection: 1, ...overrides }),
    connectionManager: { getConnectionForOwner: () => conn, ensureSftp: async () => sftp,
      desktops: new Map([['d', { state: 'open', accessToken: 'token' }]]) },
    desktopRepo: { registerTemporaryFile: (data) => temps.set(data.operationId, data),
      markTemporaryFileCleaned: ({ operationId, state }) => { const item = temps.get(operationId); if (item) item.state = state || 'cleaned'; },
      getOperationRaw: (id) => tasks.get(id) },
    taskRegistry: { createTask: (data) => { const op = { ...data, operationId: `o${++next}` }; tasks.set(op.operationId, op); return op; },
      updateTask: (id, patch) => { const op = { ...tasks.get(id), ...patch }; tasks.set(id, op); return op; },
      registerRuntimeHandler: (id, handler) => handlers.set(id, handler) }
  });
  return { service, sftp, tasks, handlers, temps, owner, conn };
}

test('save as creates without overwriting and requires the observed content version', async () => {
  const h = fileHarness();
  const target = '/home/ubuntu/configs/new.txt';
  const created = await h.service.saveTextDocument('c', h.owner, { path: target, baseVersion: null, text: 'first', createOrReplace: true });
  assert.equal(created.state, 'succeeded');
  assert.equal(h.sftp._files.get(target).content.toString(), 'first');
  await assert.rejects(h.service.saveTextDocument('c', h.owner, { path: target, baseVersion: null, text: 'unsafe', createOrReplace: true }), { code: 'FILE_CONFLICT' });
  await assert.rejects(h.service.saveTextDocument('c', h.owner, { path: target, baseVersion: 'stale', text: 'unsafe', createOrReplace: true }), { code: 'FILE_CONFLICT' });
  const observed = await h.service.readTextDocument('c', h.owner, target);
  const saved = await h.service.saveTextDocument('c', h.owner, { path: target, baseVersion: observed.version, text: 'confirmed', createOrReplace: true });
  assert.equal(saved.state, 'succeeded');
  assert.equal(h.sftp._files.get(target).content.toString(), 'confirmed');
});

test('save as does not replace a file created concurrently', async () => {
  const h = fileHarness();
  const target = '/home/ubuntu/configs/race.txt';
  const rename = h.sftp.rename.bind(h.sftp);
  h.sftp.rename = (src, dest, cb) => {
    h.sftp._files.set(dest, { content: Buffer.from('other'), mode: 0o100644, mtime: 1, uid: 1000, gid: 1000 });
    rename(src, dest, cb);
  };
  await assert.rejects(h.service.saveTextDocument('c', h.owner, { path: target, baseVersion: null, text: 'draft', createOrReplace: true }));
  assert.equal(h.sftp._files.get(target).content.toString(), 'other');
});

test('shortcut discovery follows remote locale and distinguishes missing directories from probe failures', async () => {
  const h = fileHarness();
  h.conn.homePath = '/home/ubuntu';
  h.sftp._files.set('/etc/default/locale', { content: Buffer.from('LANG="zh_CN.UTF-8"\n'), mode: 0o100644, mtime: 1, uid: 0, gid: 0 });
  const stat = h.sftp.stat.bind(h.sftp);
  h.sftp.stat = (p, cb) => p.endsWith('/Downloads') ? cb(Object.assign(new Error('Permission denied'), { code: 3 })) : stat(p, cb);
  const result = await h.service.discoverShortcuts('c', h.owner);
  assert.equal(result.language, 'zh');
  assert.equal(result.locale, 'zh_CN.UTF-8');
  assert.equal(result.directories.find(dir => dir.id === 'home').label, '用户目录');
  assert.equal(result.directories.find(dir => dir.id === 'desktop').path, '/home/ubuntu/Desktop');
  assert.equal(result.directories.find(dir => dir.id === 'downloads').availability, 'unknown');
  assert.equal(result.directories.find(dir => dir.id === 'downloads').path, '');
  assert.equal(result.missingIds.includes('downloads'), false);
  assert.equal(result.missingIds.includes('documents'), true);
  assert.equal(result.directories.some(dir => dir.id === 'docker'), true);
  h.sftp._files.delete('/etc/default/locale');
  const english = await h.service.discoverShortcuts('c', h.owner);
  assert.equal(english.language, 'en');
  assert.equal(english.directories.find(dir => dir.id === 'home').label, 'Home');
});

test('standard shortcuts retain existing shared paths and inaccessible XDG config is not proof of absence', async () => {
  const h = fileHarness();
  h.conn.homePath = '/home/ubuntu';
  const configPath = '/home/ubuntu/.config/user-dirs.dirs';
  h.sftp._files.set(configPath, { content: Buffer.from('XDG_DOCUMENTS_DIR="$HOME/Desktop"\n'), mode: 0o100644, mtime: 1, uid: 1000, gid: 1000 });
  const shared = await h.service.discoverShortcuts('c', h.owner);
  assert.equal(shared.directories.find(dir => dir.id === 'documents').path, '/home/ubuntu/Desktop');
  assert.equal(shared.missingIds.includes('documents'), false);
  const open = h.sftp.open.bind(h.sftp);
  h.sftp.open = (p, flags, mode, cb) => p === configPath ? cb(Object.assign(new Error('denied'), { code: 3 })) : open(p, flags, mode, cb);
  const uncertain = await h.service.discoverShortcuts('c', h.owner);
  assert.equal(uncertain.directories.find(dir => dir.id === 'documents').availability, 'unknown');
  assert.equal(uncertain.missingIds.includes('documents'), false);
});

test('directory READDIR accepts protocol EOF, retains dot-only batches and closes handles on real errors', async () => {
  const h = fileHarness();
  const readdir = h.sftp.readdir.bind(h.sftp);
  let reads = 0, closes = 0;
  const close = h.sftp.close.bind(h.sftp);
  h.sftp.close = (...args) => { closes++; close(...args); };
  h.sftp.readdir = (handle, options, cb) => {
    if (++reads === 1) return cb(null, [{ filename: '.', attrs: { mode: 0o40755 } }, { filename: '..', attrs: { mode: 0o40755 } }]);
    readdir(handle, options, cb);
  };
  const page = await h.service.listDirectory('c', h.owner, { path: '/home/ubuntu/configs' });
  assert.equal(reads, 3);
  assert.equal(page.entries.some(entry => entry.name === 'app.conf'), true);
  assert.equal(closes, 1);
  h.sftp.readdir = (_handle, _options, cb) => cb(Object.assign(new Error('Permission denied'), { code: 3 }));
  await assert.rejects(h.service.listDirectory('c', h.owner, { path: '/home/ubuntu/configs' }), { code: 'PERMISSION_DENIED' });
  assert.equal(closes, 2);
  h.sftp.readdir = (_handle, _options, cb) => cb(Object.assign(new Error('transport lost'), { code: 7 }));
  await assert.rejects(h.service.listDirectory('c', h.owner, { path: '/home/ubuntu/configs' }), /transport lost/);
  assert.equal(closes, 3);
});

test('directory counts cover the complete snapshot before name filtering, including hidden and special entries', async () => {
  const h = fileHarness({ directoryPageSize: 1 });
  const path = '/home/ubuntu';
  h.sftp._files.set(`${path}/.hidden`, { ...h.sftp._files.get(`${path}/logo.png`) });
  const first = await h.service.listDirectory('c', h.owner, { path });
  assert.equal(first.entries.length, 1);
  assert.equal(first.directoryCounts.totalCount, first.totalCount);
  assert.equal(first.directoryCounts.fileCount + first.directoryCounts.directoryCount + first.directoryCounts.otherCount, first.totalCount);
  const second = await h.service.listDirectory('c', h.owner, { path, cursor: first.nextCursor });
  assert.deepEqual(second.directoryCounts, first.directoryCounts);
  const filtered = await h.service.listDirectory('c', h.owner, { path, filter: 'logo.png' });
  assert.equal(filtered.totalCount, 1);
  assert.deepEqual(filtered.directoryCounts, first.directoryCounts);
  const hidden = await h.service.listDirectory('c', h.owner, { path, hidden: '1' });
  assert.equal(hidden.directoryCounts.fileCount, first.directoryCounts.fileCount + 1);
  h.sftp._dirs.add(`${path}/new-from-terminal`);
  const refreshed = await h.service.listDirectory('c', h.owner, { path });
  assert.notEqual(refreshed.snapshotId, first.snapshotId);
  assert.equal(refreshed.directoryCounts.directoryCount, first.directoryCounts.directoryCount + 1);
});

test('new entries are exclusive, single-level, non-overwriting and visible after a fresh enumeration', async () => {
  const h = fileHarness();
  const directory = '/home/ubuntu/configs';
  const created = await h.service.createEntry('c', h.owner, { directory, name: '中文 空文件.txt', kind: 'file' });
  assert.equal(created.state, 'succeeded');
  assert.equal(created.cancellable, false);
  assert.equal(created.result.entry.size, '0');
  const folder = await h.service.createEntry('c', h.owner, { directory, name: '新文件夹', kind: 'directory' });
  assert.equal(folder.result.entry.kind, 'directory');
  const empty = await h.service.listDirectory('c', h.owner, { path: folder.result.path });
  assert.equal(empty.totalCount, 0);
  for (const name of ['app.conf', '新文件夹']) {
    await assert.rejects(h.service.createEntry('c', h.owner, { directory, name, kind: 'file' }), { code: 'FILE_CONFLICT' });
  }
  await assert.rejects(h.service.createEntry('c', h.owner, { directory: '/home/ubuntu', name: 'broken-link', kind: 'directory' }), { code: 'FILE_CONFLICT' });
  for (const name of ['a/b', '.', '..', '', 'bad\0name']) {
    await assert.rejects(h.service.createEntry('c', h.owner, { directory, name, kind: 'directory' }), { code: 'INVALID_INPUT' });
  }
  await assert.rejects(h.service.createEntry('c', h.owner, { directory: '/missing', name: 'a', kind: 'file' }), { code: 'RESOURCE_NOT_FOUND' });
  const results = await Promise.allSettled([1, 2].map(() => h.service.createEntry('c', h.owner, { directory, name: 'race.txt', kind: 'file' })));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'FILE_CONFLICT');
});

test('creation readback or acknowledgement loss stays unknown and never deletes or repeats the write', async () => {
  for (const failure of ['readback', 'ack', 'generic-status']) {
    const h = fileHarness();
    const target = '/home/ubuntu/configs/uncertain.txt';
    let writes = 0;
    const open = h.sftp.open.bind(h.sftp);
    const lstat = h.sftp.lstat.bind(h.sftp);
    h.sftp.open = (...args) => {
      writes++;
      const cb = args.pop();
      open(...args, (err, handle) => {
        h.sftp.lstat = (p, done) => p === target ? done(new Error('readback lost')) : lstat(p, done);
        if (failure === 'readback') return cb(err, handle);
        cb(Object.assign(new Error('creation acknowledgement lost'), failure === 'generic-status' ? { code: 4 } : {}));
      });
    };
    const op = await h.service.createEntry('c', h.owner, { directory: '/home/ubuntu/configs', name: 'uncertain.txt', kind: 'file' });
    assert.equal(op.state, 'unknown');
    assert.equal(op.result.path, target);
    assert.equal(h.sftp._files.has(target), true);
    assert.equal(writes, 1);
  }
  const h = fileHarness();
  h.sftp.open = (_p, _flags, _mode, cb) => cb(Object.assign(new Error('Permission denied'), { code: 3 }));
  await assert.rejects(h.service.createEntry('c', h.owner, { directory: '/home/ubuntu/configs', name: 'denied', kind: 'file' }), { code: 'PERMISSION_DENIED' });
  assert.equal([...h.tasks.values()][0].state, 'failed');
});

test('exclusive creation preserves an external race winner, and a changed directory alias is rejected before mutation', async () => {
  const h = fileHarness();
  const target = '/home/ubuntu/configs/external-race.txt';
  const open = h.sftp.open.bind(h.sftp);
  h.sftp.open = (p, flags, mode, cb) => {
    assert.equal(flags, 'wx');
    h.sftp._files.set(p, { content: Buffer.from('external winner'), mode: 0o100640, mtime: 1710000000 });
    open(p, flags, mode, cb);
  };
  await assert.rejects(h.service.createEntry('c', h.owner, { directory: '/home/ubuntu/configs', name: 'external-race.txt', kind: 'file' }), { code: 'FILE_CONFLICT' });
  assert.equal(h.sftp._files.get(target).content.toString(), 'external winner');
  const alias = fileHarness();
  let resolutions = 0, writes = 0;
  alias.sftp.realpath = (_p, cb) => cb(null, ++resolutions === 1 ? '/home/ubuntu/configs' : '/changed-directory');
  alias.sftp.mkdir = (_p, _attrs, _cb) => { writes++; };
  await assert.rejects(alias.service.createEntry('c', alias.owner, { directory: '/home/ubuntu/configs', name: 'new-folder', kind: 'directory' }), { code: 'FILE_CONFLICT' });
  assert.equal(writes, 0);
  assert.equal([...alias.tasks.values()][0].state, 'failed');
});

test('transfer creation reserves capacity across asynchronous SFTP initialization', async () => {
  const h = fileHarness();
  const params = { directory: '/home/ubuntu/configs', name: 'one.txt', size: '1', conflict: 'reject' };
  const results = await Promise.allSettled([h.service.createUpload('c', h.owner, params), h.service.createUpload('c', h.owner, { ...params, name: 'two.txt' })]);
  assert.equal(results[0].status, 'fulfilled');
  assert.equal(results[1].reason.code, 'LIMIT_EXCEEDED');
  assert.equal([...h.sftp._files.keys()].filter((p) => p.includes('.chery-upload-')).length, 1);
  await h.handlers.get(results[0].value.operation.operationId).cancel();
  assert.equal([...h.sftp._files.keys()].filter((p) => p.includes('.chery-upload-')).length, 0);
});

test('cancel during an in-flight upload write cannot revive progress or commit a file', async () => {
  const h = fileHarness();
  const { operation } = await h.service.createUpload('c', h.owner, { directory: '/home/ubuntu/configs', name: 'cancel.txt', size: '3', conflict: 'reject' });
  let release;
  let started;
  const writing = new Promise((resolve) => { started = resolve; });
  const original = h.sftp.write.bind(h.sftp);
  h.sftp.write = (...args) => { const cb = args.pop(); original(...args, (err) => { release = () => cb(err); started(); }); };
  const mp = buildMultipartChunk({ offset: '0', sha256: crypto.createHash('sha256').update('abc').digest('hex'), chunkBuffer: Buffer.from('abc') });
  const req = new EventEmitter(); req.headers = { 'content-type': mp.contentType }; req._rawMultipartBuffer = mp.buffer;
  const chunk = h.service.uploadChunk(operation.operationId, h.owner, req);
  const rejected = assert.rejects(chunk, { code: 'INVALID_STATE' });
  await writing;
  await assert.rejects(h.service.completeUpload(operation.operationId, h.owner, { size: '3', sha256: 'a'.repeat(64) }), { code: 'RESOURCE_BUSY' });
  await h.handlers.get(operation.operationId).cancel();
  release();
  await rejected;
  assert.equal(h.tasks.get(operation.operationId).state, 'cancelled');
  assert.equal(h.sftp._files.has('/home/ubuntu/configs/cancel.txt'), false);
});

test('upload commit with failed readback is unknown, never reported as a safe failure', async () => {
  const h = fileHarness();
  const target = '/home/ubuntu/configs/empty.txt';
  const { operation } = await h.service.createUpload('c', h.owner, { directory: '/home/ubuntu/configs', name: 'empty.txt', size: '0', conflict: 'reject' });
  const rename = h.sftp.rename.bind(h.sftp);
  h.sftp.rename = (src, dest, cb) => rename(src, dest, (err) => {
    const stat = h.sftp.stat.bind(h.sftp);
    h.sftp.stat = (p, done) => p === target ? done(new Error('readback lost')) : stat(p, done);
    cb(err);
  });
  const result = await h.service.completeUpload(operation.operationId, h.owner, { size: '0', sha256: crypto.createHash('sha256').digest('hex') });
  assert.equal(result.state, 'unknown');
  assert.equal(h.sftp._files.has(target), true);
});

test('missing SFTP home requires an explicit path instead of silently browsing root', async () => {
  const h = fileHarness();
  await assert.rejects(h.service.listDirectory('c', h.owner), { code: 'HOME_PATH_UNAVAILABLE' });
  assert.equal((await h.service.listDirectory('c', h.owner, { path: '/' })).path, '/');
});

test('rename acknowledgement loss keeps upload and save outcomes unknown', async () => {
  const h = fileHarness();
  const { operation } = await h.service.createUpload('c', h.owner, { directory: '/home/ubuntu/configs', name: 'lost.txt', size: '0', conflict: 'reject' });
  const rename = h.sftp.rename.bind(h.sftp);
  h.sftp.rename = (src, dst, cb) => rename(src, dst, () => cb(new Error('reply lost')));
  assert.equal((await h.service.completeUpload(operation.operationId, h.owner, { size: '0', sha256: crypto.createHash('sha256').digest('hex') })).state, 'unknown');
  const document = await h.service.readTextDocument('c', h.owner, '/home/ubuntu/configs/app.conf');
  const replace = h.sftp.ext_openssh_rename.bind(h.sftp);
  h.sftp.ext_openssh_rename = (src, dst, cb) => replace(src, dst, () => cb(new Error('reply lost')));
  assert.equal((await h.service.saveTextDocument('c', h.owner, { path: document.path, baseVersion: document.version, text: 'updated' })).state, 'unknown');
});

test('multipart cancellation stops parsing immediately and cannot revive an upload', async () => {
  const h = fileHarness();
  const { operation } = await h.service.createUpload('c', h.owner, { directory: '/home/ubuntu/configs', name: 'parse.txt', size: '3', conflict: 'reject' });
  const req = new PassThrough(); req.headers = { 'content-type': 'multipart/form-data; boundary=example' };
  const rejected = assert.rejects(h.service.uploadChunk(operation.operationId, h.owner, req), { code: 'INVALID_STATE' });
  req.write('--example\r\n');
  await h.handlers.get(operation.operationId).cancel();
  await rejected;
  assert.equal(h.tasks.get(operation.operationId).state, 'cancelled');
  assert.equal(req.listenerCount('data'), 0);
});

test('save and upload commit share the same target-path write lock', async () => {
  const h = fileHarness();
  const target = '/home/ubuntu/configs/app.conf';
  const entry = await h.service.statFile('c', h.owner, target);
  const doc = await h.service.readTextDocument('c', h.owner, target);
  const { operation } = await h.service.createUpload('c', h.owner, { directory: '/home/ubuntu/configs', name: 'app.conf', size: '0', conflict: 'replace', expectedVersion: entry.version });
  const rename = h.sftp.ext_openssh_rename.bind(h.sftp);
  let commit, started;
  const entered = new Promise((resolve) => { started = resolve; });
  h.sftp.ext_openssh_rename = (...args) => { commit = () => rename(...args); started(); };
  const saving = h.service.saveTextDocument('c', h.owner, { path: target, baseVersion: doc.version, text: 'saved first' });
  await entered;
  let finished = false;
  const uploading = h.service.completeUpload(operation.operationId, h.owner, { size: '0', sha256: crypto.createHash('sha256').digest('hex') }).then((result) => { finished = true; return result; });
  const rejected = assert.rejects(uploading, { code: 'FILE_CONFLICT' });
  await new Promise((resolve) => setImmediate(resolve)); assert.equal(finished, false);
  commit(); assert.equal((await saving).state, 'succeeded');
  await rejected;
  assert.equal(h.sftp._files.get(target).content.toString(), 'saved first');
});

function downloadResponse(write = (_bytes, _encoding, cb) => cb()) {
  const res = new Writable({ highWaterMark: 1, write });
  res.setHeader = () => {};
  return res;
}
const downloadIdentity = { introspect: async () => ({ userId: 'u', siteSessionId: 's' }) };

test('download source check uses the ticket original identity before any remote open or response bytes', async () => {
  const h = fileHarness();
  Object.assign(h.owner, { userId: 'local-web:account-A', siteSessionId: 'local-web-session:page-A' });
  h.conn.userId = h.owner.userId;
  const ready = await h.service.createDownload('c', h.owner, { path: '/home/ubuntu/configs/app.conf' });
  const order = [];
  const verified = Promise.withResolvers();
  let headers = 0, bytes = 0;
  const res = downloadResponse((chunk, _encoding, done) => { bytes += chunk.length; done(); });
  res.setHeader = () => { headers++; };
  const open = h.sftp.open.bind(h.sftp);
  h.sftp.open = (...args) => { order.push('open'); open(...args); };
  const req = { headers: { authorization: 'LocalWeb replacement-account-token', cookie: 'replacement-login' } };
  const work = h.service.streamDownloadContent(ready.operation.operationId, ready.ticket, {
    introspect: async (token, sid) => {
      assert.equal(token, 'token');
      assert.equal(sid, 'local-web-session:page-A');
      order.push('introspect');
      return verified.promise;
    }
  }, req, res, (request, identity) => {
    assert.equal(request === req, true);
    assert.equal(identity.userId, 'local-web:account-A');
    assert.equal(identity.siteSessionId, 'local-web-session:page-A');
    assert.equal(headers, 0);
    assert.equal(bytes, 0);
    assert.equal(h.sftp._handles.size, 0);
    order.push('source');
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, ['introspect']);
  assert.equal(headers, 0);
  verified.resolve({ userId: h.owner.userId, siteSessionId: h.owner.siteSessionId });
  await work;
  assert.deepEqual(order, ['introspect', 'source', 'open']);
  assert.equal(bytes, h.sftp._files.get('/home/ubuntu/configs/app.conf').content.length);
  assert.equal(h.tasks.get(ready.operation.operationId).state, 'sent-to-browser');
  assert.equal(h.sftp._handles.size, 0);
});

test('download source rejection consumes the ticket, ends the task and frees capacity without opening or writing', async () => {
  const h = fileHarness();
  const args = { path: '/home/ubuntu/configs/app.conf' };
  const ready = await h.service.createDownload('c', h.owner, args);
  let opened = 0, headers = 0, written = 0, checked = 0;
  const open = h.sftp.open.bind(h.sftp);
  h.sftp.open = (...input) => { opened++; open(...input); };
  const res = downloadResponse((_chunk, _encoding, done) => { written++; done(); });
  res.setHeader = () => { headers++; };
  await assert.rejects(h.service.streamDownloadContent(ready.operation.operationId, ready.ticket, downloadIdentity, {}, res, () => {
    checked++;
    throw Object.assign(new Error('wrong listener or origin'), { status: 403, code: 'ORIGIN_NOT_ALLOWED' });
  }), { status: 403, code: 'ORIGIN_NOT_ALLOWED' });
  assert.equal(checked, 1);
  assert.equal(opened, 0);
  assert.equal(headers, 0);
  assert.equal(written, 0);
  assert.equal(res.listenerCount('close'), 0);
  assert.equal(res.listenerCount('error'), 0);
  assert.equal(h.tasks.get(ready.operation.operationId).state, 'failed');
  assert.equal(h.tasks.get(ready.operation.operationId).cancellable, false);
  assert.equal(h.tasks.get(ready.operation.operationId).errorCode, 'ORIGIN_NOT_ALLOWED');
  await assert.rejects(h.service.streamDownloadContent(ready.operation.operationId, ready.ticket, downloadIdentity, {}, res), { code: 'TICKET_EXPIRED' });
  const next = await h.service.createDownload('c', h.owner, args);
  await h.handlers.get(next.operation.operationId).cancel();
  assert.equal(h.sftp._handles.size, 0);
  res.destroy();
});

test('download identity mismatch never reaches the resource policy and cannot consume another transfer slot', async () => {
  const h = fileHarness();
  const args = { path: '/home/ubuntu/configs/app.conf' };
  const ready = await h.service.createDownload('c', h.owner, args);
  let checked = false;
  const res = downloadResponse();
  await assert.rejects(h.service.streamDownloadContent(ready.operation.operationId, ready.ticket, {
    introspect: async () => ({ userId: 'replacement-account', siteSessionId: 'replacement-session' })
  }, {}, res, () => { checked = true; }), { code: 'SESSION_REVOKED' });
  assert.equal(checked, false);
  assert.equal(h.tasks.get(ready.operation.operationId).state, 'failed');
  const next = await h.service.createDownload('c', h.owner, args);
  await h.handlers.get(next.operation.operationId).cancel();
  res.destroy();
});

test('download capacity includes queued tickets, expiration releases it, and failed auth is terminal', async () => {
  const h = fileHarness({ downloadTicketTtlMs: 10 });
  const args = { path: '/home/ubuntu/configs/app.conf' };
  await h.service.createDownload('c', h.owner, args);
  await assert.rejects(h.service.createDownload('c', h.owner, args), { code: 'LIMIT_EXCEEDED' });
  await new Promise((resolve) => setTimeout(resolve, 25));
  const ready = await h.service.createDownload('c', h.owner, args);
  const res = downloadResponse();
  await assert.rejects(h.service.streamDownloadContent(ready.operation.operationId, ready.ticket, { introspect: async () => { throw new Error('revoked'); } }, {}, res));
  assert.equal(h.tasks.get(ready.operation.operationId).state, 'failed');
  res.destroy();
});

test('download cancellation while open is pending closes the late remote handle', async () => {
  const h = fileHarness();
  const ready = await h.service.createDownload('c', h.owner, { path: '/home/ubuntu/configs/app.conf' });
  const open = h.sftp.open.bind(h.sftp);
  let release, entered;
  const started = new Promise((resolve) => { entered = resolve; });
  h.sftp.open = (...args) => { const cb = args.pop(); open(...args, (err, handle) => { release = () => cb(err, handle); entered(); }); };
  const res = downloadResponse();
  const download = h.service.streamDownloadContent(ready.operation.operationId, ready.ticket, downloadIdentity, {}, res);
  await started;
  await h.handlers.get(ready.operation.operationId).cancel();
  release(); await download;
  assert.equal(h.sftp._handles.size, 0);
  assert.notEqual(h.tasks.get(ready.operation.operationId).state, 'sent-to-browser');
});

test('download does not report sent-to-browser until HTTP finish and abort releases backpressure', async () => {
  const h = fileHarness();
  const ready = await h.service.createDownload('c', h.owner, { path: '/home/ubuntu/configs/app.conf' });
  let written;
  const writing = new Promise((resolve) => { written = resolve; });
  const res = downloadResponse((_bytes, _encoding, _cb) => { written(); });
  const download = h.service.streamDownloadContent(ready.operation.operationId, ready.ticket, downloadIdentity, {}, res);
  await writing;
  assert.equal(h.tasks.get(ready.operation.operationId).state, 'transferring');
  res.destroy(); await download;
  assert.equal(h.tasks.get(ready.operation.operationId).state, 'interrupted');
  assert.equal(h.sftp._handles.size, 0);
});

test('truncated download remains failed rather than being overwritten by its cleanup close', async () => {
  const h = fileHarness();
  const ready = await h.service.createDownload('c', h.owner, { path: '/home/ubuntu/configs/app.conf' });
  h.sftp.read = (...args) => args.at(-1)(null, 0);
  const res = downloadResponse();
  await h.service.streamDownloadContent(ready.operation.operationId, ready.ticket, downloadIdentity, {}, res);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.tasks.get(ready.operation.operationId).state, 'failed');
  assert.equal(h.tasks.get(ready.operation.operationId).errorCode, 'FILE_CHANGED');
});

test('save permission preservation failures leave the original intact and retain failed cleanup evidence', async () => {
  for (const method of ['chown', 'chmod']) {
    const h = fileHarness();
    const target = '/home/ubuntu/configs/app.conf';
    const original = Buffer.from(h.sftp._files.get(target).content);
    if (method === 'chown') h.sftp._files.get(target).gid = 2000;
    const doc = await h.service.readTextDocument('c', h.owner, target);
    h.sftp[method] = (...args) => args.at(-1)(Object.assign(new Error('Permission denied'), { code: 3 }));
    if (method === 'chmod') h.sftp.unlink = (_path, cb) => cb(Object.assign(new Error('Permission denied'), { code: 3 }));
    await assert.rejects(h.service.saveTextDocument('c', h.owner, { path: target, baseVersion: doc.version, text: 'must not replace' }), { code: 'PERMISSION_DENIED' });
    assert.deepEqual(h.sftp._files.get(target).content, original);
    assert.equal(h.sftp._handles.size, 0);
    assert.equal([...h.tasks.values()][0].cleanupPending, method === 'chmod');
    assert.equal([...h.temps.values()][0].state === 'cleaned', method === 'chown');
  }
});

test('upload cleanup remains on its canonical directory when a directory alias changes', async () => {
  const h = fileHarness();
  const directory = '/home/ubuntu/configs';
  const canonical = '/canonical';
  h.sftp._dirs.add(canonical);
  let current = canonical;
  const realpath = h.sftp.realpath.bind(h.sftp);
  h.sftp.realpath = (p, cb) => p === directory ? cb(null, current) : realpath(p, cb);
  const { operation } = await h.service.createUpload('c', h.owner, { directory, name: 'alias.txt', size: '0', conflict: 'reject' });
  const temp = h.temps.get(operation.operationId).remoteTempPath;
  assert.ok(temp.startsWith('/canonical/'));
  current = '/somewhere-else';
  await assert.rejects(h.service.completeUpload(operation.operationId, h.owner, { size: '0', sha256: crypto.createHash('sha256').digest('hex') }), { code: 'FILE_CONFLICT' });
  assert.equal(h.sftp._files.has(temp), false);
  assert.equal(h.temps.get(operation.operationId).state, 'cleaned');
});

test('SFTP file call timeout ends the channel and late read callbacks do not change a failed save', async () => {
  const h = fileHarness();
  const target = '/home/ubuntu/configs/app.conf';
  const doc = await h.service.readTextDocument('c', h.owner, target);
  let callback, ended = false;
  h.sftp.desktopReadTimeoutMs = 5;
  h.sftp.read = (...args) => { callback = args.at(-1); };
  h.sftp.end = () => { ended = true; };
  const failed = assert.rejects(h.service.saveTextDocument('c', h.owner, { path: target, baseVersion: doc.version, text: 'late' }), { code: 'TIMEOUT' });
  await new Promise((resolve) => setTimeout(resolve, 15)); await failed;
  assert.equal(ended, true);
  callback(null, 0);
  assert.equal(h.tasks.size, 0);
  assert.equal(h.sftp._handles.size, 0);
});
