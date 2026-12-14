const assert = require('node:assert/strict');
const test = require('node:test');
const { createDatabase, initSchema } = require('../db/sqlite');
const { createChatRepository } = require('../db/chatRepo');

function fixture(t) {
  const db = createDatabase();
  t.after(() => db.close());
  db.exec("INSERT INTO users (id, name, created_at, updated_at) VALUES ('u', 'Me', 'now', 'now')");
  return { db, repo: createChatRepository(db, () => 100) };
}

function turn(requestId, overrides = {}) {
  return {
    requestId, conversationId: null, parentId: null, text: '问题', modelId: 'model', modelLabel: 'Model',
    thinkingId: null, search: false, capabilityVersion: '1', ...overrides
  };
}

test('acceptance and versioned updates preserve sibling branches and reject replay after deletion', t => {
  const { db, repo } = fixture(t);
  initSchema(db);
  const rootInput = turn('root');
  const root = repo.acceptTurn('u', rootInput);
  assert.deepEqual(repo.acceptTurn('u', rootInput), { ...root, created: false });
  assert.throws(() => repo.acceptTurn('u', turn('root', { text: 'changed' })), { status: 409 });

  const context = { conversationId: root.conversationId, parentId: root.turnId };
  assert.throws(() => repo.acceptTurn('u', turn('child-a', context)), { status: 409 });
  const siblingConversation = repo.acceptTurn('u', turn('independent'));
  assert.throws(() => repo.acceptTurn('u', turn('bad parent', { ...context, parentId: siblingConversation.turnId })), { status: 404 });
  assert.throws(() => repo.remove('u', root.conversationId), { status: 409 });
  assert.equal(repo.attempt('u', root.attemptId).thinking, '');
  assert.equal(repo.saveAttempt(root.attemptId, 0, { state: 'running', answer: 'partial', thinking: '本轮思考', steps: [] }), true);
  assert.equal(repo.saveAttempt(root.attemptId, 0, { state: 'stopped', answer: '', steps: [] }), false);
  assert.equal(repo.saveAttempt(root.attemptId, 1, { state: 'completed', answer: 'done', steps: [], contextEstimate: { tokens: 120, limit: 2048 } }), true);
  assert.equal(repo.saveAttempt(root.attemptId, 2, { state: 'stopped', answer: '', steps: [] }), false);

  const childA = repo.acceptTurn('u', turn('child-a', context));
  const steps = [{ id: 'step', title: '搜索', state: 'completed', summary: '示例来源' }];
  assert.equal(repo.saveAttempt(childA.attemptId, 0, { state: 'failed', answer: '', steps }), true);
  const childB = repo.acceptTurn('u', turn('child-b', context));
  const history = repo.read('u', root.conversationId);
  assert.deepEqual(history.turns.map(item => [item.id, item.parentId]), [[root.turnId, null], [childA.turnId, root.turnId], [childB.turnId, root.turnId]]);
  assert.equal(history.turns[0].answer, 'done');
  assert.equal(history.turns[0].sentAt, 100);
  assert.deepEqual(history.turns[0].contextEstimate, { tokens: 120, limit: 2048 });
  assert.equal(history.turns[1].contextEstimate, null);
  assert.equal(history.turns[0].thinking, '本轮思考');
  assert.equal(history.turns[1].thinking, '');
  assert.deepEqual(history.turns[1].steps, steps);
  assert.equal(repo.saveAttempt(childB.attemptId, 0, { state: 'stopped', answer: 'partial', steps: [] }), true);
  const followup = repo.acceptTurn('u', turn('followup', {
    conversationId: root.conversationId, parentId: childB.turnId, text: '继续'
  }));
  assert.deepEqual(repo.readContext('u', root.conversationId, followup.turnId), [
    { role: 'user', text: '问题' }, { role: 'assistant', text: 'done' }, { role: 'user', text: '继续' }
  ]);
  assert.throws(() => repo.readContext('other', root.conversationId, followup.turnId), { status: 404 });
  assert.equal(repo.saveAttempt(followup.attemptId, 0, { state: 'completed', answer: '继续的回答', steps: [] }), true);

  const editedRoot = turn('edited-root', { conversationId: root.conversationId, text: '首条问题的新版本' });
  assert.throws(() => repo.acceptTurn('other', editedRoot), { status: 404 });
  const alternate = repo.acceptTurn('u', editedRoot);
  assert.equal(alternate.conversationId, root.conversationId);
  assert.equal(repo.acceptTurn('u', editedRoot).created, false);
  assert.deepEqual(repo.readContext('u', root.conversationId, alternate.turnId), [
    { role: 'user', text: editedRoot.text }
  ]);
  assert.deepEqual(repo.read('u', root.conversationId).turns.map(item => [item.id, item.parentId]), [
    [root.turnId, null], [childA.turnId, root.turnId], [childB.turnId, root.turnId],
    [followup.turnId, childB.turnId], [alternate.turnId, null]
  ]);
  assert.equal(repo.saveAttempt(alternate.attemptId, 0, { state: 'completed', answer: '新版本的回答', steps: [] }), true);

  repo.remove('u', root.conversationId);
  for (const table of ['chat_turns', 'chat_attempts']) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE conversation_id = ?`).get(root.conversationId).count, 0);
  }
  assert.equal(repo.saveAttempt(childB.attemptId, 1, { state: 'completed', answer: 'late answer', steps: [] }), false);
  assert.throws(() => repo.acceptTurn('u', rootInput), { status: 410 });
  assert.equal(repo.list('u').items.length, 1);
});

test('equal timestamps paginate without repeats or omissions', t => {
  const { repo } = fixture(t);
  const ids = Array.from({ length: 32 }, (_, index) => repo.acceptTurn('u', turn(`request-${index}`)).conversationId);
  const first = repo.list('u');
  assert.equal(first.items.length, 30);
  const last = repo.list('u', first.nextCursor);
  assert.equal(last.items.length, 2);
  assert.equal(last.nextCursor, null);
  assert.deepEqual([...first.items, ...last.items].map(item => item.id), ids.sort().reverse());
});

test('startup recovery keeps saved text and completed steps, releases the active lock and does not replay', t => {
  const { db, repo } = fixture(t);
  const input = turn('before-restart');
  const receipt = repo.acceptTurn('u', input);
  const steps = [
    { id: 'first', title: '搜索', summary: '找到来源', state: 'completed' },
    { id: 'second', title: '搜索', summary: '正在搜索', state: 'running' }
  ];
  assert.equal(repo.saveAttempt(receipt.attemptId, 0, { state: 'running', answer: '已保存片段', steps }), true);

  const restarted = createChatRepository(db);
  assert.equal(restarted.recover(), 1);
  assert.equal(restarted.recover(), 0);
  const snapshot = restarted.attempt('u', receipt.attemptId);
  assert.equal(snapshot.answer, '已保存片段');
  assert.equal(snapshot.state, 'interrupted');
  assert.equal(snapshot.version, 2);
  assert.deepEqual(snapshot.steps.map(step => step.state), ['completed', 'interrupted']);
  assert.throws(() => restarted.attempt('other', receipt.attemptId), { status: 404 });
  assert.equal(restarted.acceptTurn('u', input).created, false);
  const child = restarted.acceptTurn('u', turn('after-restart', {
    conversationId: receipt.conversationId, parentId: receipt.turnId, text: '继续'
  }));
  assert.deepEqual(restarted.readContext('u', receipt.conversationId, child.turnId), [{ role: 'user', text: '继续' }]);
});
