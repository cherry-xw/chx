const express = require('express');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const { createAuthGuards } = require('../middleware/auth');
const { CHAT_IMAGE_BYTES, chatError } = require('../utils/chatUpstream');
const { parseInput } = require('./chatGeneration');

const PAGE_SIZE = 30;
const IMAGE_TRANSFER_TIMEOUT = 90_000;
const validId = id => typeof id === 'string' && /^[\w.-]{1,100}$/.test(id);
const proposedId = (user, key) => createHash('sha256').update(JSON.stringify([user, key])).digest('hex');

function createSharedChat({ db, upstream, authRepo, tokenService }) {
  const router = express.Router();
  const { requireAuth } = createAuthGuards({ authRepo, tokenService, requireSession: true });
  const has = db.prepare('SELECT 1 FROM site_chat_links WHERE user_id = ? AND conversation_id = ?');
  const add = db.prepare('INSERT OR IGNORE INTO site_chat_links(user_id, conversation_id) VALUES (?, ?)');
  const unlink = db.prepare('DELETE FROM site_chat_links WHERE user_id = ? AND conversation_id = ?');
  const page = db.prepare(`SELECT rowid AS position, conversation_id AS id FROM site_chat_links
    WHERE user_id = ? AND rowid < ? ORDER BY rowid DESC LIMIT ?`);
  const moveFirst = db.prepare(`UPDATE site_chat_links
    SET rowid = (SELECT max(rowid) + 1 FROM site_chat_links)
    WHERE user_id = ? AND conversation_id = ?`);
  const admitting = new Set();
  const sessions = new Map();

  function assertLinked(user, id) {
    if (!validId(id) || !has.get(user, id)) throw chatError(404, 'not_found');
  }
  function validSession(req) {
    const user = authRepo.findUserById(req.user.id);
    return user?.state === 1 &&
      authRepo.isAuthSessionActive(req.authSessionId, req.user.id) && Boolean(tokenService.verifyAccessToken(req.headers.authorization));
  }
  function route(callback) {
    return (req, res, next) => { void callback(req, res, req.user.id).catch(next); };
  }
  const send = (res, data, status = 200) => res.status(status).json({ status: true, msg: '操作成功', data });
  const lookup = (user, requestId) => upstream.history(user, { action: 'status', requestId });

  router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, requireAuth);
  router.get('/capabilities', route(async (req, res) => {
    const capabilities = await upstream.capabilities(AbortSignal.timeout(10_000));
    send(res, { ...capabilities, maxLength: 12_000 });
  }));
  router.post('/images', route(async (req, res, user) => {
    if (!req.is('application/octet-stream') || !['identity', undefined].includes(req.get('Content-Encoding'))) {
      throw chatError(400, 'invalid_image');
    }
    let name;
    try { name = decodeURIComponent(req.get('X-Image-Name') ?? '图片'); } catch { throw chatError(400, 'invalid_image'); }
    if (!name.length || name.length > 255) throw chatError(400, 'invalid_image');
    function checkSize(bytes) {
      if (bytes <= CHAT_IMAGE_BYTES) return;
      res.set('Connection', 'close');
      throw chatError(413, 'image_too_large');
    }
    checkSize(Number(req.get('Content-Length') ?? 0));
    let size = 0;
    const chunks = [];
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      checkSize(size);
      chunks.push(chunk);
    }
    if (!size) throw chatError(400, 'invalid_image');
    if (!validSession(req)) throw chatError(401, 'unauthorized');
    const transfer = AbortSignal.timeout(IMAGE_TRANSFER_TIMEOUT);
    const image = await upstream.uploadImage(user, name, Buffer.concat(chunks, size), transfer).catch(error => {
      if (transfer.aborted) throw chatError(504, 'timeout');
      throw error;
    });
    if (!validSession(req)) throw chatError(401, 'unauthorized');
    send(res, image, 201);
  }));
  router.delete('/images/:id', route(async (req, res, user) => {
    if (!validId(req.params.id)) throw chatError(404, 'not_found');
    send(res, await upstream.history(user, { action: 'discardImage', id: req.params.id }));
  }));
  router.get('/conversations/:conversationId/images/:id', route(async (req, res, user) => {
    const { conversationId, id } = req.params;
    assertLinked(user, conversationId);
    if (!validId(id)) throw chatError(404, 'not_found');
    const { type, data } = await upstream.history(user, { action: 'readImage', id, conversationId },
      AbortSignal.timeout(IMAGE_TRANSFER_TIMEOUT));
    assertLinked(user, conversationId);
    if (!validSession(req)) throw chatError(401, 'unauthorized');
    res.set({ 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' }).send(data);
  }));
  router.get('/conversations', route(async (req, res, user) => {
    const cursor = req.query.cursor === undefined ? Number.MAX_SAFE_INTEGER : Number(req.query.cursor);
    if (!Number.isSafeInteger(cursor) || cursor < 1) throw chatError(400, 'invalid_request');
    const rows = page.all(user, cursor, PAGE_SIZE + 1);
    const visible = rows.slice(0, PAGE_SIZE);
    const items = visible.length ? await upstream.history(user, { action: 'list', ids: visible.map(row => row.id) }) : [];
    const nextCursor = rows.length > PAGE_SIZE ? String(visible.at(-1).position) : null;
    send(res, { items, nextCursor });
  }));
  router.get('/conversations/:id', route(async (req, res, user) => {
    assertLinked(user, req.params.id);
    send(res, await upstream.history(user, { action: 'read', id: req.params.id }));
  }));
  router.patch('/conversations/:id', route(async (req, res, user) => {
    assertLinked(user, req.params.id);
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    if (!title || title.length > 100) throw chatError(400, 'invalid_request');
    const summary = await upstream.history(user, { action: 'rename', id: req.params.id, title });
    moveFirst.run(user, req.params.id);
    send(res, summary);
  }));
  router.delete('/conversations/:id', route(async (req, res, user) => {
    const { id } = req.params;
    assertLinked(user, id);
    if (admitting.has(id)) throw chatError(409, 'conflict');
    admitting.add(id);
    try {
      const summary = await upstream.history(user, { action: 'read', id });
      if (summary.active) throw chatError(409, 'conflict');
      unlink.run(user, id);
      send(res, null);
    } finally {
      admitting.delete(id);
    }
  }));

  const accept = route(async (req, res, user) => {
    const retry = req.params.turnId !== undefined;
    const imageIds = req.body?.imageIds;
    if (imageIds !== undefined && (retry || !Array.isArray(imageIds) || imageIds.length > 4 ||
      !imageIds.every(validId) || new Set(imageIds).size !== imageIds.length)) throw chatError(400, 'invalid_request');
    const input = parseInput(req.body, req.params.turnId, imageIds?.length === 1);
    if (!validId(input.requestId)) throw chatError(400, 'invalid_request');
    const first = !retry && input.conversationId === null;
    const id = first ? proposedId(user, input.requestId) : req.body.conversationId;
    if (!validId(id)) throw chatError(400, 'invalid_request');
    if (!first) assertLinked(user, id);
    if (admitting.has(id)) throw chatError(409, 'conflict');
    admitting.add(id);
    let reserved = false;
    try {
      const previous = first ? await lookup(user, input.requestId) : null;
      if (!validSession(req)) throw chatError(401, 'unauthorized');
      if (first && !has.get(user, id)) {
        if (previous) throw chatError(410, previous.code ?? 'not_found');
        reserved = Boolean(add.run(user, id).changes);
      }
      const submission = retry ? { ...input, conversationId: id } : { ...input, conversationId: id, first,
        ...(imageIds?.length ? { imageIds } : {}) };
      const receipt = await upstream.history(user, { action: 'submit', input: submission });
      if (receipt.conversationId !== id) throw chatError(502, 'invalid_output');
      moveFirst.run(user, id);
      send(res, receipt, 202);
    } catch (error) {
      if (reserved && [400, 401, 404, 409, 410, 413, 429].includes(error.status)) unlink.run(user, id);
      throw error;
    } finally {
      admitting.delete(id);
    }
  });
  router.post('/turns', accept);
  router.post('/turns/:turnId/retry', accept);

  async function requestStatus(req, res, user, stop) {
    const { requestId } = req.params;
    if (!validId(requestId)) throw chatError(400, 'invalid_request');
    const receipt = await lookup(user, requestId);
    if (receipt?.conversationId && !has.get(user, receipt.conversationId)) throw chatError(410, 'not_found');
    if (!receipt && !stop) throw chatError(404, 'request_unknown');
    const result = stop ? await upstream.history(user, { action: 'stop', requestId }) : receipt;
    if (!result?.conversationId && result?.state !== 'running') unlink.run(user, proposedId(user, requestId));
    send(res, result);
  }
  router.get('/requests/:requestId', route((req, res, user) => requestStatus(req, res, user, false)));
  router.post('/requests/:requestId/stop', route((req, res, user) => requestStatus(req, res, user, true)));
  router.get('/attempts/:attemptId/stream', route(async (req, res, user) => {
    const { attemptId } = req.params;
    const { conversationId } = req.query;
    assertLinked(user, conversationId);
    if (!validId(attemptId)) throw chatError(400, 'invalid_request');
    const controller = new AbortController();
    const group = sessions.get(req.authSessionId) ?? new Set();
    const close = () => { controller.abort(); res.end(); };
    group.add(close);
    sessions.set(req.authSessionId, group);
    res.once('close', close);
    try {
      const stream = await upstream.history(user, { action: 'events', conversationId, attemptId }, controller.signal);
      if (!validSession(req)) return close();
      res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
      for await (const chunk of stream) {
        if (!validSession(req) || !has.get(user, conversationId)) return close();
        if (!res.write(chunk)) await once(res, 'drain', { signal: controller.signal });
      }
      res.end();
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      group.delete(close);
      if (!group.size) sessions.delete(req.authSessionId);
      res.off('close', close);
    }
  }));

  function closeSession(id) {
    for (const close of sessions.get(id) ?? []) close();
  }
  return { router, closeSession };
}

module.exports = { createSharedChat };
