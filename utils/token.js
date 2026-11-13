const jwt = require('jsonwebtoken');
const { nanoid } = require('nanoid');

function stripBearer(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (trimmed.toLowerCase().startsWith('bearer ')) {
    return trimmed.slice(7).trim();
  }
  return trimmed;
}

function createTokenService({ config, authRepo }) {
  const {
    accessTokenSecret,
    refreshTokenSecret,
    accessTokenTtl,
    refreshTokenTtl
  } = config;

  function issueAccessToken(user, sid) {
    const payload = {
      id: user.id,
      username: user.username || user.name,
      name: user.name,
      type: 'access'
    };
    if (sid) {
      payload.sid = sid;
    }
    const token = jwt.sign(payload, accessTokenSecret, { expiresIn: accessTokenTtl });
    return `Bearer ${token}`;
  }

  function issueTokenPair(user, existingSessionId = null) {
    const expiresAt = Date.now() + refreshTokenTtl * 1000;
    let sid = existingSessionId;
    if (!sid && typeof authRepo.createAuthSession === 'function') {
      const session = authRepo.createAuthSession({
        userId: user.id,
        expiresAt
      });
      sid = session?.id || nanoid(24);
    }
    const accessToken = issueAccessToken(user, sid);
    const jti = nanoid(24);
    const refreshPayload = {
      id: user.id,
      jti,
      type: 'refresh'
    };
    if (sid) {
      refreshPayload.sid = sid;
    }
    const refreshJwt = jwt.sign(refreshPayload, refreshTokenSecret, {
      expiresIn: refreshTokenTtl
    });
    authRepo.saveRefreshToken({
      jti,
      userId: user.id,
      sessionId: sid,
      expiresAt
    });
    return {
      accessToken,
      refreshToken: `Bearer ${refreshJwt}`,
      siteSessionId: sid
    };
  }

  function verifyAccessToken(rawHeader) {
    const token = stripBearer(rawHeader);
    if (!token) return null;
    try {
      const payload = jwt.verify(token, accessTokenSecret);
      if (!payload || payload.type !== 'access' || !payload.id) {
        return null;
      }
      return payload;
    } catch {
      return null;
    }
  }

  function verifyRefreshToken(rawHeader) {
    const token = stripBearer(rawHeader);
    if (!token) return null;
    try {
      const payload = jwt.verify(token, refreshTokenSecret);
      if (!payload || payload.type !== 'refresh' || !payload.id || !payload.jti) {
        return null;
      }
      return payload;
    } catch {
      return null;
    }
  }

  function rotateTokenPair(rawRefreshHeader) {
    const payload = verifyRefreshToken(rawRefreshHeader);
    if (!payload) return null;

    const user = authRepo.findUserById(payload.id);
    if (!user || user.state !== 1) {
      return null;
    }

    const newJti = nanoid(24);
    const expiresAt = Date.now() + refreshTokenTtl * 1000;
    const rotated = authRepo.rotateRefreshToken({
      oldJti: payload.jti,
      newJti,
      userId: user.id,
      expectedSessionId: payload.sid || null,
      expiresAt
    });

    if (!rotated) {
      return null;
    }

    const sid = typeof rotated === 'object' ? rotated.sessionId : payload.sid || null;
    const accessToken = issueAccessToken(user, sid);
    const refreshPayload = {
      id: user.id,
      jti: newJti,
      type: 'refresh'
    };
    if (sid) {
      refreshPayload.sid = sid;
    }
    const refreshJwt = jwt.sign(refreshPayload, refreshTokenSecret, {
      expiresIn: refreshTokenTtl
    });

    return {
      accessToken,
      refreshToken: `Bearer ${refreshJwt}`,
      siteSessionId: sid,
      user: authRepo.toPublicUser(user)
    };
  }

  function introspectDesktopToken(rawAccessHeader, expectedSessionId = null) {
    const payload = verifyAccessToken(rawAccessHeader);
    if (!payload) {
      return {
        ok: false,
        status: 401,
        code: 'AUTH_EXPIRED',
        msg: '当前未登录或登录状态已过期'
      };
    }

    const user = authRepo.findUserById(payload.id);
    if (!user || user.state !== 1) {
      return {
        ok: false,
        status: 401,
        code: 'USER_DISABLED',
        msg: '用户不存在或已被禁用'
      };
    }

    if (!payload.sid) {
      return {
        ok: false,
        status: 401,
        code: 'SESSION_UPGRADE_REQUIRED',
        msg: '当前登录会话需升级后访问桌面'
      };
    }

    const now = Date.now();
    const session = authRepo.getAuthSession(payload.sid);
    if (!session || session.user_id !== user.id) {
      return {
        ok: false,
        status: 401,
        code: 'SESSION_INVALID',
        msg: '登录会话不存在或归属不匹配'
      };
    }

    if (session.revoked_at !== null || session.expires_at <= now) {
      return {
        ok: false,
        status: 401,
        code: 'SESSION_REVOKED',
        msg: '登录会话已退出或已过期'
      };
    }

    if (expectedSessionId && expectedSessionId !== session.id) {
      return {
        ok: false,
        status: 401,
        code: 'SESSION_MISMATCH',
        msg: '登录会话已切换，不能复用当前桌面'
      };
    }

    const accessExpiresAt = payload.exp ? payload.exp * 1000 : now + accessTokenTtl * 1000;
    return {
      ok: true,
      status: 200,
      data: {
        userId: user.id,
        siteSessionId: session.id,
        accessExpiresAt,
        sessionExpiresAt: session.expires_at
      }
    };
  }

  return {
    issueAccessToken,
    issueTokenPair,
    verifyAccessToken,
    verifyRefreshToken,
    rotateTokenPair,
    introspectDesktopToken
  };
}

module.exports = {
  createTokenService,
  stripBearer
};
