const { nanoid } = require('nanoid');
const { DesktopError } = require('../utils/errors');

const TERMINAL_STATES = new Set([
  'succeeded',
  'sent-to-browser',
  'failed',
  'cancelled',
  'interrupted',
  'unknown'
]);

function createTaskRegistry({ desktopRepo, emitDesktopEvent }) {
  // Active runtime handlers: operationId -> { cancel: async () => ..., onDisconnect: () => ... }
  const runtimeHandlers = new Map();
  // Active bluetooth/system challenges: challengeId -> { challengeId, operationId, ownerUserId, siteSessionId, desktopId, connectionId, kind, deviceId, displayValue, serviceUuid, expiresAt, respond, timer }
  const challenges = new Map();

  function notifyOperationChanged(raw) {
    if (!raw || !raw.dto) return;
    if (typeof emitDesktopEvent === 'function') {
      emitDesktopEvent(raw.desktop_id, 'operation.changed', raw.dto, {
        connectionId: raw.connection_id,
        operationId: raw.id
      });
    }
  }

  function createTask({
    id,
    ownerUserId,
    siteSessionId,
    desktopId,
    connectionId,
    targetIdentity,
    kind,
    state = 'queued',
    cancellable = true,
    progress = null,
    result = null,
    metadata = null
  }) {
    const raw = desktopRepo.createOperation({
      id,
      ownerUserId,
      siteSessionId,
      desktopId,
      connectionId,
      targetIdentity,
      kind,
      state,
      cancellable,
      progress,
      result,
      metadata
    });
    notifyOperationChanged(raw);
    return raw.dto;
  }

  function updateTask(operationId, patch) {
    const isTerminal = patch.state && TERMINAL_STATES.has(patch.state);
    const effectivePatch = {
      ...patch
    };
    if (isTerminal && effectivePatch.cancellable === undefined) {
      effectivePatch.cancellable = false;
    }
    const raw = desktopRepo.updateOperation(operationId, effectivePatch);
    if (!raw) return null;
    if (isTerminal) {
      runtimeHandlers.delete(operationId);
      closeChallengesForOperation(operationId, 'operation-finished');
    }
    notifyOperationChanged(raw);
    return raw.dto;
  }

  function registerRuntimeHandler(operationId, handler) {
    runtimeHandlers.set(operationId, handler);
  }

  function unregisterRuntimeHandler(operationId) {
    runtimeHandlers.delete(operationId);
  }

  function getTaskForOwner(operationId, { userId, siteSessionId, desktopId = null, allowCrossDesktopSameSession = false }) {
    const raw = desktopRepo.getOperationRaw(operationId);
    if (!raw || raw.owner_user_id !== userId) {
      throw new DesktopError(404, 'RESOURCE_NOT_FOUND', '任务不存在');
    }
    if (!allowCrossDesktopSameSession && desktopId && raw.desktop_id !== desktopId) {
      throw new DesktopError(404, 'RESOURCE_NOT_FOUND', '任务不存在于当前桌面');
    }
    if (allowCrossDesktopSameSession && raw.site_session_id !== siteSessionId) {
      throw new DesktopError(404, 'RESOURCE_NOT_FOUND', '任务不属于当前登录会话');
    }
    return raw;
  }

  async function cancelTask(operationId, ownerContext) {
    const raw = getTaskForOwner(operationId, ownerContext);
    if (TERMINAL_STATES.has(raw.state)) {
      throw new DesktopError(409, 'INVALID_STATE', '任务已结束，无法取消', {
        details: { operation: raw.dto }
      });
    }
    if (!raw.cancellable || raw.state === 'committing') {
      throw new DesktopError(409, 'INVALID_STATE', '任务当前处于不可取消阶段', {
        details: { operation: raw.dto }
      });
    }

    const handler = runtimeHandlers.get(operationId);
    if (raw.kind.startsWith('network.') && (!handler || typeof handler.cancel !== 'function')) {
      throw new DesktopError(409, 'CANCEL_UNCONFIRMED', '无法确认网络回滚，请通过同一目标重新核对');
    }
    if (handler && typeof handler.cancel === 'function') {
      await handler.cancel();
    }

    const latest = desktopRepo.getOperationRaw(operationId);
    if (latest && TERMINAL_STATES.has(latest.state)) {
      return latest.dto;
    }

    return updateTask(operationId, {
      state: 'cancelled',
      cancellable: false,
      errorCode: 'CANCELLED',
      errorMessage: '用户已取消该任务'
    });
  }

  function createChallenge({
    challengeId = `chl_${nanoid(12)}`,
    operationId,
    ownerUserId,
    siteSessionId,
    desktopId,
    connectionId,
    kind,
    deviceId,
    displayValue = null,
    serviceUuid = null,
    ttlMs = 60000,
    onRespond,
    onExpire
  }) {
    const expiresAt = Date.now() + ttlMs;
    const dto = {
      challengeId,
      operationId,
      kind,
      deviceId,
      displayValue,
      serviceUuid,
      expiresAt
    };

    const timer = setTimeout(() => {
      const entry = challenges.get(challengeId);
      if (!entry) return;
      challenges.delete(challengeId);
      if (typeof emitDesktopEvent === 'function') {
        emitDesktopEvent(desktopId, 'challenge.closed', {
          challengeId,
          reason: 'expired'
        }, { connectionId, operationId });
      }
      if (typeof onExpire === 'function') {
        try {
          onExpire();
        } catch {
          // ignore
        }
      }
    }, ttlMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }

    challenges.set(challengeId, {
      ...dto,
      ownerUserId,
      siteSessionId,
      desktopId,
      connectionId,
      consumed: false,
      timer,
      onRespond
    });

    if (typeof emitDesktopEvent === 'function') {
      emitDesktopEvent(desktopId, 'challenge.created', dto, {
        connectionId,
        operationId
      });
    }

    return dto;
  }

  async function respondToChallenge({
    operationId,
    challengeId,
    ownerUserId,
    siteSessionId,
    desktopId,
    decision,
    value
  }) {
    const entry = challenges.get(challengeId);
    if (
      !entry ||
      entry.operationId !== operationId ||
      entry.ownerUserId !== ownerUserId ||
      entry.siteSessionId !== siteSessionId ||
      (desktopId && entry.desktopId !== desktopId)
    ) {
      throw new DesktopError(404, 'RESOURCE_NOT_FOUND', '配对挑战不存在或已关闭');
    }
    if (entry.consumed || entry.expiresAt <= Date.now()) {
      throw new DesktopError(410, 'CHALLENGE_EXPIRED', '配对挑战已过期或已被处理');
    }

    if (decision !== 'accept' && decision !== 'reject') {
      throw new DesktopError(400, 'INVALID_INPUT', '无效的配对决定');
    }
    if (decision === 'accept') {
      if (entry.kind === 'request-pin-code' && (typeof value !== 'string' || !/^[\x20-\x7e]{1,16}$/.test(value))) {
        throw new DesktopError(400, 'INVALID_INPUT', 'PIN 必须是 1–16 个可打印字符');
      }
      if (entry.kind === 'request-passkey' && (typeof value !== 'string' || !/^\d{1,6}$/.test(value))) {
        throw new DesktopError(400, 'INVALID_INPUT', '配对码必须是 1–6 位数字');
      }
      if (!['request-pin-code', 'request-passkey', 'confirm-passkey', 'request-authorization', 'authorize-service', 'display-pin-code', 'display-passkey'].includes(entry.kind)) {
        throw new DesktopError(400, 'INVALID_INPUT', '不支持的配对挑战类型');
      }
    }

    entry.consumed = true;
    clearTimeout(entry.timer);
    challenges.delete(challengeId);

    if (typeof emitDesktopEvent === 'function') {
      emitDesktopEvent(
        entry.desktopId,
        'challenge.closed',
        { challengeId, reason: decision === 'accept' ? 'accepted' : 'rejected' },
        { connectionId: entry.connectionId, operationId }
      );
    }

    if (typeof entry.onRespond === 'function') {
      await entry.onRespond({ decision, value });
    }

    const raw = desktopRepo.getOperationRaw(operationId);
    return raw ? raw.dto : null;
  }

  function closeChallengesForOperation(operationId, reason = 'cancelled') {
    for (const [challengeId, entry] of challenges.entries()) {
      if (entry.operationId === operationId) {
        clearTimeout(entry.timer);
        challenges.delete(challengeId);
        if (typeof emitDesktopEvent === 'function') {
          emitDesktopEvent(
            entry.desktopId,
            'challenge.closed',
            { challengeId, reason },
            { connectionId: entry.connectionId, operationId }
          );
        }
      }
    }
  }

  function handleConnectionClosed(connectionId, reason = 'connection-closed') {
    for (const [operationId, handler] of runtimeHandlers.entries()) {
      const raw = desktopRepo.getOperationRaw(operationId);
      if (raw && raw.connection_id === connectionId) {
        runtimeHandlers.delete(operationId);
        if (typeof handler.onDisconnect === 'function') {
          try {
            handler.onDisconnect(reason);
          } catch {
            // ignore
          }
        }
        const latest = desktopRepo.getOperationRaw(operationId);
        if (latest && !TERMINAL_STATES.has(latest.state)) {
          const nextState =
            latest.state === 'committing' ||
            latest.state === 'verifying' ||
            latest.kind === 'network.connect' ||
            latest.kind === 'network.set-enabled' ||
            latest.kind === 'network.disconnect' ||
            latest.kind === 'bluetooth.pair' ||
            latest.kind === 'bluetooth.connect' ||
            latest.kind === 'bluetooth.disconnect' ||
            latest.kind === 'bluetooth.set-enabled' ||
            latest.kind === 'audio.set-volume' ||
            latest.kind === 'audio.set-mute'
              ? 'unknown'
              : 'interrupted';
          updateTask(operationId, {
            state: nextState,
            cancellable: false,
            errorCode: 'CONNECTION_CLOSED',
            errorMessage:
              nextState === 'unknown'
                ? '连接中断，远端操作结果未知，请重连后核对'
                : '连接已断开，操作已中断'
          });
        }
      }
    }
    for (const [challengeId, entry] of challenges.entries()) {
      if (entry.connectionId === connectionId) {
        clearTimeout(entry.timer);
        challenges.delete(challengeId);
        if (typeof emitDesktopEvent === 'function') {
          emitDesktopEvent(
            entry.desktopId,
            'challenge.closed',
            { challengeId, reason },
            { connectionId: entry.connectionId, operationId: entry.operationId }
          );
        }
      }
    }
  }

  function shutdown() {
    for (const [, entry] of challenges.entries()) {
      clearTimeout(entry.timer);
    }
    challenges.clear();
    runtimeHandlers.clear();
  }

  return {
    TERMINAL_STATES,
    createTask,
    updateTask,
    registerRuntimeHandler,
    unregisterRuntimeHandler,
    getTaskForOwner,
    cancelTask,
    createChallenge,
    respondToChallenge,
    closeChallengesForOperation,
    handleConnectionClosed,
    shutdown
  };
}

module.exports = {
  createTaskRegistry,
  TERMINAL_STATES
};
