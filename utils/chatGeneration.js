const { finishSteps } = require('../db/chatRepo');
const { chatError } = require('./chatUpstream');

function createChatGeneration(repo, upstream) {
  const active = new Map();
  const subscribers = new Map();
  const sessions = new Map();

  function change(value, patch, event) {
    if (!repo.saveAttempt(value.attemptId, value.version, { ...value, ...patch })) return false;
    Object.assign(value, patch);
    value.version++;
    for (const listener of subscribers.get(value.attemptId) ?? []) listener({ ...event, version: value.version });
    return true;
  }

  function finish(value, state, errorCode = null, contextEstimate = null) {
    const steps = finishSteps(value.steps, state === 'completed' ? 'interrupted' : state);
    const terminal = { state, errorCode, steps, contextEstimate };
    return change(value, terminal, { type: 'terminal', ...terminal });
  }

  async function run(value, options, controller) {
    const timeout = AbortSignal.timeout(195_000);
    const signal = AbortSignal.any([timeout, controller.signal]);
    try {
      signal.throwIfAborted();
      const messages = repo.readContext(options.userId, value.conversationId, value.turnId);
      const { capabilityVersion, modelId, thinkingId, search, modelLabel } = options;
      let contextEstimate = null;
      for await (const event of upstream.generate({ attemptId: value.attemptId, capabilityVersion, modelId, modelLabel, thinkingId, search, messages }, signal)) {
        signal.throwIfAborted();
        if (event.type === 'done') {
          contextEstimate = event.contextEstimate;
          continue;
        }
        let patch;
        if (event.type === 'start') patch = { omittedTurns: event.omittedTurns };
        if (event.type === 'text') {
          if (value.answer.length + event.text.length > 200_000) throw chatError(502, 'invalid_output');
          patch = { answer: value.answer + event.text };
        }
        if (event.type === 'thinking') {
          if (value.thinking.length + event.text.length > 200_000) throw chatError(502, 'invalid_output');
          patch = { thinking: value.thinking + event.text };
        }
        if (event.type === 'step') {
          const index = value.steps.findIndex(step => step.id === event.step.id);
          if (index < 0 ? event.step.state !== 'running' : value.steps[index].state !== 'running') throw chatError(502, 'invalid_output');
          const steps = value.steps.slice();
          steps[index < 0 ? steps.length : index] = event.step;
          patch = { steps };
        }
        if (!patch || !change(value, patch, event)) return;
      }
      signal.throwIfAborted();
      if (!value.answer.trim() || value.steps.some(step => step.state === 'running')) throw chatError(502, 'invalid_output');
      finish(value, 'completed', null, contextEstimate);
    } catch (error) {
      if (controller.signal.aborted || value.state !== 'running') return;
      const code = timeout.aborted ? 'timeout' : error.chatCode ?? 'interrupted';
      finish(value, code === 'interrupted' ? 'interrupted' : 'failed', code);
    } finally {
      active.delete(value.attemptId);
    }
  }

  function start(receipt, options) {
    const controller = new AbortController();
    const value = repo.attempt(options.userId, receipt.attemptId);
    active.set(value.attemptId, controller);
    void run(value, options, controller).catch(() => {
      // Persistence failed even when committing the error; leave recovery to restart.
      console.error('[site-chat] 无法保存生成终态', value.attemptId);
      for (const listener of subscribers.get(value.attemptId) ?? []) listener(null);
    });
  }

  function stop(userId, requestId) {
    const receipt = repo.recordOutcome(userId, requestId, 409, 'stopped');
    if (receipt.state !== 'running') return receipt;
    const snapshot = repo.attempt(userId, receipt.attemptId);
    if (finish(snapshot, 'stopped', 'stopped')) active.get(receipt.attemptId)?.abort();
    return repo.status(userId, requestId);
  }

  function subscribe({ res, userId, attemptId, sessionId, valid }) {
    const snapshot = repo.attempt(userId, attemptId);
    const listeners = subscribers.get(attemptId) ?? new Set();
    const sessionListeners = sessions.get(sessionId) ?? new Set();
    function send(value) {
      if (res.destroyed || res.writableEnded) return;
      if (!value || !valid()) return res.end();
      res.write(`data: ${JSON.stringify(value)}\n\n`);
      if (res.writableLength > 2 * 1024 * 1024) return res.destroy();
      if (value.type === 'terminal') res.end();
    }
    const close = () => res.end();
    res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
    send({ type: 'snapshot', snapshot });
    if (snapshot.state !== 'running') return res.end();
    subscribers.set(attemptId, listeners);
    sessions.set(sessionId, sessionListeners);
    listeners.add(send);
    sessionListeners.add(close);
    const timer = setInterval(() => {
      if (!valid()) return close();
      res.write(': keepalive\n\n');
      if (res.writableLength > 2 * 1024 * 1024) res.destroy();
    }, 10_000);
    timer.unref();
    function cleanup() {
      clearInterval(timer);
      listeners.delete(send);
      sessionListeners.delete(close);
      if (!listeners.size && subscribers.get(attemptId) === listeners) subscribers.delete(attemptId);
      if (!sessionListeners.size && sessions.get(sessionId) === sessionListeners) sessions.delete(sessionId);
    }
    res.once('finish', cleanup);
    res.once('close', cleanup);
  }

  function closeSession(sessionId) {
    for (const close of sessions.get(sessionId) ?? []) close();
  }

  return { start, stop, subscribe, closeSession };
}

module.exports = { createChatGeneration };
