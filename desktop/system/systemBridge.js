const { nanoid } = require('nanoid');
const { randomUUID } = require('node:crypto');
const { DesktopError } = require('../utils/errors');
const { assertAllowedKeys } = require('../utils/schemas');
const { readNetworkInventory } = require('./networkInventory');

const ALLOWED_SYSTEM_ACTIONS = new Set([
  'network.scan',
  'network.connect',
  'network.set-enabled',
  'network.disconnect',
  'bluetooth.scan-start',
  'bluetooth.scan-stop',
  'bluetooth.set-enabled',
  'bluetooth.pair',
  'bluetooth.connect',
  'bluetooth.disconnect',
  'audio.set-volume',
  'audio.set-mute'
]);

const MAX_HELPER_LINE_BYTES = 262144;

async function prepareProtectedNetworkChange({ helper, taskRegistry, desktopRepo, op, conn, adapterId, networkId, remember, timeoutSeconds }) {
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 15 || timeoutSeconds > 600) {
    throw new DesktopError(503, 'CHECKPOINT_UNAVAILABLE', '网络回滚时限配置无效');
  }
  // Target and server wall clocks need not agree. Start our conservative
  // deadline before the request rather than trusting the remote timestamp.
  const expiresAt = Date.now() + timeoutSeconds * 1000;
  const prepared = await helper.sendRequest('network.prepare', { adapterId, rollbackSeconds: timeoutSeconds }, {
    operationId: op.operationId
  });
  const path = prepared?.checkpointPath;
  if (typeof path !== 'string' || !/^\/org\/freedesktop\/NetworkManager\/Checkpoint\/[0-9]+$/.test(path) ||
      expiresAt <= Date.now()) {
    throw new DesktopError(502, 'CHECKPOINT_UNAVAILABLE', '目标未返回有效的网络回滚检查点');
  }
  const metadata = { action: op.kind, adapterId, networkId: networkId || null, remember: Boolean(remember), profileUuid: randomUUID(), checkpointPath: path, checkpointExpiresAt: expiresAt,
    checkpointOwner: typeof prepared.checkpointOwner === 'string' ? prepared.checkpointOwner : null,
    checkpointBootId: prepared.checkpointBootId, checkpointCreated: prepared.checkpointCreated,
    targetIdentity: conn.targetIdentity };
  if (!metadata.checkpointOwner || !/^:[0-9]+\.[0-9]+$/.test(metadata.checkpointOwner) ||
      typeof metadata.checkpointBootId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(metadata.checkpointBootId) ||
      !Number.isSafeInteger(metadata.checkpointCreated) || metadata.checkpointCreated < 0) {
    throw new DesktopError(502, 'CHECKPOINT_UNAVAILABLE', '无法验证网络服务身份');
  }
  const updated = taskRegistry.updateTask(op.operationId, { metadata });
  const persisted = desktopRepo.getOperationRaw(op.operationId);
  if (!updated || !persisted || persisted.state !== 'running' || !['connected', 'degraded'].includes(conn.state) ||
      persisted.target_identity !== conn.targetIdentity ||
      persisted.metadata?.checkpointPath !== path || persisted.metadata?.checkpointOwner !== metadata.checkpointOwner ||
      persisted.metadata?.checkpointBootId !== metadata.checkpointBootId || persisted.metadata?.checkpointCreated !== metadata.checkpointCreated ||
      persisted.metadata?.checkpointExpiresAt !== expiresAt || persisted.metadata?.adapterId !== adapterId ||
      persisted.metadata?.profileUuid !== metadata.profileUuid || persisted.metadata?.remember !== metadata.remember) {
    throw new DesktopError(503, 'CHECKPOINT_PERSIST_FAILED', '无法持久保存回滚检查点；未执行网络变更');
  }
  return metadata;
}

function validateActionParams(action, rawParams) {
  const params = rawParams && typeof rawParams === 'object' ? rawParams : {};
  switch (action) {
    case 'network.scan':
    case 'network.disconnect':
    case 'bluetooth.scan-start':
    case 'bluetooth.scan-stop': {
      const p = assertAllowedKeys(params, ['adapterId'], action);
      if (typeof p.adapterId !== 'string' || !p.adapterId.trim()) {
        throw new DesktopError(400, 'INVALID_INPUT', 'adapterId 不能为空');
      }
      return { adapterId: p.adapterId.trim() };
    }
    case 'network.set-enabled':
    case 'bluetooth.set-enabled': {
      const p = assertAllowedKeys(params, ['adapterId', 'enabled'], action);
      if (typeof p.adapterId !== 'string' || !p.adapterId.trim()) {
        throw new DesktopError(400, 'INVALID_INPUT', 'adapterId 不能为空');
      }
      if (typeof p.enabled !== 'boolean') {
        throw new DesktopError(400, 'INVALID_INPUT', 'enabled 必须是布尔值');
      }
      return { adapterId: p.adapterId.trim(), enabled: p.enabled };
    }
    case 'network.connect': {
      const p = assertAllowedKeys(
        params,
        ['adapterId', 'networkId', 'password', 'remember'],
        action
      );
      if (typeof p.adapterId !== 'string' || !p.adapterId.trim()) {
        throw new DesktopError(400, 'INVALID_INPUT', 'adapterId 不能为空');
      }
      if (typeof p.networkId !== 'string' || !p.networkId.trim()) {
        throw new DesktopError(400, 'INVALID_INPUT', 'networkId 不能为空');
      }
      if (p.password !== undefined && typeof p.password !== 'string') {
        throw new DesktopError(400, 'INVALID_INPUT', 'password 必须是字符串');
      }
      return {
        adapterId: p.adapterId.trim(),
        networkId: p.networkId.trim(),
        password: p.password,
        remember: Boolean(p.remember)
      };
    }
    case 'bluetooth.pair':
    case 'bluetooth.connect':
    case 'bluetooth.disconnect': {
      const p = assertAllowedKeys(params, ['adapterId', 'deviceId'], action);
      if (typeof p.adapterId !== 'string' || !p.adapterId.trim()) {
        throw new DesktopError(400, 'INVALID_INPUT', 'adapterId 不能为空');
      }
      if (typeof p.deviceId !== 'string' || !p.deviceId.trim()) {
        throw new DesktopError(400, 'INVALID_INPUT', 'deviceId 不能为空');
      }
      return {
        adapterId: p.adapterId.trim(),
        deviceId: p.deviceId.trim()
      };
    }
    case 'audio.set-volume': {
      const p = assertAllowedKeys(params, ['sinkId', 'sinkSerial', 'volumePercent'], action);
      if (typeof p.sinkId !== 'string' || !p.sinkId.trim()) {
        throw new DesktopError(400, 'INVALID_INPUT', 'sinkId 不能为空');
      }
      if (typeof p.sinkSerial !== 'string' || !p.sinkSerial.trim()) {
        throw new DesktopError(400, 'INVALID_INPUT', 'sinkSerial 不能为空');
      }
      const vol = Number(p.volumePercent);
      if (!Number.isInteger(vol) || vol < 0 || vol > 100) {
        throw new DesktopError(422, 'INVALID_INPUT', 'volumePercent 必须是 0-100 的整数');
      }
      return {
        sinkId: p.sinkId.trim(),
        sinkSerial: p.sinkSerial.trim(),
        volumePercent: vol
      };
    }
    case 'audio.set-mute': {
      const p = assertAllowedKeys(params, ['sinkId', 'sinkSerial', 'muted'], action);
      if (typeof p.sinkId !== 'string' || !p.sinkId.trim()) {
        throw new DesktopError(400, 'INVALID_INPUT', 'sinkId 不能为空');
      }
      if (typeof p.sinkSerial !== 'string' || !p.sinkSerial.trim()) {
        throw new DesktopError(400, 'INVALID_INPUT', 'sinkSerial 不能为空');
      }
      if (typeof p.muted !== 'boolean') {
        throw new DesktopError(400, 'INVALID_INPUT', 'muted 必须是布尔值');
      }
      return {
        sinkId: p.sinkId.trim(),
        sinkSerial: p.sinkSerial.trim(),
        muted: p.muted
      };
    }
    default:
      throw new DesktopError(400, 'INVALID_INPUT', `不支持的系统动作: ${action}`);
  }
}

function createHelperInstance({ conn, config, connectionManager, taskRegistry, emitDesktopEvent, onPairFinished, getPairTask }) {
  const pendingRequests = new Map();
  let stream = null;
  let closed = false;
  let stdoutBuffer = Buffer.alloc(0);
  let handshakePromise = null;
  let startGeneration = 0;
  let cancelStartup = null;

  function failAllPending(code, message) {
    for (const [, entry] of pendingRequests.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new DesktopError(502, code, message));
    }
    pendingRequests.clear();
  }

  function markSystemCapabilitiesUnavailable(reasonCode, message) {
    for (const capId of ['system.helper', 'network', 'bluetooth', 'audio']) {
      connectionManager.updateCapability(conn, capId, {
        state: reasonCode === 'HELPER_NOT_INSTALLED' ? 'missing-dependency' : 'service-unavailable',
        readable: false,
        writable: false,
        reasonCode,
        details: { message }
      });
    }
  }

  function handleHelperEvent(msg) {
    if (msg.event === 'challenge' && msg.operationId && msg.payload) {
      const payload = msg.payload;
      const task = getPairTask?.(msg.operationId);
      if (!task || task.connection_id !== conn.connectionId || task.kind !== 'bluetooth.pair' || !['running', 'awaiting-user'].includes(task.state)) return;
      taskRegistry.updateTask(msg.operationId, {
        state: 'awaiting-user',
        cancellable: true
      });
      taskRegistry.createChallenge({
        challengeId: payload.challengeId,
        operationId: msg.operationId,
        ownerUserId: conn.userId,
        siteSessionId: conn.siteSessionId,
        desktopId: conn.desktopId,
        connectionId: conn.connectionId,
        kind: payload.kind || 'confirm-passkey',
        deviceId: payload.deviceId,
        displayValue: payload.displayValue || null,
        serviceUuid: payload.serviceUuid || null,
        ttlMs: Math.min(config.pairTimeoutMs || 60000, 60000),
        onRespond: async ({ decision, value }) => {
          try {
            const res = await sendRequest(
              'challenge.respond',
              {
                challengeId: payload.challengeId,
                decision,
                value
              },
              { operationId: msg.operationId, timeoutMs: config.readTimeoutMs }
            );
            const latest = getPairTask?.(msg.operationId);
            if (!latest || !['running', 'awaiting-user'].includes(latest.state)) return;
            if (res?.paired === true) {
              onPairFinished?.(conn, msg.operationId, { paired: true, deviceId: payload.deviceId });
              return;
            }
            taskRegistry.updateTask(msg.operationId, {
              state: 'running',
              cancellable: true,
              result: res
            });
          } catch (err) {
            const latest = getPairTask?.(msg.operationId);
            if (!latest || !['running', 'awaiting-user'].includes(latest.state)) return;
            onPairFinished?.(conn, msg.operationId, { paired: false, errorCode: 'PAIR_RESULT_UNKNOWN' });
          }
        },
        onExpire: () => {
          sendRequest(
            'challenge.respond',
            {
              challengeId: payload.challengeId,
              decision: 'reject'
            },
            { operationId: msg.operationId, timeoutMs: 3000 }
          ).catch(() => {});
          const latest = getPairTask?.(msg.operationId);
          if (latest && ['running', 'awaiting-user'].includes(latest.state)) taskRegistry.updateTask(msg.operationId, {
            state: 'running', cancellable: true,
            errorCode: 'CHALLENGE_EXPIRED', errorMessage: '配对确认超时，正在等待目标结束配对。'
          });
        }
      });
      return;
    }

    if (msg.event === 'pairing.finished' && msg.operationId && msg.payload) {
      onPairFinished?.(conn, msg.operationId, msg.payload);
      return;
    }

    if (msg.event === 'pairing.display' && msg.operationId && msg.payload && typeof emitDesktopEvent === 'function') {
      const task = getPairTask?.(msg.operationId);
      if (task && task.connection_id === conn.connectionId && task.kind === 'bluetooth.pair' && ['running', 'awaiting-user'].includes(task.state)) {
        emitDesktopEvent(conn.desktopId, 'pairing.display', { ...msg.payload, operationId: msg.operationId }, { connectionId: conn.connectionId, operationId: msg.operationId });
      }
      return;
    }

    if (msg.event === 'system.changed' && msg.payload) {
      if (typeof emitDesktopEvent === 'function') {
        emitDesktopEvent(conn.desktopId, 'system.changed', msg.payload, {
          connectionId: conn.connectionId
        });
      }
    }
  }

  function handleStdoutLine(line) {
    if (!line.trim()) return;
    if (Buffer.byteLength(line, 'utf8') > MAX_HELPER_LINE_BYTES) {
      close('protocol-line-too-large');
      markSystemCapabilitiesUnavailable('HELPER_PROTOCOL_ERROR', 'helper 输出单行超过 256KiB 上限');
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      close('protocol-invalid-json');
      markSystemCapabilitiesUnavailable(
        'HELPER_PROTOCOL_ERROR',
        'helper stdout 包含非 JSON 内容，已降级系统能力'
      );
      return;
    }

    if (!parsed || typeof parsed !== 'object' || parsed.v !== 1) {
      close('protocol-version-mismatch');
      markSystemCapabilitiesUnavailable('UNSUPPORTED_PROTOCOL_VERSION', 'helper 协议版本不兼容');
      return;
    }

    if (parsed.event) {
      handleHelperEvent(parsed);
      return;
    }

    if (parsed.id && pendingRequests.has(parsed.id)) {
      const entry = pendingRequests.get(parsed.id);
      pendingRequests.delete(parsed.id);
      clearTimeout(entry.timer);
      if (parsed.ok) {
        entry.resolve(parsed.result);
      } else {
        const errInfo = parsed.error || {};
        const code = errInfo.code || 'HELPER_ERROR';
        const status =
          code === 'DEVICE_CHANGED'
            ? 409
            : code === 'PERMISSION_DENIED'
              ? 403
              : code === 'INVALID_INPUT'
                ? 422
                : 502;
        entry.reject(
          new DesktopError(status, code, errInfo.message || '目标系统操作失败', {
            retryable: Boolean(errInfo.retryable)
          })
        );
      }
    }
  }

  function sendRequest(action, params = {}, { operationId = undefined, timeoutMs = config.readTimeoutMs } = {}) {
    if (closed || !stream) {
      return Promise.reject(
        new DesktopError(503, 'HELPER_UNAVAILABLE', '目标系统 helper 未就绪')
      );
    }
    const id = `hlp_${nanoid(12)}`;
    const payload = {
      v: 1,
      id,
      action,
      params
    };
    if (operationId) {
      payload.operationId = operationId;
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRequests.delete(id);
        reject(new DesktopError(504, 'TIMEOUT', `helper 操作 (${action}) 超时`, { retryable: true }));
      }, timeoutMs);
      if (typeof timer.unref === 'function') {
        timer.unref();
      }
      pendingRequests.set(id, { resolve, reject, timer });

      try {
        stream.write(`${JSON.stringify(payload)}\n`, 'utf8');
      } catch (err) {
        pendingRequests.delete(id);
        clearTimeout(timer);
        reject(new DesktopError(502, 'TARGET_IO_ERROR', err?.message || '向 helper 发送请求失败'));
      }
    });
  }

  function ensureStarted() {
    if (handshakePromise) {
      return handshakePromise;
    }
    // A previous helper process may have exited before installation or after a
    // restart. A live SSH connection can retry the fixed helper entry point.
    if (!['connected', 'degraded'].includes(conn.state)) return Promise.reject(new DesktopError(409, 'CONNECTION_CLOSED', 'SSH 连接已断开'));
    closed = false;
    const generation = ++startGeneration;
    const starting = Promise.resolve().then(() => new Promise((resolve, reject) => {
      if (closed || generation !== startGeneration) return reject(new DesktopError(409, 'CONNECTION_CLOSED', 'helper 启动已取消'));
      const startupTimer = setTimeout(() => {
        close('exec-timeout');
      }, config.readTimeoutMs);
      startupTimer.unref?.();
      cancelStartup = (reason) => {
        clearTimeout(startupTimer);
        reject(new DesktopError(reason === 'exec-timeout' ? 504 : 409,
          reason === 'exec-timeout' ? 'TIMEOUT' : 'CONNECTION_CLOSED', 'helper 启动超时或已取消，请重新检测'));
      };
      try {
      conn.client.exec(config.helperExecCommand, { pty: false }, (err, execStream) => {
        clearTimeout(startupTimer);
        if (closed || generation !== startGeneration || !['connected', 'degraded'].includes(conn.state)) {
          if (execStream) {
            execStream.on('error', () => {});
            execStream.stderr?.on('error', () => {});
            try {
              execStream.end?.();
              execStream.close?.();
            } catch {
              // ignore
            }
          }
          return reject(
            new DesktopError(409, 'CONNECTION_CLOSED', 'SSH 连接已关闭，终止启动系统 helper')
          );
        }
        cancelStartup = null;
        if (err || !execStream) {
          markSystemCapabilitiesUnavailable(
            'HELPER_EXEC_FAILED',
            err?.message || '无法启动远端系统 helper'
          );
          return reject(
            new DesktopError(503, 'HELPER_UNAVAILABLE', '无法在目标主机启动系统 helper')
          );
        }

        stream = execStream;
        closed = false;
        stdoutBuffer = Buffer.alloc(0);

        execStream.on('data', (chunk) => {
          if (stream !== execStream) return;
          const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          let start = 0;
          while (start < bytes.length && stream === execStream && !closed) {
            const end = bytes.indexOf(10, start);
            const part = bytes.subarray(start, end < 0 ? bytes.length : end);
            if (stdoutBuffer.length + part.length > MAX_HELPER_LINE_BYTES) {
              close('protocol-buffer-overflow');
              markSystemCapabilitiesUnavailable('HELPER_PROTOCOL_ERROR', 'helper 输出行超过 256KiB 上限');
              return;
            }
            stdoutBuffer = Buffer.concat([stdoutBuffer, part]);
            if (end < 0) break;
            let line;
            try { line = new TextDecoder('utf-8', { fatal: true }).decode(stdoutBuffer); }
            catch {
              close('protocol-invalid-utf8');
              markSystemCapabilitiesUnavailable('HELPER_PROTOCOL_ERROR', 'helper 输出不是合法 UTF-8');
              return;
            }
            stdoutBuffer = Buffer.alloc(0);
            handleStdoutLine(line);
            start = end + 1;
          }
        });

        const onStreamError = () => {
          if (stream !== execStream) return;
          close('stream-error');
          markSystemCapabilitiesUnavailable('HELPER_IO_ERROR', '系统 helper 通道发生错误，请重新检测');
        };
        execStream.on('error', onStreamError);

        if (execStream.stderr) {
          execStream.stderr.on('data', () => {
            // Diagnostics on stderr do not enter protocol parser
          });
          execStream.stderr.on('error', onStreamError);
        }

        execStream.on('close', (code) => {
          if (stream !== execStream) return;
          closed = true;
          stream = null;
          handshakePromise = null;
          failAllPending(
            'HELPER_CLOSED',
            code === 127 ? '目标主机尚未安装系统 helper' : '系统 helper 进程已退出'
          );
          if (conn.state === 'connected' || conn.state === 'degraded') {
            markSystemCapabilitiesUnavailable(
              code === 127 ? 'HELPER_NOT_INSTALLED' : 'HELPER_EXITED',
              code === 127
                ? '目标主机未安装 /usr/lib/chery-desktop/helper/desktop-helper'
                : '系统 helper 已退出'
            );
          }
        });

        sendRequest('hello', { protocolVersion: 1 }, { timeoutMs: config.readTimeoutMs })
          .then((helloRes) => {
            if (stream !== execStream || closed || generation !== startGeneration) throw new DesktopError(409, 'CONNECTION_CLOSED', 'helper 握手已过期');
            if (!helloRes || helloRes.protocolVersion !== 1) {
              close('incompatible-version');
              markSystemCapabilitiesUnavailable(
                'UNSUPPORTED_PROTOCOL_VERSION',
                'helper 协议版本不兼容'
              );
              return reject(
                new DesktopError(502, 'UNSUPPORTED_PROTOCOL_VERSION', 'helper 协议版本不兼容')
              );
            }
            if (Array.isArray(helloRes.capabilities)) {
              for (const cap of helloRes.capabilities) {
                if (cap && cap.id) {
                  connectionManager.updateCapability(conn, cap.id, cap);
                }
              }
            }
            resolve(helloRes);
          })
          .catch((helloErr) => {
            if (stream === execStream) close('handshake-failed');
            reject(helloErr);
          });
      });
      } catch (err) {
        clearTimeout(startupTimer);
        cancelStartup = null;
        reject(new DesktopError(503, 'HELPER_UNAVAILABLE', err?.message || '无法启动 helper'));
      }
    }));
    handshakePromise = starting;
    starting.catch(() => { if (handshakePromise === starting) handshakePromise = null; });

    return handshakePromise;
  }

  function close(reason = 'closed') {
    startGeneration += 1;
    cancelStartup?.(reason);
    cancelStartup = null;
    closed = true;
    failAllPending('HELPER_CLOSED', `helper 已关闭 (${reason})`);
    const previousStream = stream;
    stream = null;
    if (previousStream) {
      try {
        previousStream.end?.();
        previousStream.close?.();
      } catch {
        // ignore
      }
    }
    handshakePromise = null;
  }

  return {
    ensureStarted,
    sendRequest,
    close,
    markSystemCapabilitiesUnavailable
  };
}

function readHostStateViaSshExec(conn, timeoutMs = 4000) {
  if (!conn?.client || typeof conn.client.exec !== 'function' || !['connected', 'degraded'].includes(conn.state)) {
    return Promise.resolve(null);
  }
  const script = [
    'printf "===HOST===\\n"; uname -n 2>/dev/null; printf "===KERNEL===\\n"; uname -r 2>/dev/null; printf "===ARCH===\\n"; uname -m 2>/dev/null; printf "===UID===\\n"; id -u 2>/dev/null;',
    'printf "===UPTIME===\\n"; cat /proc/uptime 2>/dev/null; printf "===LOADAVG===\\n"; cat /proc/loadavg 2>/dev/null; printf "===STAT1===\\n"; head -n 1 /proc/stat 2>/dev/null;',
    'sleep 0.1 2>/dev/null || sleep 1 2>/dev/null; printf "===STAT2===\\n"; head -n 1 /proc/stat 2>/dev/null;',
    'printf "===MEMINFO===\\n"; grep -E "^(MemTotal|MemAvailable):" /proc/meminfo 2>/dev/null; printf "===OSRELEASE===\\n"; cat /etc/os-release 2>/dev/null; printf "===END===\\n"'
  ].join(' ');
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => { if (!settled) { settled = true; clearTimeout(timer); resolve(val); } };
    const timer = setTimeout(() => finish(null), timeoutMs);
    timer.unref?.();
    try {
      conn.client.exec(script, { pty: false }, (err, execStream) => {
        if (err || !execStream || settled) return finish(null);
        let out = '';
        execStream.on('data', (chunk) => { if (out.length < 32768) out += chunk.toString('utf8'); });
        execStream.stderr?.on('data', () => {});
        execStream.on('error', () => finish(null));
        execStream.on('close', () => {
          if (!out.includes('===HOST===')) return finish(null);
          const pick = (tag, nextTag) => {
            const i = out.indexOf(`===${tag}===\n`);
            if (i < 0) return '';
            const start = i + tag.length + 7;
            const end = out.indexOf(`===${nextTag}===`, start);
            return (end < 0 ? out.slice(start) : out.slice(start, end)).trim();
          };
          const parseCpu = (line) => {
            const f = line.split(/\s+/);
            if (f[0] !== 'cpu' || f.length < 5) return null;
            const nums = f.slice(1, 9).map(Number);
            if (nums.some((n) => !Number.isFinite(n))) return null;
            return { total: nums.reduce((a, b) => a + b, 0), idle: nums[3] + (nums[4] || 0) };
          };
          const s1 = parseCpu(pick('STAT1', 'STAT2'));
          const s2 = parseCpu(pick('STAT2', 'MEMINFO')) || s1;
          const prev = conn.previousCpuSample || s1;
          if (s2) conn.previousCpuSample = s2;
          let cpuPercent = null;
          if (prev && s2 && s2.total > prev.total && s2.idle >= prev.idle && (s2.idle - prev.idle) <= (s2.total - prev.total)) {
            cpuPercent = Math.round((100 * ((s2.total - prev.total) - (s2.idle - prev.idle))) / (s2.total - prev.total));
          }
          let totalBytes = null, availBytes = null;
          for (const line of pick('MEMINFO', 'OSRELEASE').split('\n')) {
            if (line.startsWith('MemTotal:')) totalBytes = Number(line.split(/\s+/)[1]) * 1024;
            else if (line.startsWith('MemAvailable:')) availBytes = Number(line.split(/\s+/)[1]) * 1024;
          }
          const memory = Number.isFinite(totalBytes) && Number.isFinite(availBytes) && totalBytes > 0 ? {
            totalBytes: String(totalBytes), availableBytes: String(availBytes),
            usedBytes: String(Math.max(0, totalBytes - availBytes)), usedPercent: Math.round((Math.max(0, totalBytes - availBytes) / totalBytes) * 100)
          } : null;
          const osInfo = { id: null, versionId: null, prettyName: null };
          for (const line of pick('OSRELEASE', 'END').split('\n')) {
            const eq = line.indexOf('=');
            if (eq > 0) {
              const k = line.slice(0, eq).trim(), v = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
              if (k === 'ID') osInfo.id = v;
              else if (k === 'VERSION_ID') osInfo.versionId = v;
              else if (k === 'PRETTY_NAME') osInfo.prettyName = v;
            }
          }
          const upRaw = parseFloat(pick('UPTIME', 'LOADAVG').split(/\s+/)[0]);
          const laParts = pick('LOADAVG', 'STAT1').split(/\s+/).slice(0, 3).map((v) => Math.round(parseFloat(v) * 100) / 100);
          const uidVal = parseInt(pick('UID', 'UPTIME'), 10);
          finish({
            os: osInfo.id, versionId: osInfo.versionId, prettyName: osInfo.prettyName,
            arch: pick('ARCH', 'UID') || null, uid: Number.isFinite(uidVal) ? uidVal : null,
            hostname: pick('HOST', 'KERNEL') || conn.host || null, kernel: pick('KERNEL', 'ARCH') || null,
            uptimeSeconds: Number.isFinite(upRaw) ? Math.floor(upRaw) : null,
            loadAvg: laParts.length === 3 && laParts.every(Number.isFinite) ? laParts : null,
            cpuPercent, memory
          });
        });
      });
    } catch { finish(null); }
  });
}

function createSystemBridge({
  config,
  desktopRepo,
  taskRegistry,
  connectionManager,
  fileService,
  emitDesktopEvent
}) {
  // Active device locks per targetIdentity + section
  const deviceActionLocks = new Map();
  const networkControlLocks = new Set();
  async function withNetworkControlLock(operationId, action) {
    if (networkControlLocks.has(operationId)) throw new DesktopError(409, 'RESOURCE_BUSY', '网络事务正在处理，请稍后重试');
    networkControlLocks.add(operationId);
    try { return await action(); } finally { networkControlLocks.delete(operationId); }
  }

  function getOrCreateHelper(conn) {
    if (!conn.helperBridge) {
      conn.helperBridge = createHelperInstance({
        conn,
        config,
        connectionManager,
        taskRegistry,
        emitDesktopEvent,
        getPairTask: (id) => desktopRepo?.getOperationRaw(id),
        onPairFinished: (connection, id, payload) => {
          const raw = desktopRepo?.getOperationRaw(id);
          if (!raw || raw.connection_id !== connection.connectionId || raw.kind !== 'bluetooth.pair' || !['running', 'awaiting-user'].includes(raw.state)) return;
          const key = `${connection.targetIdentity}:bluetooth`;
          if (deviceActionLocks.get(key)?.operationId === id) deviceActionLocks.delete(key);
          const state = payload.paired === true ? 'succeeded' : payload.errorCode === 'PAIR_CANCELLED' ? 'cancelled' : payload.errorCode === 'PAIR_RESULT_UNKNOWN' ? 'unknown' : 'failed';
          taskRegistry.updateTask(id, { state, cancellable: false,
            result: payload.paired === true ? { paired: true, deviceId: payload.deviceId } : null,
            errorCode: state === 'succeeded' ? null : payload.errorCode || 'PAIRING_FAILED',
            errorMessage: state === 'succeeded' ? null : '蓝牙配对未完成，请重新检测设备状态。' });
          if (typeof emitDesktopEvent === 'function') emitDesktopEvent(connection.desktopId, 'pairing.display', { operationId: id, closed: true }, { connectionId: connection.connectionId, operationId: id });
        }
      });
    }
    return conn.helperBridge;
  }

  async function probeConnectionCapabilities(conn) {
    // 1. SFTP probe (read-only realpath('.'))
    try {
      await connectionManager.ensureSftp(conn);
      await fileService.reconcilePendingTemporaryFiles(conn);
    } catch {
      // ensureSftp updates capability state on failure
    }

    // 2. Helper probe (read-only hello)
    const helper = getOrCreateHelper(conn);
    try {
      await helper.ensureStarted();
      const current = await helper.sendRequest('capabilities.read', {}, { timeoutMs: config.readTimeoutMs });
      if (!current || !Array.isArray(current.capabilities)) {
        throw new DesktopError(502, 'HELPER_PROTOCOL_ERROR', 'helper 能力检测结果无效');
      }
      if (!['system.helper', 'network', 'bluetooth', 'audio'].every((id) => current.capabilities.some((cap) => cap && cap.id === id))) {
        throw new DesktopError(502, 'HELPER_PROTOCOL_ERROR', 'helper 能力检测结果不完整');
      }
      for (const cap of current.capabilities) {
        if (cap && cap.id) connectionManager.updateCapability(conn, cap.id, cap);
      }
    } catch (err) {
      const existing = conn.capabilities.get('system.helper');
      const reason = existing && !existing.readable ? existing.reasonCode : err.code;
      helper.markSystemCapabilitiesUnavailable(reason || 'HELPER_UNAVAILABLE', err.message || '系统能力检测失败');
      throw err;
    }
  }

  async function triggerProbeOperation(connectionId, owner) {
    const conn = connectionManager.getConnectionForOwner(connectionId, {
      ...owner,
      requireConnected: true
    });

    const op = taskRegistry.createTask({
      ownerUserId: owner.userId,
      siteSessionId: owner.siteSessionId,
      desktopId: conn.desktopId,
      connectionId: conn.connectionId,
      targetIdentity: conn.targetIdentity,
      kind: 'system.probe',
      state: 'running',
      cancellable: false
    });

    try {
      await probeConnectionCapabilities(conn);
      return taskRegistry.updateTask(op.operationId, {
        state: 'succeeded',
        cancellable: false,
        result: {
          capabilities: Array.from(conn.capabilities.values())
        }
      });
    } catch (err) {
      return taskRegistry.updateTask(op.operationId, {
        state: 'failed',
        cancellable: false,
        errorCode: err.code || 'PROBE_FAILED',
        errorMessage: err.message || '环境能力探测失败'
      });
    }
  }

  async function getSystemState(connectionId, owner, section = 'environment') {
    const normalizedSection = section === 'overview' ? 'environment' : section;
    if (!['network', 'network-details', 'bluetooth', 'audio', 'environment'].includes(normalizedSection)) {
      throw new DesktopError(400, 'INVALID_INPUT', `不支持的系统状态分组: ${section}`);
    }
    const conn = connectionManager.getConnectionForOwner(connectionId, {
      ...owner,
      requireConnected: true
    });

    if (normalizedSection === 'network' || normalizedSection === 'network-details') {
      // Start the baseline read independently of the optional device provider.
      // The original `network` capability remains Wi-Fi-only.
      const inventoryPromise = readNetworkInventory(conn, config.readTimeoutMs || 4000, normalizedSection === 'network-details');
      let wifi = { adapters: [], networks: [], capability: conn.capabilities.get('network') || {
        id: 'network', provider: 'NetworkManager', state: 'service-unavailable', readable: false, writable: false,
        reasonCode: 'HELPER_UNAVAILABLE', providerVersion: null, details: null, observedAt: Date.now()
      } };
      let wifiCapabilityAtRead = conn.capabilities.get('network');
      if (normalizedSection === 'network' && wifi.capability.readable) {
        try {
          const helper = getOrCreateHelper(conn);
          await helper.ensureStarted();
          wifiCapabilityAtRead = conn.capabilities.get('network');
          const state = await helper.sendRequest('state.read', { section: 'network' });
          if (state?.capability?.id !== 'network' || typeof state.capability.readable !== 'boolean' ||
              typeof state.capability.writable !== 'boolean' || !Array.isArray(state.adapters) || !Array.isArray(state.networks)) {
            throw new DesktopError(502, 'HELPER_PROTOCOL_ERROR', 'Wi-Fi状态输出无效');
          }
          wifi = state;
        } catch (err) {
          wifi.capability = { ...wifi.capability, readable: false, writable: false, state: 'service-unavailable', reasonCode: err.code || 'HELPER_UNAVAILABLE' };
        }
      }
      const inventory = await inventoryPromise;
      if (!['connected', 'degraded'].includes(conn.state)) throw new DesktopError(409, 'INVALID_STATE', 'SSH连接已变化，请重新读取网络信息');
      for (const cap of inventory.capabilities) {
        if ((conn.capabilities.get(cap.id)?.observedAt || 0) <= cap.observedAt) connectionManager.updateCapability(conn, cap.id, cap);
      }
      // A concurrent helper probe can replace the capability while this read
      // waits. Neither its old success nor its old failure may undo that probe.
      if (normalizedSection === 'network' && conn.capabilities.get('network') === wifiCapabilityAtRead && wifi.capability !== wifiCapabilityAtRead) {
        connectionManager.updateCapability(conn, 'network', wifi.capability);
      }
      return { section: normalizedSection, observedAt: inventory.observedAt, ...wifi, inventory };
    }

    try {
      const helper = getOrCreateHelper(conn);
      await helper.ensureStarted();
      const state = await helper.sendRequest('state.read', { section: normalizedSection });
      return state;
    } catch (err) {
      // Graceful degraded snapshot when helper is unavailable
      const now = Date.now();
      const currentId = normalizedSection === 'environment' ? 'system.helper' : normalizedSection;
      const previous = conn.capabilities.get(currentId);
      if (previous?.readable) {
        connectionManager.updateCapability(conn, currentId, {
          state: 'service-unavailable', readable: false, writable: false,
          reasonCode: err.code || 'HELPER_UNAVAILABLE', details: { message: err.message }
        });
      }
      const cap = conn.capabilities.get(normalizedSection === 'environment' ? 'system.helper' : normalizedSection) || {
        id: normalizedSection,
        provider: normalizedSection,
        state: 'service-unavailable',
        readable: false,
        writable: false,
        reasonCode: err.code || 'HELPER_UNAVAILABLE',
        providerVersion: null,
        details: { message: err.message },
        observedAt: now
      };
      if (normalizedSection === 'environment') {
        const fallback = await readHostStateViaSshExec(conn, config.readTimeoutMs);
        return {
          section: 'environment',
          observedAt: now,
          os: fallback?.os ?? null,
          versionId: fallback?.versionId ?? null,
          prettyName: fallback?.prettyName ?? null,
          arch: fallback?.arch ?? null,
          uid: fallback?.uid ?? null,
          helperVersion: null,
          hostname: fallback?.hostname || conn.host || null,
          kernel: fallback?.kernel ?? null,
          uptimeSeconds: fallback?.uptimeSeconds ?? null,
          loadAvg: fallback?.loadAvg ?? null,
          cpuPercent: fallback?.cpuPercent ?? null,
          memory: fallback?.memory ?? null,
          capabilities: Array.from(conn.capabilities.values())
        };
      }
      if (section === 'network') {
        return {
          section: 'network',
          observedAt: now,
          capability: cap,
          adapters: [],
          networks: []
        };
      }
      if (section === 'bluetooth') {
        return {
          section: 'bluetooth',
          observedAt: now,
          capability: cap,
          adapters: [],
          devices: []
        };
      }
      return {
        section: 'audio',
        observedAt: now,
        capability: cap,
        defaultSink: null
      };
    }
  }

  async function executeSystemAction(connectionId, owner, { action, params }) {
    if (!ALLOWED_SYSTEM_ACTIONS.has(action)) {
      throw new DesktopError(400, 'INVALID_INPUT', `不支持的系统动作: ${action}`);
    }
    const validatedParams = validateActionParams(action, params);
    const conn = connectionManager.getConnectionForOwner(connectionId, {
      ...owner,
      requireConnected: true
    });

    const section = action.split('.')[0];
    const lockKey = `${conn.targetIdentity}:${section}`;
    const isMutatingNetworkOrPair =
      action === 'network.connect' ||
      action === 'network.set-enabled' ||
      action === 'network.disconnect' ||
      action === 'bluetooth.pair';
    const lockToken = { operationId: null };
    const releaseLock = () => {
      if (deviceActionLocks.get(lockKey) === lockToken) deviceActionLocks.delete(lockKey);
    };

    const persistedNetworkLock = action.startsWith('network.') && isMutatingNetworkOrPair
      ? desktopRepo?.findUnresolvedNetworkOperation?.(conn.targetIdentity)
      : null;
    if (isMutatingNetworkOrPair && (deviceActionLocks.has(lockKey) || persistedNetworkLock)) {
      throw new DesktopError(
        409,
        'RESOURCE_BUSY',
        '同一目标设备已有正在执行的变更事务，请先完成或取消当前操作'
      );
    }

    // Reserve before any await: concurrent requests must not both enter while
    // the helper handshake is still pending.
    if (isMutatingNetworkOrPair) deviceActionLocks.set(lockKey, lockToken);
    let helper;
    let hello;
    try {
      helper = getOrCreateHelper(conn);
      hello = await helper.ensureStarted();
      // A successful explicit probe supersedes the initial hello snapshot.
      if (conn.capabilities?.size) hello = { ...hello, capabilities: Array.from(conn.capabilities.values()) };
      if (action.startsWith('network.') && isMutatingNetworkOrPair &&
          !hello?.capabilities?.some((cap) => cap.id === 'network' && cap.details?.checkpointTransactionVersion === 1)) {
        throw new DesktopError(503, 'CHECKPOINT_UNAVAILABLE', '目标不支持受保护的网络变更；请准备独立救援通道并检查 NetworkManager 能力');
      }
      if (action === 'network.set-enabled' &&
          !hello?.capabilities?.some((cap) => cap.id === 'network' && cap.details?.networkSwitchTransactionVersion === 1)) {
        throw new DesktopError(503, 'CHECKPOINT_UNAVAILABLE', '目标尚不支持可回滚的无线开关，不能修改全局无线状态');
      }
    } catch (err) {
      releaseLock();
      throw err;
    }

    let op;
    try {
      op = taskRegistry.createTask({
      ownerUserId: owner.userId,
      siteSessionId: owner.siteSessionId,
      desktopId: conn.desktopId,
      connectionId: conn.connectionId,
      targetIdentity: conn.targetIdentity,
      kind: action,
      state: 'running',
      cancellable: action === 'bluetooth.pair',
      metadata: {
        action,
        adapterId: validatedParams.adapterId || null,
        networkId: validatedParams.networkId || null,
        deviceId: validatedParams.deviceId || null,
        sinkId: validatedParams.sinkId || null
      }
      });
      lockToken.operationId = op.operationId;
    } catch (err) {
      releaseLock();
      throw err;
    }

    let preparedMetadata = null;
    let networkApplySent = false;
    taskRegistry.registerRuntimeHandler(op.operationId, {
      cancel: async () => withNetworkControlLock(op.operationId, async () => {
        try {
          const result = await helper.sendRequest(
            preparedMetadata ? 'network.rollback' : 'operation.cancel',
            preparedMetadata || {},
            { operationId: op.operationId, timeoutMs: 5000 }
          );
          if (preparedMetadata && result?.rolledBack !== true) throw new Error('rollback not confirmed');
          if (action === 'bluetooth.pair' && result?.cancellationRequested === true) throw new Error('pair cancellation pending');
        } catch (err) {
          throw new DesktopError(502, 'CANCEL_UNCONFIRMED', '无法确认任务已取消，请检查目标状态', { retryable: true });
        }
        if (preparedMetadata) {
          taskRegistry.updateTask(op.operationId, { state: 'cancelled', cancellable: false,
            errorCode: null, errorMessage: null, result: { rolledBack: true } });
        }
        releaseLock();
      }),
      onDisconnect: () => {
        if (!action.startsWith('network.')) releaseLock();
      }
    });

    try {
      const timeoutMs =
        action === 'bluetooth.pair' ? config.pairTimeoutMs : config.readTimeoutMs;
      const networkTransactionV1 = action.startsWith('network.') && isMutatingNetworkOrPair &&
        hello?.capabilities?.some((cap) => cap.id === 'network' && cap.details?.checkpointTransactionVersion === 1);
      let helperAction = action;
      let helperParams = validatedParams;
      if (networkTransactionV1) {
        preparedMetadata = await prepareProtectedNetworkChange({ helper, taskRegistry, desktopRepo, op: { ...op, kind: action }, conn,
          adapterId: validatedParams.adapterId, networkId: validatedParams.networkId, remember: validatedParams.remember,
          timeoutSeconds: config.networkRollbackSeconds });
        helperAction = 'network.apply';
        helperParams = { ...validatedParams, action, checkpointPath: preparedMetadata.checkpointPath,
          checkpointOwner: preparedMetadata.checkpointOwner, checkpointExpiresAt: preparedMetadata.checkpointExpiresAt,
          checkpointBootId: preparedMetadata.checkpointBootId, checkpointCreated: preparedMetadata.checkpointCreated,
          profileUuid: preparedMetadata.profileUuid };
      }
      networkApplySent = Boolean(preparedMetadata);
      const result = await helper.sendRequest(helperAction, helperParams, {
        operationId: op.operationId,
        timeoutMs: preparedMetadata ? Math.max(1000, Math.min(65000, preparedMetadata.checkpointExpiresAt - Date.now() - 5000)) : timeoutMs
      });

      if (preparedMetadata && !result?.awaitingConfirmation) {
        throw new DesktopError(502, 'CHECKPOINT_RESULT_UNCONFIRMED', '网络变更未返回待确认状态');
      }
      if (preparedMetadata && (desktopRepo.getOperationRaw(op.operationId)?.state !== 'running' ||
          !['connected', 'degraded'].includes(conn.state))) {
        throw new DesktopError(502, 'NETWORK_RESULT_UNKNOWN', '网络变更期间连接状态发生变化，请重新核对');
      }

      if (result && result.awaitingConfirmation) {
        // Network checkpoint created, awaiting user confirmation
        return taskRegistry.updateTask(op.operationId, {
          state: 'awaiting-user',
          cancellable: true,
          result,
          ...(preparedMetadata ? { metadata: preparedMetadata } : {})
        });
      }

      if (result && result.awaitingChallenge) {
        // Bluetooth challenge event handles awaiting-user transition
        const latest = desktopRepo.getOperationRaw(op.operationId);
        return latest ? latest.dto : op;
      }

      releaseLock();
      return taskRegistry.updateTask(op.operationId, {
        state: 'succeeded',
        cancellable: false,
        result
      });
    } catch (err) {
      const isDisconnect =
        err.code === 'HELPER_CLOSED' ||
        err.code === 'TARGET_IO_ERROR' ||
        err.code === 'TIMEOUT' ||
        conn.state === 'offline';

      const canChangeState = !['network.scan', 'bluetooth.scan-start', 'bluetooth.scan-stop'].includes(action);
      if ((isDisconnect && canChangeState) || networkApplySent || ['AUDIO_RESULT_UNKNOWN', 'PAIR_START_UNCONFIRMED', 'PAIR_START_FAILED'].includes(err.code)) {
        // An uncertain network mutation must not be followed by a second one
        // until a verified reconciliation/confirmation resolves the first.
        if (!action.startsWith('network.')) releaseLock();
        return taskRegistry.updateTask(op.operationId, {
          state: 'unknown',
          cancellable: false,
          errorCode: action.startsWith('network.') ? 'NETWORK_RESULT_UNKNOWN' : 'SYSTEM_RESULT_UNKNOWN',
          errorMessage: action.startsWith('network.')
            ? '网络操作期间连接中断或超时，结果未知；请通过独立救援通道检查目标网络和回滚状态。'
            : '系统操作期间连接中断或超时，结果未知；请重新检测设备状态，勿盲目重试。'
        });
      }

      releaseLock();
      taskRegistry.updateTask(op.operationId, {
        state: 'failed',
        cancellable: false,
        errorCode: err.code || 'SYSTEM_ACTION_FAILED',
        errorMessage: err.message || '系统操作失败'
      });
      throw err;
    }
  }

  async function reconcileOperation(operationId, owner, { connectionId }) {
    const raw = taskRegistry.getTaskForOwner(operationId, {
      userId: owner.userId,
      siteSessionId: owner.siteSessionId,
      allowCrossDesktopSameSession: true
    });
    if (raw.metadata?.manuallyResolved || (raw.kind.startsWith('network.') && !['unknown', 'awaiting-user'].includes(raw.state))) {
      throw new DesktopError(409, 'INVALID_STATE', '当前网络事务无需核对或尚未进入可核对阶段');
    }
    const conn = connectionManager.getConnectionForOwner(connectionId, {
      ...owner,
      requireConnected: true
    });

    if (raw.target_identity !== conn.targetIdentity) {
      throw new DesktopError(
        403,
        'TARGET_MISMATCH',
        '新连接的目标主机身份（host/port/username/fingerprint）与原操作不一致，禁止跨目标核对'
      );
    }

    const helper = getOrCreateHelper(conn);
    await helper.ensureStarted();
    const params = raw.metadata?.checkpointPath ? raw.metadata : {};
    const res = await helper.sendRequest(
      'operation.reconcile',
      params,
      { operationId, timeoutMs: config.readTimeoutMs }
    );

    const nextState = res?.state || raw.state;
    if (raw.kind.startsWith('network.') && !['unknown', 'awaiting-user'].includes(nextState)) {
      throw new DesktopError(502, 'NETWORK_RESULT_UNKNOWN', '目标返回了无法验证的网络事务状态');
    }
    const networkKey = `${conn.targetIdentity}:network`;
    if (raw.kind.startsWith('network.') && ['succeeded', 'failed', 'cancelled'].includes(nextState) && deviceActionLocks.get(networkKey)?.operationId === operationId) {
      deviceActionLocks.delete(networkKey);
    }
    return taskRegistry.updateTask(operationId, {
      state: nextState,
      // Reconnected operations have no runtime cancel handler on this SSH
      // connection; do not offer a cancellation that would skip rollback.
      cancellable: false,
      ...(nextState === 'awaiting-user' ? { errorCode: null, errorMessage: null } : {}),
      result: {
        ...(raw.result || {}),
        ...res
      }
    });
  }

  async function confirmNetworkOperation(operationId, owner, { connectionId }) {
    const raw = taskRegistry.getTaskForOwner(operationId, {
      userId: owner.userId,
      siteSessionId: owner.siteSessionId,
      allowCrossDesktopSameSession: true
    });
    if (!['network.connect', 'network.set-enabled', 'network.disconnect'].includes(raw.kind)) {
      throw new DesktopError(409, 'INVALID_STATE', '仅网络变更事务支持确认保留');
    }
    if (raw.metadata?.manuallyResolved || (raw.state !== 'awaiting-user' && raw.state !== 'unknown')) {
      throw new DesktopError(409, 'INVALID_STATE', '当前操作不在等待确认保留状态');
    }

    const conn = connectionManager.getConnectionForOwner(connectionId, {
      ...owner,
      requireConnected: true
    });
    if (raw.target_identity !== conn.targetIdentity) {
      throw new DesktopError(
        403,
        'TARGET_MISMATCH',
        '当前连接目标身份与原网络变更事务不匹配'
      );
    }

    const helper = getOrCreateHelper(conn);
    await helper.ensureStarted();
    const params = raw.metadata?.checkpointPath ? raw.metadata : null;
    if (!params) throw new DesktopError(409, 'CHECKPOINT_UNAVAILABLE', '网络事务缺少回滚检查点身份，不能确认保留');
    if (!Number.isSafeInteger(params.checkpointExpiresAt) || params.checkpointExpiresAt <= Date.now()) {
      throw new DesktopError(409, 'CHECKPOINT_EXPIRED', '网络检查点已到期，请核对目标状态，不得确认保留');
    }
    const res = await helper.sendRequest(
      'network.confirm',
      params,
      { operationId, timeoutMs: config.readTimeoutMs }
    );

    if (res?.confirmed !== true) {
      throw new DesktopError(502, 'CHECKPOINT_CONFIRM_UNCONFIRMED', '无法确认网络检查点已保留，请重新核对目标状态');
    }

    const networkKey = `${conn.targetIdentity}:network`;
    if (deviceActionLocks.get(networkKey)?.operationId === operationId) deviceActionLocks.delete(networkKey);
    return taskRegistry.updateTask(operationId, {
      state: 'succeeded',
      cancellable: false,
      errorCode: null,
      errorMessage: null,
      result: {
        ...(raw.result || {}),
        ...res
      }
    });
  }

  async function rollbackNetworkOperation(operationId, owner, { connectionId }) {
    const raw = taskRegistry.getTaskForOwner(operationId, {
      userId: owner.userId, siteSessionId: owner.siteSessionId, allowCrossDesktopSameSession: true
    });
    if (!['network.connect', 'network.disconnect', 'network.set-enabled'].includes(raw.kind) ||
        !['unknown', 'awaiting-user'].includes(raw.state) || !raw.metadata?.checkpointPath || raw.metadata.manuallyResolved) {
      throw new DesktopError(409, 'INVALID_STATE', '当前任务没有可核对的网络检查点');
    }
    const conn = connectionManager.getConnectionForOwner(connectionId, { ...owner, requireConnected: true });
    if (raw.target_identity !== conn.targetIdentity) throw new DesktopError(403, 'TARGET_MISMATCH', '当前连接目标与原网络事务不一致');
    const helper = getOrCreateHelper(conn);
    await helper.ensureStarted();
    const result = await helper.sendRequest('network.rollback', raw.metadata, { operationId, timeoutMs: config.readTimeoutMs });
    if (result?.rolledBack !== true) throw new DesktopError(502, 'CANCEL_UNCONFIRMED', '无法确认网络回滚，请通过救援通道核对');
    const key = `${conn.targetIdentity}:network`;
    if (deviceActionLocks.get(key)?.operationId === operationId) deviceActionLocks.delete(key);
    return taskRegistry.updateTask(operationId, { state: 'cancelled', cancellable: false, errorCode: null, errorMessage: null,
      result: { ...(raw.result || {}), rollback: result } });
  }

  async function resolveNetworkOperation(operationId, owner, { connectionId, acknowledgeUnknown }) {
    const raw = taskRegistry.getTaskForOwner(operationId, {
      userId: owner.userId, siteSessionId: owner.siteSessionId, allowCrossDesktopSameSession: true
    });
    if (acknowledgeUnknown !== true || !['network.connect', 'network.disconnect', 'network.set-enabled'].includes(raw.kind) ||
        !['unknown', 'awaiting-user'].includes(raw.state) || !raw.metadata?.checkpointPath || raw.metadata.manuallyResolved) {
      throw new DesktopError(409, 'INVALID_STATE', '当前任务不允许人工收口');
    }
    const conn = connectionManager.getConnectionForOwner(connectionId, { ...owner, requireConnected: true });
    if (raw.target_identity !== conn.targetIdentity) throw new DesktopError(403, 'TARGET_MISMATCH', '当前连接目标与原网络事务不一致');
    const helper = getOrCreateHelper(conn);
    await helper.ensureStarted();
    const observation = await helper.sendRequest('operation.reconcile', raw.metadata, { operationId, timeoutMs: config.readTimeoutMs });
    if (observation?.checkpointGone !== true || observation?.requiresManualResolution !== true) {
      throw new DesktopError(409, 'CHECKPOINT_STILL_ACTIVE', '原检查点仍可能生效，请使用保留确认或回滚，不得解除保护');
    }
    const key = `${conn.targetIdentity}:network`;
    if (deviceActionLocks.get(key)?.operationId === operationId) deviceActionLocks.delete(key);
    return taskRegistry.updateTask(operationId, { state: 'unknown', cancellable: false,
      metadata: { ...raw.metadata, manuallyResolved: true },
      result: { ...raw.result, ...observation, manuallyResolved: true, resolvedAt: Date.now() },
      errorCode: 'NETWORK_MANUALLY_REVIEWED', errorMessage: '已人工核对并解除互斥；原变更与自动回滚结果仍未得到证明。' });
  }

  return {
    probeConnectionCapabilities,
    triggerProbeOperation,
    getSystemState,
    executeSystemAction,
    resolveNetworkOperation: (id, owner, params) => withNetworkControlLock(id, () => resolveNetworkOperation(id, owner, params)),
    reconcileOperation: (id, owner, params) => withNetworkControlLock(id, () => reconcileOperation(id, owner, params)),
    confirmNetworkOperation: (id, owner, params) => withNetworkControlLock(id, () => confirmNetworkOperation(id, owner, params)),
    rollbackNetworkOperation: (id, owner, params) => withNetworkControlLock(id, () => rollbackNetworkOperation(id, owner, params))
  };
}

module.exports = {
  createSystemBridge,
  ALLOWED_SYSTEM_ACTIONS,
  prepareProtectedNetworkChange
};
