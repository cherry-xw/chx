function createAuthGuards({ authRepo, tokenService, requireSession = false }) {
  function requireAuth(req, res, next) {
    const payload = tokenService.verifyAccessToken(req.headers.authorization);
    if (!payload) {
      return res.status(401).json({ status: false, msg: '当前未登录或登录状态已过期', data: null });
    }
    const user = authRepo.findUserById(payload.id);
    if (!user || user.state !== 1) {
      return res.status(401).json({ status: false, msg: '用户不存在或已被禁用', data: null });
    }
    if ((requireSession && !payload.sid) || (payload.sid && !authRepo.isAuthSessionActive(payload.sid, user.id))) {
      return res.status(401).json({ status: false, msg: '登录会话已退出或已过期', data: null });
    }
    req.user = authRepo.toPublicUser(user);
    req.authSessionId = payload.sid || null;
    next();
  }

  function requireAdmin(req, res, next) {
    if (!req.user || !req.user.isAdmin) {
      return res.status(403).json({ status: false, msg: '仅管理员 chery 可执行此操作', data: null });
    }
    next();
  }

  return { requireAuth, requireAdmin };
}

module.exports = { createAuthGuards };
