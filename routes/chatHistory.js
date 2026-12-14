const express = require('express');
const createError = require('http-errors');
const { createAuthGuards } = require('../middleware/auth');

function createChatHistoryRouter({ chatRepo, authRepo, tokenService }) {
  const router = express.Router();
  const { requireAuth, requireAdmin } = createAuthGuards({ authRepo, tokenService, requireSession: true });
  router.use('/conversations', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  }, requireAuth, requireAdmin);

  router.get('/conversations', (req, res) => {
    res.json({ status: true, msg: '获取成功', data: chatRepo.list(req.user.id, req.query.cursor) });
  });

  router.get('/conversations/:id', (req, res) => {
    res.json({ status: true, msg: '获取成功', data: chatRepo.read(req.user.id, req.params.id) });
  });

  router.patch('/conversations/:id', (req, res) => {
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    if (!title || Array.from(title).length > 100) throw createError(400, '请输入不超过 100 字的会话名称');
    res.json({ status: true, msg: '已重命名', data: chatRepo.rename(req.user.id, req.params.id, title) });
  });

  router.delete('/conversations/:id', (req, res) => {
    chatRepo.remove(req.user.id, req.params.id);
    res.json({ status: true, msg: '已删除', data: null });
  });

  return router;
}

module.exports = { createChatHistoryRouter };
