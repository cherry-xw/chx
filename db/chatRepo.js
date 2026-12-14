const { createHash } = require('node:crypto');
const createError = require('http-errors');
const { nanoid } = require('nanoid');

const PAGE_SIZE = 30;
const CONVERSATION_COLUMNS = `id, title, updated_at AS updatedAt, EXISTS (
  SELECT 1 FROM chat_attempts a WHERE a.conversation_id = chat_conversations.id AND a.state = 'running'
) AS active`;
const SNAPSHOT_COLUMNS = `a.state, a.version, a.answer, a.thinking, a.public_steps AS publicSteps,
  a.model_label AS modelLabel, a.error_code AS errorCode, a.omitted_turns AS omittedTurns, a.context_estimate AS contextEstimate,
  (SELECT r.request_id FROM chat_requests r WHERE r.attempt_id = a.id) AS requestId`;

function snapshot({ publicSteps, contextEstimate, ...value }) {
  return { ...value, steps: JSON.parse(publicSteps), contextEstimate: JSON.parse(contextEstimate) };
}

function finishSteps(steps, state) {
  return steps.map(step => step.state === 'running' ? { ...step, state } : step);
}

function readCursor(cursor) {
  if (cursor === undefined) return null;
  if (typeof cursor !== 'string' || !/^[\w-]{1,100}$/.test(cursor)) {
    throw createError(400, '无效的会话游标');
  }
  const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
  const match = /^(\d+)\.([\w-]{21})$/.exec(decoded);
  if (!match || !Number.isSafeInteger(Number(match[1]))) throw createError(400, '无效的会话游标');
  return { updatedAt: Number(match[1]), id: match[2] };
}

function createChatRepository(db, now = Date.now) {
  const getConversation = db.prepare(`SELECT ${CONVERSATION_COLUMNS} FROM chat_conversations WHERE user_id = ? AND id = ?`);
  const listFirstPage = db.prepare(`
    SELECT ${CONVERSATION_COLUMNS} FROM chat_conversations
    WHERE user_id = ? ORDER BY updated_at DESC, id DESC LIMIT ?
  `);
  const listNextPage = db.prepare(`
    SELECT ${CONVERSATION_COLUMNS} FROM chat_conversations
    WHERE user_id = ? AND (updated_at, id) < (?, ?) ORDER BY updated_at DESC, id DESC LIMIT ?
  `);
  const getActive = db.prepare("SELECT id FROM chat_attempts WHERE conversation_id = ? AND state = 'running'");
  const listTurns = db.prepare(`
    SELECT t.id, t.parent_id AS parentId, t.question, t.sent_at AS sentAt, a.id AS attemptId, ${SNAPSHOT_COLUMNS}
    FROM chat_turns t JOIN chat_attempts a ON a.seq = (
      SELECT seq FROM chat_attempts WHERE turn_id = t.id ORDER BY seq DESC LIMIT 1
    ) WHERE t.conversation_id = ? ORDER BY t.seq
  `);
  const latestTurn = db.prepare(`
    SELECT t.conversation_id AS conversationId, a.state FROM chat_turns t
    JOIN chat_conversations c ON c.id = t.conversation_id
    JOIN chat_attempts a ON a.seq = (SELECT seq FROM chat_attempts WHERE turn_id = t.id ORDER BY seq DESC LIMIT 1)
    WHERE c.user_id = ? AND t.id = ?
  `);
  const getParent = db.prepare('SELECT id FROM chat_turns WHERE conversation_id = ? AND id = ?');
  const getPath = db.prepare(`
    WITH RECURSIVE path(id, parent_id, question, seq) AS (
      SELECT id, parent_id, question, seq FROM chat_turns WHERE conversation_id = @conversationId AND id = @turnId
      UNION ALL
      SELECT t.id, t.parent_id, t.question, t.seq FROM chat_turns t
      JOIN path p ON t.id = p.parent_id AND t.seq < p.seq WHERE t.conversation_id = @conversationId
    )
    SELECT p.id, p.question, a.state, a.answer FROM path p LEFT JOIN chat_attempts a ON a.seq = (
      SELECT seq FROM chat_attempts WHERE turn_id = p.id ORDER BY seq DESC LIMIT 1
    ) ORDER BY p.seq
  `);
  const getRequest = db.prepare(`
    SELECT a.id AS attemptId, a.conversation_id AS conversationId, a.turn_id AS turnId,
           a.state, a.fingerprint, a.version
    FROM chat_requests r LEFT JOIN chat_attempts a ON a.id = r.attempt_id
    WHERE r.user_id = ? AND r.request_id = ?
  `);
  const readOutcome = db.prepare('SELECT status, code FROM chat_request_outcomes WHERE user_id = ? AND request_id = ?');
  const insertOutcome = db.prepare('INSERT INTO chat_request_outcomes (user_id, request_id, status, code) VALUES (?, ?, ?, ?)');
  const readSnapshot = db.prepare(`
    SELECT a.id AS attemptId, a.conversation_id AS conversationId, a.turn_id AS turnId, ${SNAPSHOT_COLUMNS}
    FROM chat_attempts a JOIN chat_conversations c ON c.id = a.conversation_id
    WHERE c.user_id = ? AND a.id = ?
  `);
  const running = db.prepare(`SELECT a.id AS attemptId, a.conversation_id AS conversationId, ${SNAPSHOT_COLUMNS}
    FROM chat_attempts a WHERE a.state = 'running'`);
  const insertConversation = db.prepare('INSERT INTO chat_conversations (id, user_id, title, updated_at) VALUES (?, ?, ?, ?)');
  const insertTurn = db.prepare('INSERT INTO chat_turns (id, conversation_id, parent_id, question, sent_at) VALUES (?, ?, ?, ?, ?)');
  const insertAttempt = db.prepare(`
    INSERT INTO chat_attempts (id, conversation_id, turn_id, fingerprint, model_id, model_label, thinking_id,
                               search, capability_version, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running')
  `);
  const insertRequest = db.prepare('INSERT INTO chat_requests (user_id, request_id, attempt_id) VALUES (?, ?, ?)');
  const updateConversation = db.prepare('UPDATE chat_conversations SET updated_at = ? WHERE id = ?');
  const renameConversation = db.prepare('UPDATE chat_conversations SET title = ?, updated_at = ? WHERE user_id = ? AND id = ?');
  const deleteConversation = db.prepare('DELETE FROM chat_conversations WHERE user_id = ? AND id = ?');
  const getAttempt = db.prepare('SELECT conversation_id AS conversationId FROM chat_attempts WHERE id = ?');
  const writeAttempt = db.prepare(`
    UPDATE chat_attempts SET state = ?, answer = ?, thinking = COALESCE(?, thinking), public_steps = ?, error_code = ?,
      omitted_turns = COALESCE(?, omitted_turns), context_estimate = ?, version = version + 1
    WHERE id = ? AND version = ? AND state = 'running'
  `);

  function requireConversation(userId, id) {
    const conversation = getConversation.get(userId, id);
    if (!conversation) throw createError(404, '会话不存在');
    return conversation;
  }

  function requireIdle(id) {
    if (getActive.get(id)) throw createError(409, '会话有正在生成的回复');
  }

  function list(userId, rawCursor) {
    const cursor = readCursor(rawCursor);
    const rows = cursor
      ? listNextPage.all(userId, cursor.updatedAt, cursor.id, PAGE_SIZE + 1)
      : listFirstPage.all(userId, PAGE_SIZE + 1);
    const items = rows.slice(0, PAGE_SIZE);
    const last = items.at(-1);
    const nextCursor = rows.length > PAGE_SIZE
      ? Buffer.from(`${last.updatedAt}.${last.id}`).toString('base64url')
      : null;
    return { items, nextCursor };
  }

  const read = db.transaction((userId, id) => {
    const conversation = requireConversation(userId, id);
    const turns = listTurns.all(id).map(snapshot);
    return { ...conversation, turns };
  });

  const readContext = db.transaction((userId, conversationId, turnId) => {
    requireConversation(userId, conversationId);
    const path = getPath.all({ conversationId, turnId });
    const current = path.pop();
    if (!current) throw createError(404, '回复节点不存在');
    const messages = [];
    for (const turn of path) {
      if (turn.state !== 'completed' || !turn.answer.trim()) continue;
      messages.push({ role: 'user', text: turn.question }, { role: 'assistant', text: turn.answer });
    }
    messages.push({ role: 'user', text: current.question });
    return messages;
  });

  const rename = db.transaction((userId, id, title) => {
    requireConversation(userId, id);
    requireIdle(id);
    renameConversation.run(title, now(), userId, id);
    return getConversation.get(userId, id);
  });

  const remove = db.transaction((userId, id) => {
    requireConversation(userId, id);
    requireIdle(id);
    deleteConversation.run(userId, id);
  });

  function previousRequest(userId, input) {
    const { requestId, conversationId, parentId, text, modelId, thinkingId, search, capabilityVersion, retryTurnId } = input;
    const fingerprint = createHash('sha256').update(JSON.stringify(retryTurnId
      ? ['retry', retryTurnId, modelId, thinkingId, search, capabilityVersion]
      : [conversationId, parentId, text, modelId, thinkingId, search, capabilityVersion])).digest('hex');
    const existing = getRequest.get(userId, requestId);
    if (existing) {
      const { fingerprint: saved, version: _version, ...receipt } = existing;
      if (!receipt.attemptId) throw createError(410, '原会话已删除');
      if (saved !== fingerprint) throw createError(409, '请求键已用于其他消息');
      return { fingerprint, receipt: { ...receipt, created: false } };
    }
    const outcome = readOutcome.get(userId, requestId);
    if (outcome) throw createError(outcome.status, { chatCode: outcome.code });
    return { fingerprint };
  }

  const acceptTurn = db.transaction((userId, input) => {
    const { requestId, conversationId, parentId, text, modelId, modelLabel, thinkingId, search, capabilityVersion, retryTurnId } = input;
    const { fingerprint, receipt } = previousRequest(userId, input);
    if (receipt) return receipt;
    let id = conversationId ?? nanoid();
    const turnId = retryTurnId ?? nanoid();
    const timestamp = now();
    if (retryTurnId) {
      const target = latestTurn.get(userId, retryTurnId);
      if (!target) throw createError(404, '回复节点不存在');
      if (!['failed', 'stopped', 'interrupted'].includes(target.state)) throw createError(409, '当前回答不能重试');
      id = target.conversationId;
      requireIdle(id);
      updateConversation.run(timestamp, id);
    } else if (conversationId === null) {
      if (parentId !== null) throw createError(404, '回复节点不存在');
      const title = Array.from(text.replace(/\s+/g, ' ').trim()).slice(0, 42).join('');
      insertConversation.run(id, userId, title, timestamp);
    } else {
      requireConversation(userId, id);
      if (parentId !== null && !getParent.get(id, parentId)) throw createError(404, '回复节点不存在');
      requireIdle(id);
      updateConversation.run(timestamp, id);
    }

    const attemptId = nanoid();
    if (!retryTurnId) insertTurn.run(turnId, id, parentId, text, timestamp);
    insertAttempt.run(attemptId, id, turnId, fingerprint, modelId, modelLabel, thinkingId, Number(search), capabilityVersion);
    insertRequest.run(userId, requestId, attemptId);
    return { conversationId: id, turnId, attemptId, state: 'running', created: true };
  });

  // The producer persists a full public snapshot using optimistic version checks.
  const saveAttempt = db.transaction((attemptId, version, { state, answer, thinking = null, steps, errorCode = null, omittedTurns = null, contextEstimate = null }) => {
    const result = writeAttempt.run(state, answer, thinking, JSON.stringify(steps), errorCode, omittedTurns, contextEstimate && JSON.stringify(contextEstimate), attemptId, version);
    if (!result.changes) return false;
    if (state !== 'running') updateConversation.run(now(), getAttempt.get(attemptId).conversationId);
    return true;
  });

  function status(userId, requestId) {
    const request = getRequest.get(userId, requestId);
    if (request?.attemptId) {
      const { fingerprint: _fingerprint, ...receipt } = request;
      return receipt;
    }
    if (request) throw createError(410, '原会话已删除');
    const outcome = readOutcome.get(userId, requestId);
    if (!outcome) return null;
    return { state: outcome.code === 'stopped' ? 'stopped' : 'rejected', code: outcome.code };
  }

  function attempt(userId, attemptId) {
    const row = readSnapshot.get(userId, attemptId);
    if (!row) throw createError(404, '回答不存在');
    return snapshot(row);
  }

  const recordOutcome = db.transaction((userId, requestId, statusCode, code) => {
    const existing = status(userId, requestId);
    if (existing) return existing;
    insertOutcome.run(userId, requestId, statusCode, code);
    return status(userId, requestId);
  });

  const recover = db.transaction(() => {
    const rows = running.all();
    for (const row of rows) {
      const value = snapshot(row);
      saveAttempt(value.attemptId, value.version, { ...value, state: 'interrupted',
        errorCode: 'interrupted', steps: finishSteps(value.steps, 'interrupted') });
    }
    return rows.length;
  });

  return { list, read, readContext, rename: rename.immediate, remove: remove.immediate,
    previousRequest, acceptTurn: acceptTurn.immediate, saveAttempt: saveAttempt.immediate, status, attempt,
    recordOutcome: recordOutcome.immediate, recover: recover.immediate };
}

module.exports = { createChatRepository, finishSteps };
