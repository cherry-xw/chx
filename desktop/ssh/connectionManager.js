const dns = require('dns').promises;
const net = require('net');
const crypto = require('crypto');
const { nanoid } = require('nanoid');
const { Client: Ssh2Client } = require('ssh2');
const { DesktopError } = require('../utils/errors');
const { isTargetAllowed } = require('../config');
const { createPublicTargetPolicy, addressKey, controlPlaneProtection } = require('./targetPolicy');
const { createRateLimiter } = require('../auth/publicAccess');

function computeKeyFingerprint(keyBuffer) {
  const buf = Buffer.isBuffer(keyBuffer)
    ? keyBuffer
    : Buffer.from(String(keyBuffer || ''), 'binary');
  const sha256 = crypto.createHash('sha256').update(buf).digest('base64').replace(/=+$/, '');
  return `SHA256:${sha256}`;
}

function buildTargetIdentity({ host, port, username, fingerprint }) {
  return `${username}@${host}:${port}#${fingerprint || 'unknown'}`;
}

function toAttemptDto(attempt) {
  if (!attempt) return null;
  return {
    attemptId: attempt.attemptId,
    desktopId: attempt.desktopId,
    state: attempt.state,
    rememberHostKey: attempt.rememberHostKey,
    target: {
      profileId: attempt.profileId || null,
      host: attempt.host,
      port: attempt.port,
      username: attempt.username
    },
    hostKey: attempt.hostKey
      ? {
          algorithm: attempt.hostKey.algorithm,
          fingerprint: attempt.hostKey.fingerprint,
          knownFingerprint: attempt.hostKey.knownFingerprint || null
        }
      : null,
    connectionId: attempt.connectionId || null,
    error: attempt.error || null,
    expiresAt: attempt.expiresAt
  };
}

function toConnectionDto(conn) {
  if (!conn) return null;
  return {
    connectionId: conn.connectionId,
    desktopId: conn.desktopId,
    target: {
      profileId: conn.profileId || null,
      host: conn.host,
      port: conn.port,
      username: conn.username,
      fingerprint: conn.fingerprint,
      algorithm: conn.algorithm
    },
    state: conn.state,
    generation: conn.generation,
    homePath: conn.homePath || null,
    createdAt: conn.createdAt
  };
}

function toTerminalDto(term) {
  if (!term) return null;
  return {
    terminalId: term.terminalId,
    connectionId: term.connectionId,
    ordinal: term.ordinal,
    state: term.state,
    cols: term.cols,
    rows: term.rows,
    exitCode: term.exitCode !== undefined ? term.exitCode : null,
    signal: term.signal !== undefined ? term.signal : null
  };
}

function createConnectionManager({
  config,
  desktopRepo,
  taskRegistry,
  emitDesktopEvent,
  getDesktopSocketBufferedAmount,
  sshClientFactory = () => new Ssh2Client(),
  dnsLookup = (host) => dns.lookup(host, { all: true }),
  rateLimiter = createRateLimiter(),
  maxDesktopsPerSession = null,
  targetPolicy = null
}) {
  if (maxDesktopsPerSession !== null && (!Number.isSafeInteger(maxDesktopsPerSession) || maxDesktopsPerSession < 1)) {
    throw new TypeError('maxDesktopsPerSession must be a positive integer or null');
  }
  if (targetPolicy !== null && (typeof targetPolicy.resolve !== 'function' || typeof targetPolicy.assertAllowed !== 'function')) {
    throw new TypeError('targetPolicy must provide resolve and assertAllowed');
  }
  if (targetPolicy !== null && config.sshTargetMode !== 'public') {
    throw new TypeError('targetPolicy requires public target mode');
  }
  const publicPolicy = config.sshTargetMode === 'public' ? (targetPolicy || createPublicTargetPolicy({ ...controlPlaneProtection(config), lookup: dnsLookup })) : null;
  const pendingResolutions = new Map();
  function limitAttempt(stage, owner, host, address) {
    if (config.sshTargetMode !== 'public') return;
    rateLimiter.consume(`${stage}:global`, 60);
    rateLimiter.consume(`${stage}:source:${owner.source || 'unknown'}`, 10);
    rateLimiter.consume(`${stage}:owner:${owner.userId}`, 5);
    rateLimiter.consume(`${stage}:host:${host}`, 5);
    if (address) rateLimiter.consume(`${stage}:ip:${addressKey(address)}`, 5);
  }
  function assertSocket(attempt) {
    if (config.sshTargetMode !== 'public') return;
    const actual = attempt.client?._sock?.remoteAddress;
    const actualPort = attempt.client?._sock?.remotePort;
    publicPolicy.assertAllowed(actual, actualPort);
    if (actualPort !== attempt.port) throw new DesktopError(403, 'TARGET_NOT_ALLOWED', '实际连接端口与已验证端口不一致');
    if (addressKey(actual) !== addressKey(attempt.resolvedAddress)) throw new DesktopError(403, 'TARGET_NOT_ALLOWED', '实际连接地址与已验证地址不一致');
  }
  // desktopId -> { desktopId, userId, siteSessionId, clientInstanceId, accessToken, accessExpiresAt, state, seq, activeAttemptId, activeConnectionId, generationCounter, expiringNotified, createdAt }
  const desktops = new Map();
  // attemptId -> attempt object
  const attempts = new Map();
  // connectionId -> connection object
  const connections = new Map();
  // ticket -> { ticket, desktopId, userId, siteSessionId, expiresAt }
  const wsTickets = new Map();

  let onConnectionEstablishedHook = null;
  let onConnectionClosedHook = null;

  function setHooks({ onConnectionEstablished, onConnectionClosed }) {
    onConnectionEstablishedHook = onConnectionEstablished || null;
    onConnectionClosedHook = onConnectionClosed || null;
  }

  function emitAttemptChanged(attempt) {
    if (typeof emitDesktopEvent === 'function') {
      emitDesktopEvent(attempt.desktopId, 'attempt.changed', toAttemptDto(attempt));
    }
  }

  function emitConnectionChanged(conn) {
    if (typeof emitDesktopEvent === 'function') {
      emitDesktopEvent(conn.desktopId, 'connection.changed', toConnectionDto(conn), {
        connectionId: conn.connectionId
      });
    }
  }

  function emitCapabilitiesChanged(conn) {
    if (typeof emitDesktopEvent === 'function') {
      const capabilities = Array.from(conn.capabilities.values());
      emitDesktopEvent(
        conn.desktopId,
        'capabilities.changed',
        {
          capabilities,
          observedAt: Date.now()
        },
        { connectionId: conn.connectionId }
      );
    }
  }

  function getActiveDesktopsForUser(userId) {
    const list = [];
    for (const d of desktops.values()) {
      if (d.userId === userId && d.state !== 'closed') {
        list.push(d);
      }
    }
    return list;
  }

  function createDesktop({ userId, siteSessionId, accessExpiresAt, accessToken, clientInstanceId }) {
    const userDesktops = getActiveDesktopsForUser(userId);
    if (maxDesktopsPerSession !== null && userDesktops.filter((desktop) => desktop.siteSessionId === siteSessionId).length >= maxDesktopsPerSession) {
      throw new DesktopError(429, 'LOCAL_DESKTOP_LIMIT', '当前会话的桌面实例已达到上限');
    }
    if (userDesktops.length >= config.maxDesktopsPerUser) {
      throw new DesktopError(
        429,
        'LIMIT_EXCEEDED',
        `每个用户最多同时打开 ${config.maxDesktopsPerUser} 个桌面实例`
      );
    }

    const desktopId = `dsk_${nanoid(16)}`;
    const desktop = {
      desktopId,
      userId,
      siteSessionId,
      clientInstanceId,
      accessToken: accessToken || null,
      accessExpiresAt,
      state: 'open',
      seq: 0,
      activeAttemptId: null,
      activeConnectionId: null,
      generationCounter: 0,
      expiringNotified: false,
      createdAt: Date.now()
    };
    desktops.set(desktopId, desktop);
    desktop.detachedTimer = setTimeout(() => closeDesktop(desktopId, { reason: 'control-never-attached' }), config.wsDeadMs);
    desktop.detachedTimer.unref?.();
    return toDesktopDto(desktop);
  }

  function toDesktopDto(desktop) {
    if (!desktop) return null;
    return {
      desktopId: desktop.desktopId,
      ownerUserId: desktop.userId,
      siteSessionId: desktop.siteSessionId,
      accessExpiresAt: desktop.accessExpiresAt,
      state: desktop.state,
      activeConnectionId: desktop.activeConnectionId || null
      ,activeAttemptId: desktop.activeAttemptId || null,
      createdAt: desktop.createdAt
    };
  }

  function getDesktopForOwner(desktopId, { userId, siteSessionId }) {
    const desktop = desktops.get(desktopId);
    if (!desktop || desktop.userId !== userId || desktop.siteSessionId !== siteSessionId) {
      throw new DesktopError(404, 'RESOURCE_NOT_FOUND', '桌面实例不存在或不属于当前会话');
    }
    if (desktop.state === 'closed') {
      throw new DesktopError(409, 'INVALID_STATE', '桌面实例已关闭');
    }
    return desktop;
  }

  function reauthorizeDesktop(desktopId, { userId, siteSessionId, accessExpiresAt, accessToken }) {
    const desktop = desktops.get(desktopId);
    if (!desktop || desktop.userId !== userId) {
      throw new DesktopError(404, 'RESOURCE_NOT_FOUND', '桌面实例不存在');
    }
    if (desktop.siteSessionId !== siteSessionId) {
      throw new DesktopError(401, 'SESSION_MISMATCH', '登录会话已变更，无法续期该桌面');
    }
    if (desktop.state === 'closed') {
      throw new DesktopError(409, 'INVALID_STATE', '桌面实例已关闭');
    }
    desktop.accessExpiresAt = accessExpiresAt;
    desktop.accessToken = accessToken || desktop.accessToken;
    desktop.expiringNotified = false;
    return { accessExpiresAt: desktop.accessExpiresAt };
  }

  function createWsTicket(desktopId, owner) {
    const desktop = getDesktopForOwner(desktopId, owner);
    const now = Date.now();
    for (const [k, v] of wsTickets.entries()) {
      if (v.expiresAt <= now) {
        wsTickets.delete(k);
      }
    }
    const ticket = `wst_${nanoid(24)}`;
    const expiresAt = now + config.wsTicketTtlMs;
    wsTickets.set(ticket, {
      ticket,
      desktopId: desktop.desktopId,
      userId: desktop.userId,
      siteSessionId: desktop.siteSessionId,
      accessToken: desktop.accessToken,
      expiresAt
    });
    return { ticket, expiresAt };
  }

  function consumeWsTicket(ticket) {
    const now = Date.now();
    const record = wsTickets.get(ticket);
    wsTickets.delete(ticket);
    if (!record || record.expiresAt <= now) {
      return null;
    }
    const desktop = desktops.get(record.desktopId);
    if (!desktop || desktop.state === 'closed') {
      return null;
    }
    return {
      desktop,
      record
    };
  }

  function closeDesktop(desktopId, { userId = null, reason = 'closed' } = {}) {
    const desktop = desktops.get(desktopId);
    if (!desktop) {
      return { state: 'closed' };
    }
    if (userId && desktop.userId !== userId) {
      throw new DesktopError(404, 'RESOURCE_NOT_FOUND', '桌面实例不存在');
    }
    if (desktop.state === 'closed') {
      return { state: 'closed' };
    }
    desktop.state = 'closing';
    clearTimeout(desktop.detachedTimer);

    if (desktop.activeAttemptId) {
      try {
        cancelAttemptInternal(desktop.activeAttemptId, 'desktop-closed');
      } catch {
        // ignore
      }
    }
    if (desktop.activeConnectionId) {
      try {
        closeConnectionInternal(desktop.activeConnectionId, reason);
      } catch {
        // ignore
      }
    }

    desktop.state = 'closed';
    desktop.accessToken = null;
    return { state: 'closed' };
  }

  function revokeSessionDesktops(siteSessionId, reasonCode = 'SESSION_REVOKED') {
    for (const desktop of desktops.values()) {
      if (desktop.siteSessionId === siteSessionId && desktop.state !== 'closed') {
        if (typeof emitDesktopEvent === 'function') {
          emitDesktopEvent(desktop.desktopId, 'auth.revoked', { reasonCode });
        }
        closeDesktop(desktop.desktopId, { reason: reasonCode });
      }
    }
  }

  function releaseControlResources(desktopId) {
    const desktop = desktops.get(desktopId);
    if (!desktop || desktop.state !== 'open') return;
    if (desktop.activeAttemptId) cancelAttemptInternal(desktop.activeAttemptId, 'control-socket-closed');
    if (desktop.activeConnectionId) closeConnectionInternal(desktop.activeConnectionId, 'control-socket-closed');
    clearTimeout(desktop.detachedTimer);
    desktop.detachedTimer = setTimeout(() => closeDesktop(desktopId, { reason: 'control-socket-abandoned' }), config.desktopDetachedTtlMs);
    desktop.detachedTimer.unref?.();
  }

  function attachControl(desktopId) {
    const desktop = desktops.get(desktopId);
    if (desktop) clearTimeout(desktop.detachedTimer);
  }

  async function resolveAndValidateTarget({ host, port }) {
    if (config.sshTargetMode === 'public') return publicPolicy.resolve(host, port);
    let resolvedAddress = host;
    if (!net.isIP(host)) {
      try {
        const res = await dnsLookup(host);
        resolvedAddress = typeof res === 'string' ? res : (Array.isArray(res) ? res[0]?.address : res?.address) || host;
      } catch {
        throw new DesktopError(422, 'DNS_RESOLUTION_FAILED', `无法解析目标主机: ${host}`);
      }
    }
    const allowed = isTargetAllowed(config.sshAllowedTargets, {
      host,
      resolvedAddress,
      port
    });
    if (!allowed) {
      throw new DesktopError(
        403,
        'TARGET_NOT_ALLOWED',
        `目标地址 ${host}:${port} 不在允许连接的范围内`
      );
    }
    return resolvedAddress;
  }

  function getActiveGlobalConnectionCount() {
    let count = pendingResolutions.size;
    for (const attempt of attempts.values()) if (!['connected', 'failed', 'expired', 'cancelled'].includes(attempt.state)) count++;
    for (const conn of connections.values()) {
      if (conn.state !== 'closed' && conn.state !== 'offline') {
        count += 1;
      }
    }
    return count;
  }

  async function startAttempt(desktopId, owner, { profileId, host, port, username, rememberHostKey }) {
    const desktop = getDesktopForOwner(desktopId, owner);
    if (pendingResolutions.has(desktopId)) throw new DesktopError(409, 'RESOURCE_BUSY', '正在解析当前桌面的目标');
    if (desktop.activeConnectionId) {
      const activeConn = connections.get(desktop.activeConnectionId);
      if (activeConn && activeConn.state !== 'closed') {
        throw new DesktopError(
          409,
          'RESOURCE_BUSY',
          '当前桌面已有活跃 SSH 连接，请先断开或切换连接'
        );
      }
    }
    if (desktop.activeAttemptId) {
      const existingAttempt = attempts.get(desktop.activeAttemptId);
      if (
        existingAttempt &&
        !['connected', 'cancelled', 'failed', 'expired'].includes(existingAttempt.state)
      ) {
        throw new DesktopError(409, 'RESOURCE_BUSY', '当前桌面已有正在进行的连接尝试');
      }
    }
    if (getActiveGlobalConnectionCount() >= config.maxConnectionsGlobal) {
      throw new DesktopError(429, 'LIMIT_EXCEEDED', '服务器活跃 SSH 连接数已达上限');
    }

    if (profileId) {
      const profile = desktopRepo.getProfile(owner.userId, profileId);
      if (!profile) {
        throw new DesktopError(404, 'RESOURCE_NOT_FOUND', '指定的连接档案不存在');
      }
      if (profile.host !== host || profile.port !== port || profile.username !== username) {
        throw new DesktopError(
          400,
          'INVALID_INPUT',
          '连接请求参数与所选连接档案不一致'
        );
      }
      if (rememberHostKey !== undefined && rememberHostKey !== profile.rememberHostKey) {
        throw new DesktopError(400, 'INVALID_INPUT', '服务器身份保存设置已变化，请刷新连接入口后重试');
      }
      rememberHostKey = profile.rememberHostKey;
    }
    const remember = rememberHostKey ?? true;

    limitAttempt('connect', owner, host);
    const resolution = { userId: owner.userId, host, port, cancelled: false };
    pendingResolutions.set(desktopId, resolution);
    let resolvedAddress;
    let dnsTimer;
    try {
      resolvedAddress = await Promise.race([
        resolveAndValidateTarget({ host, port }),
        new Promise((_, reject) => { dnsTimer = setTimeout(() => reject(new DesktopError(422, 'DNS_RESOLUTION_FAILED', '目标解析超时')), config.sshConnectTimeoutMs); dnsTimer.unref?.(); })
      ]);
      if (resolution.cancelled) throw new DesktopError(409, 'INVALID_STATE', '服务器身份已重置，请重新发起连接');
      if (desktop.state !== 'open' || desktop.accessExpiresAt <= Date.now()) throw new DesktopError(401, 'AUTH_EXPIRED', '桌面授权已失效');
      if (config.sshTargetMode === 'public') rateLimiter.consume(`connect:ip:${addressKey(resolvedAddress)}`, 5);
    } finally { clearTimeout(dnsTimer); pendingResolutions.delete(desktopId); }
    const attemptId = `att_${nanoid(16)}`;
    const now = Date.now();
    const attempt = {
      attemptId,
      desktopId: desktop.desktopId,
      userId: owner.userId,
      siteSessionId: owner.siteSessionId,
      profileId: profileId || null,
      host,
      resolvedAddress,
      port,
      username,
      source: owner.source,
      rememberHostKey: remember,
      state: 'connecting',
      hostKey: null,
      hostConfirmed: false,
      hostDecisionCallback: null,
      authDecisionCallback: null,
      pendingPassword: null,
      connectionId: null,
      error: null,
      client: null,
      connectTimer: null,
      confirmTimer: null,
      createdAt: now,
      expiresAt: now + config.sshConfirmTtlMs
    };

    attempts.set(attemptId, attempt);
    desktop.activeAttemptId = attemptId;

    const client = sshClientFactory();
    attempt.client = client;

    attempt.connectTimer = setTimeout(() => {
      if (attempt.state === 'connecting' || attempt.state === 'authenticating') {
        failAttemptInternal(attempt, 'SSH_TIMEOUT', 'SSH 连接或认证超时');
      }
    }, config.sshConnectTimeoutMs);
    if (typeof attempt.connectTimer.unref === 'function') {
      attempt.connectTimer.unref();
    }

    attempt.confirmTimer = setTimeout(() => {
      if (
        attempt.state === 'awaiting-host-confirmation' ||
        attempt.state === 'awaiting-password'
      ) {
        expireAttemptInternal(attempt);
      }
    }, config.sshConfirmTtlMs);
    if (typeof attempt.confirmTimer.unref === 'function') {
      attempt.confirmTimer.unref();
    }

    client.on('ready', () => {
      handleClientReady(attempt);
    });

    client.on('error', (err) => {
      handleClientError(attempt, err);
    });

    client.on('close', () => {
      handleClientClose(attempt);
    });
    client.on('connect', () => {
      try { assertSocket(attempt); }
      catch { failAttemptInternal(attempt, 'TARGET_NOT_ALLOWED', '实际连接端点未通过目标保护校验'); }
    });

    try {
      client.connect({
        host: resolvedAddress,
        port,
        username,
        readyTimeout: config.sshConnectTimeoutMs,
        keepaliveInterval: config.sshKeepaliveIntervalMs,
        keepaliveCountMax: config.sshKeepaliveMax,
        // No hostHash: ssh2 must pass the raw key (not a hex digest).
        hostVerifier: (keyBuffer, verifyCallback) => {
          handleHostVerification(attempt, keyBuffer, verifyCallback);
        },
        authHandler: (methodsLeft, partialSuccess, authCallback) => {
          handleAuthStage(attempt, methodsLeft, partialSuccess, authCallback);
        }
      });
    } catch (err) {
      failAttemptInternal(attempt, 'TARGET_IO_ERROR', err?.message || 'SSH 启动失败');
    }

    emitAttemptChanged(attempt);
    return toAttemptDto(attempt);
  }

  function clearAttemptTimers(attempt) {
    if (attempt.connectTimer) {
      clearTimeout(attempt.connectTimer);
      attempt.connectTimer = null;
    }
    if (attempt.confirmTimer) {
      clearTimeout(attempt.confirmTimer);
      attempt.confirmTimer = null;
    }
    attempt.pendingPassword = null;
  }

  function handleHostVerification(attempt, keyBuffer, verifyCallback) {
    try { assertSocket(attempt); }
    catch { failAttemptInternal(attempt, 'TARGET_NOT_ALLOWED', '实际连接端点未通过目标保护校验'); verifyCallback(false); return; }
    if (['cancelled', 'failed', 'expired'].includes(attempt.state)) {
      verifyCallback(false);
      return;
    }

    let algorithm = 'ssh-ed25519';
    let fingerprint = '';
    if (keyBuffer && typeof keyBuffer === 'object' && !Buffer.isBuffer(keyBuffer) && keyBuffer.fingerprint) {
      algorithm = keyBuffer.algorithm || 'ssh-ed25519';
      fingerprint = keyBuffer.fingerprint.startsWith('SHA256:')
        ? keyBuffer.fingerprint
        : `SHA256:${keyBuffer.fingerprint}`;
    } else {
      fingerprint = computeKeyFingerprint(keyBuffer);
      if (Buffer.isBuffer(keyBuffer) && keyBuffer.length > 4) {
        const len = keyBuffer.readUInt32BE(0);
        if (len > 0 && len <= 64 && 4 + len <= keyBuffer.length) {
          algorithm = keyBuffer.subarray(4, 4 + len).toString('ascii');
        }
      }
    }

    let trustedRecords;
    try {
      trustedRecords = desktopRepo.listHostTrust(attempt.userId, {
        host: attempt.host,
        port: attempt.port
      });
    } catch {
      failAttemptInternal(
        attempt,
        'HOST_TRUST_STORE_ERROR',
        '读取主机信任数据库失败，已阻断连接'
      );
      verifyCallback(false);
      return;
    }

    if (trustedRecords.length > 0) {
      const matched = trustedRecords.find(
        (r) => r.algorithm === algorithm && r.fingerprint === fingerprint
      );
      if (!matched) {
        const known = trustedRecords[0];
        attempt.hostKey = {
          algorithm,
          fingerprint,
          knownFingerprint: known.fingerprint
        };
        failAttemptInternal(
          attempt,
          'HOST_KEY_CHANGED',
          '服务器身份与已记住的记录不一致，已阻断连接。请通过可信渠道核实变化，再清除旧记录并重新核验。'
        );
        verifyCallback(false);
        return;
      }

      attempt.hostKey = {
        algorithm,
        fingerprint,
        knownFingerprint: matched.fingerprint
      };
      attempt.hostConfirmed = true;
      attempt.state = 'awaiting-password';
      if (attempt.connectTimer) {
        clearTimeout(attempt.connectTimer);
        attempt.connectTimer = null;
      }
      emitAttemptChanged(attempt);
      verifyCallback(true);
      return;
    }

    // First-time host key: pause hostVerifier until explicit user confirmation
    attempt.hostKey = {
      algorithm,
      fingerprint,
      knownFingerprint: null
    };
    attempt.state = 'awaiting-host-confirmation';
    if (attempt.connectTimer) {
      clearTimeout(attempt.connectTimer);
      attempt.connectTimer = null;
    }
    attempt.hostDecisionCallback = (accepted) => {
      attempt.hostDecisionCallback = null;
      if (!accepted || ['cancelled', 'failed', 'expired'].includes(attempt.state)) {
        verifyCallback(false);
        return;
      }
      attempt.hostConfirmed = true;
      attempt.state = 'awaiting-password';
      emitAttemptChanged(attempt);
      verifyCallback(true);
    };
    emitAttemptChanged(attempt);
  }

  function handleAuthStage(attempt, methodsLeft, partialSuccess, authCallback) {
    if (['cancelled', 'failed', 'expired'].includes(attempt.state)) {
      return authCallback(false);
    }
    if (!attempt.hostConfirmed) {
      failAttemptInternal(attempt, 'INVALID_STATE', '主机指纹尚未确认，禁止发送认证凭据');
      return authCallback(false);
    }

    if (Array.isArray(methodsLeft) && !methodsLeft.includes('password')) {
      failAttemptInternal(
        attempt,
        'AUTH_METHOD_UNSUPPORTED',
        '目标 SSH 服务不支持 password 认证方式'
      );
      return authCallback(false);
    }

    // If we already tried password once and ssh2 calls authHandler again, authentication failed
    if (attempt.passwordSubmitted) {
      attempt.pendingPassword = null;
      failAttemptInternal(attempt, 'SSH_AUTH_FAILED', 'SSH 用户名或密码错误');
      return authCallback(false);
    }

    const proceedWithPassword = (password) => {
      attempt.authDecisionCallback = null;
      if (['cancelled', 'failed', 'expired'].includes(attempt.state)) {
        return authCallback(false);
      }
      attempt.passwordSubmitted = true;
      attempt.state = 'authenticating';
      attempt.connectTimer = setTimeout(() => {
        if (attempt.state === 'authenticating') {
          failAttemptInternal(attempt, 'SSH_TIMEOUT', 'SSH 密码认证超时');
        }
      }, config.sshConnectTimeoutMs);
      if (typeof attempt.connectTimer.unref === 'function') {
        attempt.connectTimer.unref();
      }
      emitAttemptChanged(attempt);
      authCallback({
        type: 'password',
        username: attempt.username,
        password
      });
    };

    if (typeof attempt.pendingPassword === 'string') {
      const pwd = attempt.pendingPassword;
      attempt.pendingPassword = null;
      proceedWithPassword(pwd);
      return;
    }

    attempt.state = 'awaiting-password';
    attempt.authDecisionCallback = proceedWithPassword;
    emitAttemptChanged(attempt);
  }

  function confirmAttemptHost(attemptId, owner, { algorithm, fingerprint, accept }) {
    const attempt = getAttemptForOwner(attemptId, owner);
    if (attempt.state !== 'awaiting-host-confirmation') {
      throw new DesktopError(409, 'INVALID_STATE', '当前连接尝试不在等待主机指纹确认状态');
    }
    if (
      !attempt.hostKey ||
      attempt.hostKey.algorithm !== algorithm ||
      attempt.hostKey.fingerprint !== fingerprint ||
      accept !== true
    ) {
      throw new DesktopError(400, 'INVALID_INPUT', '确认的指纹信息与当前连接尝试不匹配');
    }
    if (typeof attempt.hostDecisionCallback === 'function') {
      attempt.hostDecisionCallback(true);
    }
    return toAttemptDto(attempt);
  }

  function authenticateAttempt(attemptId, owner, { password }) {
    const attempt = getAttemptForOwner(attemptId, owner);
    limitAttempt('authenticate', { ...owner, source: attempt.source }, attempt.host, attempt.resolvedAddress);
    if (typeof password !== 'string' || password.length === 0) {
      throw new DesktopError(400, 'INVALID_INPUT', 'SSH 密码不能为空');
    }
    if (attempt.state !== 'awaiting-password') {
      throw new DesktopError(
        409,
        'INVALID_STATE',
        '当前连接尝试尚未完成指纹确认或不在等待密码状态'
      );
    }
    if (typeof attempt.authDecisionCallback === 'function') {
      attempt.authDecisionCallback(password);
    } else {
      attempt.pendingPassword = password;
    }
    return toAttemptDto(attempt);
  }

  function handleClientReady(attempt) {
    try { assertSocket(attempt); }
    catch { failAttemptInternal(attempt, 'TARGET_NOT_ALLOWED', '实际连接端点未通过目标保护校验'); return; }
    clearAttemptTimers(attempt);
    const desktop = desktops.get(attempt.desktopId);

    // Atomic convergence between cancel and ready
    if (
      !desktop ||
      desktop.state === 'closed' ||
      ['cancelled', 'failed', 'expired'].includes(attempt.state)
    ) {
      try {
        attempt.client?.end();
      } catch {
        // ignore
      }
      return;
    }

    let trustResult;
    try {
      trustResult = desktopRepo.saveTrustedHost({
        userId: attempt.userId,
        canonicalHost: attempt.host,
        port: attempt.port,
        algorithm: attempt.hostKey.algorithm,
        fingerprint: attempt.hostKey.fingerprint,
        rememberHostKey: attempt.rememberHostKey
      });
    } catch {
      failAttemptInternal(attempt, 'HOST_TRUST_STORE_ERROR', '核对或保存服务器身份失败，已中止连接');
      return;
    }

    if (trustResult.status === 'conflict') {
      if (trustResult.existing?.[0]) attempt.hostKey.knownFingerprint = trustResult.existing[0].fingerprint;
      attempt.state = 'failed';
      attempt.error = {
        code: 'HOST_KEY_CHANGED',
        message: '并发主机指纹冲突，连接已中止'
      };
      try {
        attempt.client?.end();
      } catch {
        // ignore
      }
      if (desktop.activeAttemptId === attempt.attemptId) {
        desktop.activeAttemptId = null;
      }
      emitAttemptChanged(attempt);
      return;
    }

    const connectionId = `conn_${nanoid(16)}`;
    desktop.generationCounter += 1;
    const generation = desktop.generationCounter;
    const now = Date.now();
    const targetIdentity = buildTargetIdentity({
      host: attempt.host,
      port: attempt.port,
      username: attempt.username,
      fingerprint: attempt.hostKey.fingerprint
    });

    const initialCapabilities = new Map([
      [
        'pty',
        {
          id: 'pty',
          provider: 'ssh-pty',
          state: 'available',
          readable: true,
          writable: true,
          reasonCode: 'PENDING_FIRST_TERMINAL',
          providerVersion: null,
          details: { verified: false },
          observedAt: now
        }
      ],
      [
        'sftp',
        {
          id: 'sftp',
          provider: 'openssh-sftp',
          state: 'probing',
          readable: false,
          writable: false,
          reasonCode: null,
          providerVersion: null,
          details: null,
          observedAt: now
        }
      ],
      [
        'system.helper',
        {
          id: 'system.helper',
          provider: 'chery-desktop-helper',
          state: 'probing',
          readable: false,
          writable: false,
          reasonCode: null,
          providerVersion: null,
          details: null,
          observedAt: now
        }
      ],
      [
        'network',
        {
          id: 'network',
          provider: 'NetworkManager',
          state: 'probing',
          readable: false,
          writable: false,
          reasonCode: null,
          providerVersion: null,
          details: null,
          observedAt: now
        }
      ],
      [
        'bluetooth',
        {
          id: 'bluetooth',
          provider: 'BlueZ',
          state: 'probing',
          readable: false,
          writable: false,
          reasonCode: null,
          providerVersion: null,
          details: null,
          observedAt: now
        }
      ],
      [
        'audio',
        {
          id: 'audio',
          provider: 'PipeWire/WirePlumber',
          state: 'probing',
          readable: false,
          writable: false,
          reasonCode: null,
          providerVersion: null,
          details: null,
          observedAt: now
        }
      ]
    ]);

    const conn = {
      connectionId,
      desktopId: desktop.desktopId,
      userId: attempt.userId,
      siteSessionId: attempt.siteSessionId,
      profileId: attempt.profileId,
      host: attempt.host,
      resolvedAddress: attempt.resolvedAddress,
      port: attempt.port,
      username: attempt.username,
      algorithm: attempt.hostKey.algorithm,
      fingerprint: attempt.hostKey.fingerprint,
      targetIdentity,
      state: 'connected',
      generation,
      homePath: null,
      client: attempt.client,
      sftp: null,
      sftpPromise: null,
      supportsPosixRename: false,
      supportsStatVfs: false,
      capabilities: initialCapabilities,
      terminals: new Map(),
      terminalOrdinalCounter: 0,
      helperBridge: null,
      createdAt: now
    };

    connections.set(connectionId, conn);
    desktop.activeConnectionId = connectionId;
    desktop.activeAttemptId = null;

    attempt.state = 'connected';
    attempt.connectionId = connectionId;
    emitAttemptChanged(attempt);
    emitConnectionChanged(conn);
    emitCapabilitiesChanged(conn);

    if (typeof onConnectionEstablishedHook === 'function') {
      Promise.resolve(onConnectionEstablishedHook(conn)).catch(() => {
        // Probing errors are handled per capability
      });
    }
  }

  function handleClientError(attempt, err) {
    if (attempt.state === 'connected' && attempt.connectionId) {
      const conn = connections.get(attempt.connectionId);
      if (conn && conn.state !== 'closed' && conn.state !== 'closing') {
        conn.state = 'offline';
        emitConnectionChanged(conn);
        cleanupConnectionResources(conn, 'transport-error');
      }
      return;
    }

    if (['cancelled', 'failed', 'expired'].includes(attempt.state)) {
      return;
    }

    const msg = String(err?.message || '');
    const level = String(err?.level || '');
    if (level === 'client-authentication' || /authentication failed/i.test(msg)) {
      failAttemptInternal(attempt, 'SSH_AUTH_FAILED', 'SSH 用户名或密码错误');
    } else if (/timed out/i.test(msg)) {
      failAttemptInternal(attempt, 'SSH_TIMEOUT', 'SSH 连接超时');
    } else {
      failAttemptInternal(attempt, 'TARGET_IO_ERROR', msg || 'SSH 传输错误');
    }
  }

  function handleClientClose(attempt) {
    if (attempt.state === 'connected' && attempt.connectionId) {
      const conn = connections.get(attempt.connectionId);
      if (conn && conn.state !== 'closed') {
        if (conn.state !== 'closing') {
          conn.state = 'offline';
          emitConnectionChanged(conn);
        }
        cleanupConnectionResources(conn, 'transport-closed');
      }
      return;
    }
    if (!['connected', 'cancelled', 'failed', 'expired'].includes(attempt.state)) {
      failAttemptInternal(attempt, 'TARGET_IO_ERROR', '远端主机关闭了连接');
    }
  }

  function failAttemptInternal(attempt, code, message) {
    if (['connected', 'cancelled', 'failed', 'expired'].includes(attempt.state)) {
      return;
    }
    clearAttemptTimers(attempt);
    attempt.state = 'failed';
    attempt.error = { code, message };
    const desktop = desktops.get(attempt.desktopId);
    if (desktop && desktop.activeAttemptId === attempt.attemptId) {
      desktop.activeAttemptId = null;
    }
    try {
      attempt.client?.end();
    } catch {
      // ignore
    }
    emitAttemptChanged(attempt);
  }

  function expireAttemptInternal(attempt) {
    if (['connected', 'cancelled', 'failed', 'expired'].includes(attempt.state)) {
      return;
    }
    clearAttemptTimers(attempt);
    attempt.state = 'expired';
    attempt.error = {
      code: 'ATTEMPT_EXPIRED',
      message: '连接确认等待超时，请重新发起连接'
    };
    const desktop = desktops.get(attempt.desktopId);
    if (desktop && desktop.activeAttemptId === attempt.attemptId) {
      desktop.activeAttemptId = null;
    }
    try {
      attempt.client?.end();
    } catch {
      // ignore
    }
    emitAttemptChanged(attempt);
  }

  function cancelAttemptInternal(attemptId, reason = 'user-cancelled') {
    const attempt = attempts.get(attemptId);
    if (!attempt) return null;
    if (attempt.state === 'connected') {
      return toAttemptDto(attempt);
    }
    if (['cancelled', 'failed', 'expired'].includes(attempt.state)) {
      return toAttemptDto(attempt);
    }
    clearAttemptTimers(attempt);
    attempt.state = 'cancelled';
    attempt.error = {
      code: 'CANCELLED',
      message: reason === 'user-cancelled' ? '已取消连接尝试' : '桌面关闭导致连接尝试取消'
    };
    if (typeof attempt.hostDecisionCallback === 'function') {
      const cb = attempt.hostDecisionCallback;
      attempt.hostDecisionCallback = null;
      try {
        cb(false);
      } catch {
        // ignore
      }
    }
    const desktop = desktops.get(attempt.desktopId);
    if (desktop && desktop.activeAttemptId === attempt.attemptId) {
      desktop.activeAttemptId = null;
    }
    try {
      attempt.client?.end();
    } catch {
      // ignore
    }
    emitAttemptChanged(attempt);
    return toAttemptDto(attempt);
  }

  function getAttemptForOwner(attemptId, { userId, siteSessionId, desktopId = null }) {
    const attempt = attempts.get(attemptId);
    if (
      !attempt ||
      attempt.userId !== userId ||
      attempt.siteSessionId !== siteSessionId ||
      (desktopId && attempt.desktopId !== desktopId)
    ) {
      throw new DesktopError(404, 'RESOURCE_NOT_FOUND', '连接尝试不存在');
    }
    return attempt;
  }

  function cancelAttempt(attemptId, owner) {
    const attempt = getAttemptForOwner(attemptId, owner);
    return cancelAttemptInternal(attempt.attemptId, 'user-cancelled');
  }

  function getConnectionForOwner(
    connectionId,
    { userId, siteSessionId, desktopId = null, requireConnected = false }
  ) {
    const conn = connections.get(connectionId);
    if (
      !conn ||
      conn.userId !== userId ||
      conn.siteSessionId !== siteSessionId ||
      (desktopId && conn.desktopId !== desktopId)
    ) {
      throw new DesktopError(404, 'RESOURCE_NOT_FOUND', 'SSH 连接不存在');
    }
    if (requireConnected && conn.state !== 'connected' && conn.state !== 'degraded') {
      throw new DesktopError(409, 'INVALID_STATE', '当前 SSH 连接已断开或不可用');
    }
    return conn;
  }

  function cleanupConnectionResources(conn, reason = 'closed') {
    conn.cancelSftpStartup?.();
    for (const term of conn.terminals.values()) {
      clearTimeout(term.startupTimer);
      if (term.state !== 'closed' && term.state !== 'exited') {
        term.state = 'closed';
        try {
          term.stream?.close();
        } catch {
          // ignore
        }
      }
    }
    if (conn.sftp) {
      try {
        conn.sftp.end?.();
      } catch {
        // ignore
      }
      conn.sftp = null;
      conn.sftpPromise = null;
    }
    if (conn.helperBridge && typeof conn.helperBridge.close === 'function') {
      try {
        conn.helperBridge.close(reason);
      } catch {
        // ignore
      }
      conn.helperBridge = null;
    }
    taskRegistry.handleConnectionClosed(conn.connectionId, reason);
    if (typeof onConnectionClosedHook === 'function') {
      try {
        onConnectionClosedHook(conn, reason);
      } catch {
        // ignore
      }
    }
  }

  function closeConnectionInternal(connectionId, reason = 'closed') {
    const conn = connections.get(connectionId);
    if (!conn) return { state: 'closed' };
    if (conn.state === 'closed') {
      return { state: 'closed' };
    }
    conn.state = 'closing';
    cleanupConnectionResources(conn, reason);
    try {
      conn.client?.end();
    } catch {
      // ignore
    }
    conn.state = 'closed';
    const desktop = desktops.get(conn.desktopId);
    if (desktop && desktop.activeConnectionId === connectionId) {
      desktop.activeConnectionId = null;
    }
    emitConnectionChanged(conn);
    return { state: 'closed' };
  }

  function closeConnection(connectionId, owner) {
    const conn = getConnectionForOwner(connectionId, owner);
    return closeConnectionInternal(conn.connectionId, 'user-closed');
  }

  function updateCapability(conn, id, patch) {
    const existing = conn.capabilities.get(id) || {
      id,
      provider: id,
      state: 'unavailable',
      readable: false,
      writable: false,
      reasonCode: null,
      providerVersion: null,
      details: null,
      observedAt: Date.now()
    };
    const updated = {
      ...existing,
      ...patch,
      id,
      observedAt: Date.now()
    };
    conn.capabilities.set(id, updated);

    // Recompute degraded state if sftp or pty fails while transport is still up
    if (conn.state === 'connected' || conn.state === 'degraded') {
      const sftpCap = conn.capabilities.get('sftp');
      const ptyCap = conn.capabilities.get('pty');
      const isDegraded =
        (sftpCap && sftpCap.state !== 'available' && sftpCap.state !== 'probing') ||
        (ptyCap && ptyCap.state !== 'available');
      const nextState = isDegraded ? 'degraded' : 'connected';
      if (conn.state !== nextState) {
        conn.state = nextState;
        emitConnectionChanged(conn);
      }
    }

    emitCapabilitiesChanged(conn);
    return updated;
  }

  function getCapabilities(connectionId, owner) {
    const conn = getConnectionForOwner(connectionId, owner);
    return {
      capabilities: Array.from(conn.capabilities.values()),
      limits: config.limits
    };
  }

  async function ensureSftp(conn) {
    if (!['connected', 'degraded'].includes(conn.state)) throw new DesktopError(409, 'CONNECTION_CLOSED', 'SSH 连接已断开');
    if (conn.sftp) {
      return conn.sftp;
    }
    if (conn.sftpPromise) {
      return conn.sftpPromise;
    }
    const pending = Promise.resolve().then(() => new Promise((resolve, reject) => {
      let settled = false;
      let channel = null;
      const closeChannel = (sftp) => { try { sftp?.end?.(); } catch { /* already closed */ } };
      const fail = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        conn.cancelSftpStartup = null;
        if (conn.sftp === channel) conn.sftp = null;
        closeChannel(channel);
        if (['connected', 'degraded'].includes(conn.state)) updateCapability(conn, 'sftp', {
          state: 'service-unavailable', readable: false, writable: false,
          reasonCode: error.code, details: { message: error.message }
        });
        reject(error);
      };
      const timer = setTimeout(() => fail(new DesktopError(504, 'TIMEOUT', '启动 SFTP 或读取 home 超时')), config.readTimeoutMs);
      timer.unref?.();
      conn.cancelSftpStartup = () => fail(new DesktopError(409, 'CONNECTION_CLOSED', 'SFTP 启动已取消'));
      if (!['connected', 'degraded'].includes(conn.state)) return conn.cancelSftpStartup();
      try {
      conn.client.sftp((err, sftp) => {
        if (settled || !['connected', 'degraded'].includes(conn.state)) {
          sftp?.on?.('error', () => {});
          closeChannel(sftp);
          return fail(new DesktopError(409, 'CONNECTION_CLOSED', 'SFTP 启动已取消'));
        }
        if (err || !sftp) {
          return fail(new DesktopError(502, 'SFTP_UNAVAILABLE', err?.message || '目标 SSH 服务未开启 SFTP 子系统'));
        }

        channel = sftp;
        sftp.desktopReadTimeoutMs = config.readTimeoutMs;
        const onClosed = () => {
          if (!settled) return fail(new DesktopError(502, 'SFTP_UNAVAILABLE', 'SFTP 通道在初始化期间中断'));
          if (conn.sftp !== sftp) return;
          conn.sftp = null;
          if (['connected', 'degraded'].includes(conn.state)) updateCapability(conn, 'sftp', {
            state: 'service-unavailable', readable: false, writable: false,
            reasonCode: 'SFTP_CLOSED', details: { message: 'SFTP 通道已关闭，可重新检测' }
          });
        };
        sftp.on?.('error', onClosed);
        sftp.on?.('close', onClosed);
        const openSshExt = sftp._extensions || sftp.extensions || {};
        conn.supportsPosixRename =
          typeof sftp.ext_openssh_rename === 'function' &&
          (Boolean(openSshExt['posix-rename@openssh.com']) ||
            sftp._isMockPosixRenameSupported === true);
        conn.supportsStatVfs = typeof sftp.ext_openssh_statvfs === 'function';

        try { sftp.realpath('.', (rpErr, absPath) => {
          if (settled) return;
          if (!['connected', 'degraded'].includes(conn.state)) return conn.cancelSftpStartup?.();
          settled = true;
          clearTimeout(timer);
          conn.cancelSftpStartup = null;
          conn.sftp = sftp;
          if (!rpErr && typeof absPath === 'string' && absPath.startsWith('/') && !absPath.includes('\0')) {
            conn.homePath = absPath;
          } else conn.homePath = null;
          updateCapability(conn, 'sftp', {
            state: 'available',
            readable: true,
            writable: true,
            reasonCode: conn.homePath ? null : 'HOME_PATH_UNAVAILABLE',
            details: {
              homePath: conn.homePath,
              posixRename: conn.supportsPosixRename,
              statvfs: conn.supportsStatVfs
            }
          });
          emitConnectionChanged(conn);
          resolve(sftp);
        }); } catch (error) { fail(new DesktopError(502, 'SFTP_UNAVAILABLE', error.message || '无法读取 SFTP home')); }
      });
      } catch (error) { fail(new DesktopError(502, 'SFTP_UNAVAILABLE', error.message || '无法启动 SFTP')); }
    }));
    conn.sftpPromise = pending;
    try { return await pending; }
    finally { if (conn.sftpPromise === pending) conn.sftpPromise = null; }
  }

  // ==================== PTY Terminals ====================

  function clampCols(cols) {
    const n = Number(cols) || 80;
    return Math.min(Math.max(Math.trunc(n), 20), 500);
  }

  function clampRows(rows) {
    const n = Number(rows) || 24;
    return Math.min(Math.max(Math.trunc(n), 5), 200);
  }

  function listTerminals(connectionId, owner) {
    const conn = getConnectionForOwner(connectionId, owner);
    return {
      items: Array.from(conn.terminals.values()).map(toTerminalDto)
    };
  }

  function createTerminal(connectionId, owner, { cols = 80, rows = 24 } = {}) {
    const conn = getConnectionForOwner(connectionId, {
      ...owner,
      requireConnected: true
    });

    const activeTerms = Array.from(conn.terminals.values()).filter(
      (t) => t.state === 'creating' || t.state === 'ready'
    );
    if (activeTerms.length >= config.maxTerminalsPerConnection) {
      throw new DesktopError(
        429,
        'LIMIT_EXCEEDED',
        `每个连接最多同时打开 ${config.maxTerminalsPerConnection} 个终端`
      );
    }

    const safeCols = clampCols(cols);
    const safeRows = clampRows(rows);
    conn.terminalOrdinalCounter += 1;
    const terminalId = `trm_${nanoid(16)}`;

    const term = {
      terminalId,
      connectionId: conn.connectionId,
      desktopId: conn.desktopId,
      ordinal: conn.terminalOrdinalCounter,
      state: 'creating',
      cols: safeCols,
      rows: safeRows,
      exitCode: null,
      signal: null,
      stream: null,
      expectedInputSeq: 1,
      outputSeq: 0,
      sentBytes: 0,
      ackedBytes: 0,
      pausedByBackpressure: false
    };

    conn.terminals.set(terminalId, term);

    const shellReady = (err, stream) => {
        clearTimeout(term.startupTimer);
        if (term.state !== 'creating' || !['connected', 'degraded'].includes(conn.state)) {
          stream?.on?.('error', () => {});
          stream?.stderr?.on?.('error', () => {});
          try { stream?.close(); } catch { /* late channel */ }
          return;
        }
        if (err || !stream) {
          term.state = 'error';
          updateCapability(conn, 'pty', { state: 'service-unavailable', readable: false, writable: false,
            reasonCode: 'PTY_UNAVAILABLE', details: { message: err?.message || '无法分配 PTY 终端' } });
          emitDesktopEvent?.(conn.desktopId, 'terminal.error', { code: 'PTY_UNAVAILABLE', message: err?.message || '无法分配 PTY 终端' }, { connectionId: conn.connectionId, terminalId });
          return;
        }
        attachTerminalStream(stream);
    };
    term.startupTimer = setTimeout(() => shellReady(new Error('分配 PTY 超时，请新建终端')), config.readTimeoutMs);
    term.startupTimer.unref?.();
    try { conn.client.shell(
      {
        term: 'xterm-256color',
        cols: safeCols,
        rows: safeRows
      },
      shellReady
    ); } catch (error) { shellReady(error); }
    function attachTerminalStream(stream) {
        term.stream = stream;
        const onStreamError = () => {
          if (term.state === 'closed' || term.state === 'error') return;
          term.state = 'error';
          try { stream.close(); } catch { /* already closed */ }
          emitDesktopEvent?.(conn.desktopId, 'terminal.error', { code: 'TERMINAL_IO_ERROR', message: '终端通道发生错误，请新建终端；不重放输入' }, { connectionId: conn.connectionId, terminalId });
        };
        stream.on('error', onStreamError);
        stream.stderr?.on('error', onStreamError);
        term.state = 'ready';
        updateCapability(conn, 'pty', {
          state: 'available',
          readable: true,
          writable: true,
          reasonCode: null,
          details: { verified: true }
        });

        if (typeof emitDesktopEvent === 'function') {
          emitDesktopEvent(conn.desktopId, 'terminal.ready', toTerminalDto(term), {
            connectionId: conn.connectionId,
            terminalId
          });
        }

        stream.on('data', (chunk) => {
          handleTerminalStreamData(conn, term, chunk);
        });

        if (stream.stderr) {
          stream.stderr.on('data', (chunk) => {
            handleTerminalStreamData(conn, term, chunk);
          });
        }

        stream.on('exit', (code, signal) => {
          term.exitCode = typeof code === 'number' ? code : null;
          term.signal = signal || null;
          if (term.state !== 'closed') {
            term.state = 'exited';
            if (typeof emitDesktopEvent === 'function') {
              emitDesktopEvent(
                conn.desktopId,
                'terminal.exit',
                {
                  exitCode: term.exitCode,
                  signal: term.signal
                },
                { connectionId: conn.connectionId, terminalId }
              );
            }
          }
        });

        stream.on('close', () => {
          if (term.state === 'ready' || term.state === 'creating') {
            term.state = 'exited';
            if (typeof emitDesktopEvent === 'function') {
              emitDesktopEvent(
                conn.desktopId,
                'terminal.exit',
                {
                  exitCode: term.exitCode,
                  signal: term.signal
                },
                { connectionId: conn.connectionId, terminalId }
              );
            }
          }
        });
    }

    return toTerminalDto(term);
  }

  function handleTerminalStreamData(conn, term, rawChunk) {
    if (term.state !== 'ready') return;
    const buf = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
    const MAX_CHUNK = 16384; // 16KiB per frame

    for (let offset = 0; offset < buf.length; offset += MAX_CHUNK) {
      const slice = buf.subarray(offset, Math.min(offset + MAX_CHUNK, buf.length));
      term.outputSeq += 1;
      term.sentBytes += slice.length;
      const inFlightBytes = term.sentBytes - term.ackedBytes;
      const wsBuffered =
        typeof getDesktopSocketBufferedAmount === 'function'
          ? getDesktopSocketBufferedAmount(conn.desktopId)
          : 0;
      const effectivePending = inFlightBytes + wsBuffered;

      if (effectivePending > config.terminalOutputHardBytes) {
        term.state = 'error';
        try {
          term.stream?.close();
        } catch {
          // ignore
        }
        if (typeof emitDesktopEvent === 'function') {
          emitDesktopEvent(
            conn.desktopId,
            'terminal.error',
            {
              code: 'BACKPRESSURE_LIMIT',
              message: '终端输出积压超过硬上限，已保护性关闭该终端通道'
            },
            { connectionId: conn.connectionId, terminalId: term.terminalId }
          );
        }
        return;
      }

      if (typeof emitDesktopEvent === 'function') {
        emitDesktopEvent(
          conn.desktopId,
          'terminal.output',
          {
            outputSeq: term.outputSeq,
            dataBase64: slice.toString('base64'),
            byteLength: slice.length
          },
          { connectionId: conn.connectionId, terminalId: term.terminalId }
        );
      }

      if (
        effectivePending >= config.terminalOutputHighBytes &&
        !term.pausedByBackpressure
      ) {
        term.pausedByBackpressure = true;
        try {
          term.stream?.pause?.();
        } catch {
          // ignore
        }
      }
    }
  }

  function handleTerminalInput(desktopId, { connectionId, terminalId, inputSeq, data }) {
    const desktop = desktops.get(desktopId);
    if (!desktop || desktop.state !== 'open') {
      throw new DesktopError(409, 'INVALID_STATE', '桌面未就绪');
    }
    const conn = connections.get(connectionId);
    if (!conn || conn.desktopId !== desktopId || (conn.state !== 'connected' && conn.state !== 'degraded')) {
      throw new DesktopError(404, 'RESOURCE_NOT_FOUND', '连接不可用');
    }
    const term = conn.terminals.get(terminalId);
    if (!term || term.state !== 'ready' || !term.stream) {
      throw new DesktopError(409, 'INVALID_STATE', '终端未就绪或已退出');
    }
    if (!Number.isInteger(inputSeq) || inputSeq !== term.expectedInputSeq) {
      throw new DesktopError(
        409,
        'SEQUENCE_MISMATCH',
        `终端输入序号不连续，期望 ${term.expectedInputSeq}，收到 ${inputSeq}`
      );
    }
    if (typeof data !== 'string') {
      throw new DesktopError(400, 'INVALID_INPUT', '终端输入 data 必须是字符串');
    }
    const byteLen = Buffer.byteLength(data, 'utf8');
    // Each syntactically valid input frame is consumed once, including a
    // rejected backpressure frame. Never replay shell input automatically.
    term.expectedInputSeq += 1;
    if (byteLen > config.terminalInputQueueBytes) {
      throw new DesktopError(413, 'LIMIT_EXCEEDED', '单次终端输入超过队列上限');
    }
    if (Number(term.stream.writableLength || 0) + byteLen > config.terminalInputQueueBytes) {
      throw new DesktopError(429, 'INPUT_BACKPRESSURE_LIMIT', '远端尚未消费输入，请稍后重试');
    }
    term.stream.write(data, 'utf8');
  }

  function handleTerminalResize(desktopId, { connectionId, terminalId, cols, rows }) {
    const conn = connections.get(connectionId);
    if (!conn || conn.desktopId !== desktopId) {
      throw new DesktopError(404, 'RESOURCE_NOT_FOUND', '连接不存在');
    }
    const term = conn.terminals.get(terminalId);
    if (!term || term.state !== 'ready' || !term.stream) {
      return;
    }
    const safeCols = clampCols(cols);
    const safeRows = clampRows(rows);
    term.cols = safeCols;
    term.rows = safeRows;
    try {
      term.stream.setWindow?.(safeRows, safeCols, 0, 0);
    } catch {
      // ignore
    }
  }

  function handleTerminalAck(desktopId, { connectionId, terminalId, outputSeq, processedBytes }) {
    const conn = connections.get(connectionId);
    if (!conn || conn.desktopId !== desktopId) {
      throw new DesktopError(404, 'RESOURCE_NOT_FOUND', '连接不存在');
    }
    const term = conn.terminals.get(terminalId);
    if (!term) {
      return;
    }
    const bytes = Number(processedBytes);
    if (!Number.isInteger(bytes) || bytes < term.ackedBytes || bytes > term.sentBytes) {
      throw new DesktopError(400, 'INVALID_ACK', '终端 ACK 字节数超出已发送范围');
    }
    if (outputSeq !== undefined && (!Number.isInteger(outputSeq) || outputSeq > term.outputSeq)) {
      throw new DesktopError(400, 'INVALID_ACK', '终端 ACK outputSeq 无效');
    }
    term.ackedBytes = bytes;
    const inFlightBytes = term.sentBytes - term.ackedBytes;
    const wsBuffered =
      typeof getDesktopSocketBufferedAmount === 'function'
        ? getDesktopSocketBufferedAmount(conn.desktopId)
        : 0;
    if (
      term.pausedByBackpressure &&
      inFlightBytes + wsBuffered <= config.terminalOutputLowBytes
    ) {
      term.pausedByBackpressure = false;
      try {
        term.stream?.resume?.();
      } catch {
        // ignore
      }
    }
  }

  function closeTerminal(connectionId, terminalId, owner) {
    const conn = getConnectionForOwner(connectionId, owner);
    const term = conn.terminals.get(terminalId);
    if (!term) {
      throw new DesktopError(404, 'RESOURCE_NOT_FOUND', '终端不存在');
    }
    if (term.state !== 'closed') {
      clearTimeout(term.startupTimer);
      term.state = 'closed';
      try {
        term.stream?.close();
      } catch {
        // ignore
      }
    }
    return { state: 'closed' };
  }

  function closeConnectionsForHostTrust(userId, { host, port }) {
    for (const resolution of pendingResolutions.values()) {
      if (resolution.userId === userId && resolution.host === host && resolution.port === Number(port)) resolution.cancelled = true;
    }
    for (const attempt of attempts.values()) {
      if (attempt.userId === userId && attempt.host === host && attempt.port === Number(port)) {
        cancelAttemptInternal(attempt.attemptId, 'host-trust-forgotten');
      }
    }
    for (const conn of connections.values()) {
      if (
        conn.userId === userId &&
        conn.host === host &&
        conn.port === Number(port) &&
        conn.state !== 'closed'
      ) {
        closeConnectionInternal(conn.connectionId, 'host-trust-forgotten');
      }
    }
  }
  function prune() {
    const now = Date.now();
    for (const [id, desktop] of desktops) {
      if (desktop.state === 'open' && desktop.accessExpiresAt <= now) revokeSessionDesktops(desktop.siteSessionId, 'AUTH_EXPIRED');
      if (desktop.state === 'closed') desktops.delete(id);
    }
    for (const [id, attempt] of attempts) {
      if (now - attempt.createdAt > config.sshConfirmTtlMs && ['connected', 'failed', 'cancelled', 'expired'].includes(attempt.state)) attempts.delete(id);
    }
    for (const [id, conn] of connections) if (conn.state === 'closed' && now - conn.createdAt > config.sshConfirmTtlMs) connections.delete(id);
    for (const [id, ticket] of wsTickets) if (ticket.expiresAt <= now || !desktops.has(ticket.desktopId)) wsTickets.delete(id);
  }

  function shutdown() {
    for (const desktop of desktops.values()) clearTimeout(desktop.detachedTimer);
    for (const attempt of attempts.values()) {
      clearAttemptTimers(attempt);
      try {
        attempt.client?.end();
      } catch {
        // ignore
      }
    }
    for (const conn of connections.values()) {
      closeConnectionInternal(conn.connectionId, 'server-shutdown');
    }
    attempts.clear();
    connections.clear();
    desktops.clear();
    wsTickets.clear();
  }

  return {
    prune,
    setHooks,
    desktops,
    attempts,
    connections,
    createDesktop,
    getDesktopForOwner,
    reauthorizeDesktop,
    createWsTicket,
    consumeWsTicket,
    closeDesktop,
    releaseControlResources,
    attachControl,
    revokeSessionDesktops,
    startAttempt,
    getAttemptForOwner,
    confirmAttemptHost,
    authenticateAttempt,
    cancelAttempt,
    getConnectionForOwner,
    closeConnection,
    closeConnectionsForHostTrust,
    updateCapability,
    getCapabilities,
    ensureSftp,
    listTerminals,
    createTerminal,
    handleTerminalInput,
    handleTerminalResize,
    handleTerminalAck,
    closeTerminal,
    toAttemptDto,
    toConnectionDto,
    toTerminalDto,
    shutdown
  };
}

module.exports = {
  createConnectionManager,
  computeKeyFingerprint,
  buildTargetIdentity
};
