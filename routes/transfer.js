const express = require('express');
const { randomUUID } = require('node:crypto');
const { createAuthGuards } = require('../middleware/auth');

const cutoff = () => Date.now() - 7 * 86400000;
const validKey = key => typeof key === 'string' && /^[\w-]{1,64}$/.test(key);
const ok = (res, data = null) => res.json({ status: true, msg: '', data });
const fail = (res, code, msg) => res.status(code).json({ status: false, msg, data: null });

function createTransfer({ db, authRepo, tokenService }) {
  const router = express.Router();
  const peers = new Map();
  const history = db.prepare(`SELECT id,name,text,filename,created FROM transfer_messages
    WHERE owner=? AND created>? AND id<? ORDER BY id DESC LIMIT 50`);
  const clean = db.prepare('DELETE FROM transfer_messages WHERE created<=?');
  clean.run(cutoff());
  const cleanup = setInterval(() => {
    if (!db.open) return clearInterval(cleanup);
    clean.run(cutoff());
  }, 3600000);
  cleanup.unref();

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  }, createAuthGuards({ authRepo, tokenService, requireSession: true }).requireAuth);

  function send(peer, event) {
    if (!authRepo.isAuthSessionActive(peer.sid, peer.owner) || authRepo.findUserById(peer.owner)?.state !== 1) {
      peer.res.end();
      return false;
    }
    if (peer.res.writableEnded || peer.res.destroyed) return false;
    if (peer.res.writableLength > 1024 * 1024) {
      peer.res.destroy();
      return false;
    }
    peer.res.write(`data: ${JSON.stringify(event)}\n\n`);
    return true;
  }

  function broadcast(owner, event) {
    for (const peer of peers.values()) if (peer.owner === owner) send(peer, event);
  }

  function presence(owner) {
    const items = [...peers.values()].filter(p => p.owner === owner).map(({ id, name }) => ({ id, name }));
    broadcast(owner, { type: 'peers', items });
  }

  router.get('/events', (req, res) => {
    const owner = req.user.id;
    const name = req.query.name;
    if (typeof name !== 'string' || !name.trim() || name.length > 48) return fail(res, 400, '无效设备名');
    const id = randomUUID();
    const peer = { id, name, owner, sid: req.authSessionId, res };
    const items = history.all(owner, cutoff(), Number.MAX_SAFE_INTEGER);
    res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
    peers.set(id, peer);
    const timer = setInterval(() => send(peer, { type: 'tick', cutoff: cutoff() }), 15000);
    const release = () => {
      clearInterval(timer);
      if (peers.delete(id)) presence(owner);
    };
    res.once('finish', release);
    res.once('close', release);
    timer.unref();
    send(peer, { type: 'ready', id, items });
    presence(owner);
  });

  router.get('/messages', (req, res) => {
    const before = Number(req.query.before);
    if (!Number.isSafeInteger(before) || before < 1) return fail(res, 400, '无效游标');
    ok(res, history.all(req.user.id, cutoff(), before));
  });

  router.delete(['/messages', '/messages/:id'], (req, res) => {
    const id = req.params.id === undefined ? null : Number(req.params.id);
    if (id !== null && (!Number.isSafeInteger(id) || id < 1)) return fail(res, 400, '无效消息');
    const result = db.prepare('DELETE FROM transfer_messages WHERE owner=? AND (? IS NULL OR id=?)').run(req.user.id, id, id);
    if (id && !result.changes) return fail(res, 404, '消息不存在');
    broadcast(req.user.id, { type: 'remove', id });
    ok(res);
  });

  router.post(['/messages', '/signal'], (req, res, next) => {
    const peer = peers.get(req.body.from);
    if (!peer || peer.sid !== req.authSessionId || peer.owner !== req.user.id) return fail(res, 404, '本机连接已断开');
    res.locals.peer = peer;
    next();
  });

  router.post('/messages', (req, res) => {
    const { key, text = null, filename = null } = req.body;
    const { owner, name } = res.locals.peer;
    const isText = filename === null && typeof text === 'string' && text.trim() && text.length <= 16000;
    const isFile = text === null && typeof filename === 'string' && filename.trim() &&
      filename.length <= 255 && !/[\x00-\x1f/\\]/.test(filename);
    if (!validKey(key) || (!isText && !isFile) || Object.keys(req.body).some(k => !['from','key','text','filename'].includes(k))) {
      return fail(res, 400, '无效消息');
    }
    const created = Date.now();
    const result = db.prepare(`INSERT INTO transfer_messages(owner,request_key,name,text,filename,created)
      VALUES(?,?,?,?,?,?) ON CONFLICT(owner,request_key) DO NOTHING`).run(owner, key, name, text, filename, created);
    if (!result.changes) {
      const old = db.prepare('SELECT id,text,filename FROM transfer_messages WHERE owner=? AND request_key=?').get(owner, key);
      return old.text === text && old.filename === filename ? ok(res, { id: old.id }) : fail(res, 409, '请求键冲突');
    }
    const id = result.lastInsertRowid;
    broadcast(owner, { type: 'message', item: { id, name, text, filename, created } });
    ok(res, { id });
  });

  router.post('/signal', (req, res) => {
    const { from, to, call, type, sdp } = req.body;
    if (!validKey(call) || !['offer', 'answer', 'close'].includes(type) ||
        (type !== 'close' && (typeof sdp !== 'string' || !sdp.startsWith('v=0') || sdp.length > 32000))) {
      return fail(res, 400, '无效协商信息');
    }
    const target = peers.get(to);
    if (!target || from === to || target.owner !== req.user.id ||
        !send(target, { type: 'signal', from, call, kind: type, sdp: type === 'close' ? undefined : sdp })) {
      return fail(res, 404, '目标设备不可用');
    }
    ok(res);
  });

  function closeSession(sid) {
    for (const peer of peers.values()) if (peer.sid === sid) peer.res.end();
  }
  return { router, closeSession };
}

module.exports = { createTransfer };
