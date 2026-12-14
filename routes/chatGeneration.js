const express = require('express');
const { createAuthGuards } = require('../middleware/auth');
const { chatError } = require('../utils/chatUpstream');

const MAX_LENGTH = 12_000;
const isId = value => typeof value === 'string' && /^[\w.-]{1,128}$/.test(value);
const success = (res, data, status = 200) => res.status(status).json({ status: true, msg: '操作成功', data });

function parseInput(body, retryTurnId, allowEmptyText = false) {
  const { requestId, conversationId, parentId, text, modelId, thinkingId, search, capabilityVersion } = body ?? {};
  if (!isId(requestId) || !isId(modelId) || !isId(capabilityVersion) || typeof search !== 'boolean' ||
      (thinkingId !== null && !isId(thinkingId))) throw chatError(400, 'invalid_request');
  const options = { requestId, modelId, thinkingId, search, capabilityVersion };
  if (retryTurnId !== undefined) {
    if (!isId(retryTurnId)) throw chatError(400, 'invalid_request');
    return { ...options, retryTurnId };
  }
  if (typeof text !== 'string' || (!allowEmptyText && !text.trim()) || text.length > MAX_LENGTH ||
      (conversationId === null ? parentId !== null : !isId(conversationId) || (parentId !== null && !isId(parentId)))) {
    throw chatError(400, 'invalid_request');
  }
  return { ...options, conversationId, parentId, text: text.trim() };
}

function createChatGenerationRouter({ repo, upstream, generation, authRepo, tokenService }) {
  const router = express.Router();
  const { requireAuth, requireAdmin } = createAuthGuards({ authRepo, tokenService, requireSession: true });
  const guards = [(req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, requireAuth, requireAdmin];
  const capabilities = () => upstream.capabilities(AbortSignal.timeout(10_000)).catch(error => {
    if (error.chatCode) throw error;
    throw chatError(503, 'model_unavailable');
  });
  const asyncRoute = callback => (req, res, next) => { void callback(req, res).catch(next); };

  router.get('/capabilities', ...guards, asyncRoute(async (req, res) => {
    success(res, { ...await capabilities(), maxLength: MAX_LENGTH });
  }));

  const accept = asyncRoute(async (req, res) => {
    const input = parseInput(req.body, req.params.turnId);
    const userId = req.user.id;
    const { requestId } = input;
    const previous = repo.previousRequest(userId, input).receipt;
    if (previous) return success(res, previous, 202);
    try {
      const available = await capabilities();
      const existing = repo.previousRequest(userId, input).receipt;
      if (existing) return success(res, existing, 202);
      const user = authRepo.findUserById(userId);
      if (user?.state !== 1 || !authRepo.toPublicUser(user).isAdmin || !authRepo.isAuthSessionActive(req.authSessionId, userId)) {
        throw chatError(401, 'unauthorized');
      }
      if (input.capabilityVersion !== available.version) throw chatError(409, 'capabilities_changed');
      const model = available.models.find(model => model.id === input.modelId);
      if (!model || (model.thinking.length ? !model.thinking.some(option => option.id === input.thinkingId) : input.thinkingId !== null) ||
          (input.search && (!model.search || (model.searchThinkingIds && !model.searchThinkingIds.includes(input.thinkingId))))) {
        throw chatError(409, 'unsupported_options');
      }
      const options = { ...input, modelLabel: model.label };
      const receipt = repo.acceptTurn(userId, options);
      if (receipt.created) generation.start(receipt, { ...options, userId });
      return success(res, receipt, 202);
    } catch (error) {
      const existing = repo.previousRequest(userId, input).receipt;
      if (existing) return success(res, existing, 202);
      if ([404, 409, 413, 429, 503].includes(error.status)) {
        const code = error.chatCode ?? (error.status === 404 ? 'not_found' : 'conflict');
        repo.recordOutcome(userId, requestId, error.status, code);
        throw chatError(error.status, code);
      }
      throw error;
    }
  });
  router.post('/turns', ...guards, accept);
  router.post('/turns/:turnId/retry', ...guards, accept);

  router.get('/requests/:requestId', ...guards, (req, res) => {
    if (!isId(req.params.requestId)) throw chatError(400, 'invalid_request');
    const status = repo.status(req.user.id, req.params.requestId);
    if (!status) throw chatError(404, 'request_unknown');
    success(res, status);
  });
  router.post('/requests/:requestId/stop', ...guards, (req, res) => {
    if (!isId(req.params.requestId)) throw chatError(400, 'invalid_request');
    success(res, generation.stop(req.user.id, req.params.requestId));
  });
  router.get('/attempts/:attemptId/stream', ...guards, (req, res) => {
    const { id: userId } = req.user;
    const sessionId = req.authSessionId;
    generation.subscribe({ res, userId, attemptId: req.params.attemptId, sessionId, valid: () => {
      const user = authRepo.findUserById(userId);
      return user?.state === 1 && authRepo.toPublicUser(user).isAdmin && authRepo.isAuthSessionActive(sessionId, userId) &&
        Boolean(tokenService.verifyAccessToken(req.headers.authorization));
    } });
  });
  return router;
}

module.exports = { createChatGenerationRouter, parseInput };
