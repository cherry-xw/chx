const { DesktopError } = require('../utils/errors');

function createIntrospectClient({ config, directIntrospect = null, fetchImpl = global.fetch, guestSessions = null }) {
  async function introspect(rawAuthorization, expectedSessionId = null) {
    if (typeof rawAuthorization === 'string' && rawAuthorization.startsWith('Guest ')) {
      if (!guestSessions || config.sshTargetMode !== 'public') throw new DesktopError(401, 'GUEST_SESSION_EXPIRED', '访客入口不可用');
      return guestSessions.introspect(rawAuthorization, expectedSessionId);
    }
    if (!rawAuthorization || typeof rawAuthorization !== 'string' || !rawAuthorization.trim()) {
      throw new DesktopError(401, 'AUTH_EXPIRED', '缺少有效的站点登录凭证');
    }

    if (typeof directIntrospect === 'function') {
      let result;
      try {
        result = await directIntrospect({
          authorization: rawAuthorization,
          serviceKey: config.authInternalSecret,
          expectedSessionId
        });
      } catch {
        throw new DesktopError(
          503,
          'AUTH_SERVICE_UNAVAILABLE',
          '无法连接站点认证服务',
          { retryable: true }
        );
      }

      if (!result || result.status === 503) {
        throw new DesktopError(
          503,
          'AUTH_SERVICE_UNAVAILABLE',
          result?.msg || '站点认证服务暂不可用',
          { retryable: true }
        );
      }
      if (result.status === 403) {
        throw new DesktopError(
          503,
          'AUTH_SERVICE_UNAVAILABLE',
          '桌面服务内部认证配置不匹配',
          { retryable: false }
        );
      }
      if (!result.ok || result.status === 401) {
        const code = result.code || 'AUTH_EXPIRED';
        throw new DesktopError(401, code, result.msg || '站点登录已失效', {
          retryable: code === 'SESSION_UPGRADE_REQUIRED'
        });
      }
      return result.data;
    }

    if (!config.authInternalBaseUrl || !config.authInternalSecret) {
      throw new DesktopError(
        503,
        'AUTH_SERVICE_UNAVAILABLE',
        '桌面内部认证服务未配置',
        { retryable: false }
      );
    }

    if (typeof fetchImpl !== 'function') {
      throw new DesktopError(
        503,
        'AUTH_SERVICE_UNAVAILABLE',
        '当前运行环境缺少 fetch 实现',
        { retryable: false }
      );
    }

    const url = `${config.authInternalBaseUrl}/api/internal/desktop-auth/introspect`;
    let response;
    try {
      const bodyPayload = expectedSessionId ? { expectedSessionId } : {};
      response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: rawAuthorization,
          'X-Desktop-Service-Key': config.authInternalSecret
        },
        body: JSON.stringify(bodyPayload),
        signal: AbortSignal.timeout(5000)
      });
    } catch {
      throw new DesktopError(
        503,
        'AUTH_SERVICE_UNAVAILABLE',
        '站点认证服务不可达',
        { retryable: true }
      );
    }

    let json = null;
    try {
      json = await response.json();
    } catch {
      throw new DesktopError(
        503,
        'AUTH_SERVICE_UNAVAILABLE',
        '站点认证服务响应异常',
        { retryable: true }
      );
    }

    if (response.status === 200 && json?.status && json?.data?.userId && json?.data?.siteSessionId) {
      return json.data;
    }

    if (response.status === 401) {
      const code = json?.data?.code || 'AUTH_EXPIRED';
      throw new DesktopError(401, code, json?.msg || '站点登录状态无效或已过期', {
        retryable: Boolean(json?.data?.retryable)
      });
    }

    throw new DesktopError(
      503,
      'AUTH_SERVICE_UNAVAILABLE',
      json?.msg || '站点认证服务暂不可用',
      { retryable: response.status >= 500 }
    );
  }

  return {
    introspect
  };
}

module.exports = {
  createIntrospectClient
};
