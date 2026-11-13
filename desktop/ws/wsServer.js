const { WebSocketServer } = require('ws');
const { DesktopError } = require('../utils/errors');
const { requestSource, createRateLimiter } = require('../auth/publicAccess');

function createDesktopWsServer({
  config,
  introspectClient,
  connectionManager,
  assertWsSource = null,
  assertResourceSource = null
}) {
  // desktopId -> { ws, desktopId, userId, siteSessionId, lastSeenAt, authCheckTimer }
  const desktopSockets = new Map();
  const upgradeLimiter = createRateLimiter();
  const socketSources = new Map();

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: config.maxWsMessageBytes
  });

  function sendRawJson(ws, message) {
    if (!ws || ws.readyState !== 1) return false;
    try {
      ws.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  function emitDesktopEvent(desktopId, type, payload, extra = {}) {
    const desktop = connectionManager.desktops.get(desktopId);
    if (!desktop) return false;
    desktop.seq += 1;
    const envelope = {
      v: 1,
      type,
      seq: desktop.seq,
      payload
    };
    if (extra.requestId) envelope.requestId = extra.requestId;
    if (extra.connectionId) envelope.connectionId = extra.connectionId;
    if (extra.terminalId) envelope.terminalId = extra.terminalId;
    if (extra.operationId) envelope.operationId = extra.operationId;

    const entry = desktopSockets.get(desktopId);
    if (!entry || !entry.ws || entry.ws.readyState !== 1) {
      return false;
    }
    const ok = sendRawJson(entry.ws, envelope);
    if (type === 'auth.revoked') {
      try {
        entry.ws.close(4003, 'Session revoked');
      } catch {
        // ignore
      }
    }
    return ok;
  }

  function getDesktopSocketBufferedAmount(desktopId) {
    const entry = desktopSockets.get(desktopId);
    if (!entry || !entry.ws) return 0;
    return Number(entry.ws.bufferedAmount || 0);
  }

  function bindAuthenticatedSocket(ws, { desktop, record }) {
    connectionManager.attachControl(desktop.desktopId);
    // Only one control WS per desktopId
    const existing = desktopSockets.get(desktop.desktopId);
    const now = Date.now();
    const entry = {
      ws,
      desktopId: desktop.desktopId,
      userId: record.userId,
      siteSessionId: record.siteSessionId,
      lastSeenAt: now,
      authCheckTimer: null
    };

    // Every 15s re-verify site session & check access token expiry window
    entry.authCheckTimer = setInterval(async () => {
      if (desktopSockets.get(desktop.desktopId) !== entry) return;
      const currentDesktop = connectionManager.desktops.get(desktop.desktopId);
      if (!currentDesktop || currentDesktop.state === 'closed') {
        clearInterval(entry.authCheckTimer);
        try {
          ws.close(4001, 'Desktop closed');
        } catch {
          // ignore
        }
        return;
      }

      const nowMs = Date.now();
      if (nowMs - entry.lastSeenAt > config.wsDeadMs) {
        clearInterval(entry.authCheckTimer);
        // A dead network may never complete the close handshake. Releasing the
        // socket stops SSH resources but retains the desktop for a fresh login.
        ws.terminate();
        return;
      }

      if (currentDesktop.accessExpiresAt <= nowMs) {
        clearInterval(entry.authCheckTimer);
        emitDesktopEvent(desktop.desktopId, 'auth.revoked', {
          reasonCode: 'AUTH_EXPIRED'
        });
        connectionManager.closeDesktop(desktop.desktopId, { reason: 'auth-expired' });
        try {
          ws.close(4001, 'Access token expired');
        } catch {
          // ignore
        }
        return;
      }

      // Native Pong is answered by the browser's network stack even when page
      // timers are throttled. Application messages remain compatible heartbeats.
      try { ws.ping(); }
      catch { ws.terminate(); return; }

      // Notify 60s before access token expiry
      if (
        !currentDesktop.expiringNotified &&
        currentDesktop.accessExpiresAt - nowMs <= 60 * 1000
      ) {
        currentDesktop.expiringNotified = true;
        emitDesktopEvent(desktop.desktopId, 'auth.expiring', {
          accessExpiresAt: currentDesktop.accessExpiresAt
        });
      }

      if (currentDesktop.accessToken) {
        try {
          await introspectClient.introspect(
            currentDesktop.accessToken,
            currentDesktop.siteSessionId
          );
        } catch (err) {
          if (desktopSockets.get(desktop.desktopId) !== entry) return;
          clearInterval(entry.authCheckTimer);
          const code = err instanceof DesktopError ? err.code : 'SESSION_REVOKED';
          emitDesktopEvent(desktop.desktopId, err?.status === 503 ? 'transport.error' : 'auth.revoked', { reasonCode: code });
          connectionManager.closeDesktop(desktop.desktopId, { reason: code });
          try {
            ws.close(err?.status === 503 ? 1011 : 4003, code);
          } catch {
            // ignore
          }
        }
      }
    }, config.wsHeartbeatMs);

    if (typeof entry.authCheckTimer.unref === 'function') {
      entry.authCheckTimer.unref();
    }

    desktopSockets.set(desktop.desktopId, entry);
    // Publish the replacement before closing the old socket: close may fire
    // synchronously, and must not release the new control's SSH resources.
    if (existing && existing.ws !== ws) {
      clearInterval(existing.authCheckTimer);
      try { existing.ws.close(4008, 'Replaced by newer control socket'); } catch { /* already closed */ }
    }
    return entry;
  }

  async function handleClientMessage(ws, state, rawData, isBinary) {
    if (isBinary) {
      try {
        ws.close(4008, 'Binary frames not supported');
      } catch {
        // ignore
      }
      return;
    }

    const str = rawData.toString('utf8');
    if (Buffer.byteLength(str, 'utf8') > config.maxWsMessageBytes) {
      try {
        ws.close(4008, 'Frame exceeds maxWsMessageBytes');
      } catch {
        // ignore
      }
      return;
    }

    let msg;
    try {
      msg = JSON.parse(str);
    } catch {
      try {
        ws.close(4008, 'Invalid JSON');
      } catch {
        // ignore
      }
      return;
    }

    if (!msg || typeof msg !== 'object' || msg.v !== 1 || typeof msg.type !== 'string') {
      try {
        ws.close(4008, 'Unsupported protocol envelope');
      } catch {
        // ignore
      }
      return;
    }

    if (!state.authenticated) {
      if (state.authenticating) { ws.close(4008, 'Authentication already in progress'); return; }
      if (msg.type !== 'authenticate' || typeof msg.ticket !== 'string') {
        try {
          ws.close(4001, 'First frame must be authenticate');
        } catch {
          // ignore
        }
        return;
      }

      state.authenticating = true;
      const consumed = connectionManager.consumeWsTicket(msg.ticket.trim());
      if (!consumed) {
        sendRawJson(ws, {
          v: 1,
          type: 'error',
          payload: {
            code: 'TICKET_EXPIRED',
            message: 'WebSocket 票据无效或已过期'
          }
        });
        try {
          ws.close(4001, 'Invalid or expired ticket');
        } catch {
          // ignore
        }
        return;
      }

      // Re-verify site session before binding socket
      try {
        if (assertResourceSource) assertResourceSource(state.request, consumed.record);
        if (consumed.desktop.accessToken) {
          await introspectClient.introspect(
            consumed.desktop.accessToken,
            consumed.record.siteSessionId
          );
        }
      } catch (err) {
        try {
          ws.close(err?.status === 503 ? 1011 : 4003, 'Session verification failed');
        } catch {
          // ignore
        }
        return;
      }

      if (ws.readyState !== 1 || consumed.desktop.state !== 'open') return;
      state.authenticated = true;
      clearTimeout(state.authTimer);
      state.desktopId = consumed.desktop.desktopId;
      state.entry = bindAuthenticatedSocket(ws, consumed);

      sendRawJson(ws, {
        v: 1,
        type: 'ready',
        seq: consumed.desktop.seq,
        payload: {
          desktopId: consumed.desktop.desktopId,
          siteSessionId: consumed.desktop.siteSessionId,
          accessExpiresAt: consumed.desktop.accessExpiresAt
        }
      });
      return;
    }

    // Authenticated messages
    if (ws.readyState !== 1 || !state.entry || desktopSockets.get(state.desktopId) !== state.entry) return;
    const currentDesktop = connectionManager.desktops.get(state.desktopId);
    if (!currentDesktop || currentDesktop.state !== 'open' || currentDesktop.accessExpiresAt <= Date.now()) {
      if (currentDesktop) connectionManager.revokeSessionDesktops(currentDesktop.siteSessionId, 'AUTH_EXPIRED');
      ws.close(4003, 'Authorization expired');
      return;
    }
    if (state.entry) {
      state.entry.lastSeenAt = Date.now();
    }

    const desktopId = state.desktopId;
    const payload = msg.payload && typeof msg.payload === 'object' ? msg.payload : {};

    try {
      if (msg.type === 'ping') {
        sendRawJson(ws, {
          v: 1,
          type: 'pong',
          requestId: msg.requestId,
          payload: {
            sentAt: payload.sentAt || Date.now(),
            serverTime: Date.now()
          }
        });
        return;
      }

      if (msg.type === 'terminal.input') {
        connectionManager.handleTerminalInput(desktopId, {
          connectionId: msg.connectionId,
          terminalId: msg.terminalId,
          inputSeq: payload.inputSeq,
          data: payload.data
        });
        return;
      }

      if (msg.type === 'terminal.resize') {
        connectionManager.handleTerminalResize(desktopId, {
          connectionId: msg.connectionId,
          terminalId: msg.terminalId,
          cols: payload.cols,
          rows: payload.rows
        });
        return;
      }

      if (msg.type === 'terminal.ack') {
        connectionManager.handleTerminalAck(desktopId, {
          connectionId: msg.connectionId,
          terminalId: msg.terminalId,
          outputSeq: payload.outputSeq,
          processedBytes: payload.processedBytes
        });
        return;
      }

      sendRawJson(ws, {
        v: 1,
        type: 'error',
        requestId: msg.requestId,
        payload: {
          code: 'UNKNOWN_MESSAGE_TYPE',
          message: `不支持的 WebSocket 消息类型: ${msg.type}`
        }
      });
    } catch (err) {
      sendRawJson(ws, {
        v: 1,
        type: 'error',
        connectionId: msg.connectionId,
        terminalId: msg.terminalId,
        requestId: msg.requestId,
        payload: {
          code: err.code || 'WS_COMMAND_ERROR',
          requestId: msg.requestId,
          message: err.message || '处理消息失败'
        }
      });
    }
  }

  wss.on('connection', (ws, request) => {
    const state = {
      request,
      authenticated: false,
      desktopId: null,
      entry: null,
      authTimer: null
    };

    state.authTimer = setTimeout(() => {
      if (!state.authenticated) {
        try {
          ws.close(4001, 'Authentication timeout');
        } catch {
          // ignore
        }
      }
    }, config.wsAuthTimeoutMs);
    if (typeof state.authTimer.unref === 'function') {
      state.authTimer.unref();
    }

    ws.on('message', (data, isBinary) => {
      void handleClientMessage(ws, state, data, isBinary).catch(() => {
        ws.close(1011, 'Control message failed');
      });
    });

    ws.on('pong', () => {
      if (ws.readyState === 1 && state.authenticated && state.entry && desktopSockets.get(state.desktopId) === state.entry) {
        state.entry.lastSeenAt = Date.now();
      }
    });

    const release = () => {
      socketSources.delete(ws);
      clearTimeout(state.authTimer);
      if (state.desktopId) {
        const current = desktopSockets.get(state.desktopId);
        if (current && current.ws === ws) {
          if (current.authCheckTimer) {
            clearInterval(current.authCheckTimer);
          }
          desktopSockets.delete(state.desktopId);
          // A lost control socket cannot leave invisible PTYs, transfers or
          // authentication attempts running. Keep the desktop for a fresh SSH login.
          connectionManager.releaseControlResources(state.desktopId);
        }
      }
    };
    ws.on('close', release);
    ws.on('error', () => {
      release();
      ws.terminate();
    });
  });

  function handleUpgrade(req, socket, head) {
    let pathname = req.url || '';
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch {
      // ignore
    }

    if (pathname !== config.wsPath) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    const origin = req.headers.origin;
    const allowedSet = new Set(config.allowedOrigins || []);
    let sourceAllowed = true;
    if (assertWsSource) {
      try {
        const result = assertWsSource(req);
        sourceAllowed = result !== false && !(result && typeof result.then === 'function');
        if (!sourceAllowed && result && typeof result.catch === 'function') result.catch(() => {});
      } catch { sourceAllowed = false; }
    } else {
      sourceAllowed = !((config.sshTargetMode === 'public' && !origin) || (origin && !allowedSet.has(origin)));
    }
    if (!sourceAllowed) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    const source = requestSource(req);
    if (config.sshTargetMode === 'public') {
      try {
        upgradeLimiter.consume('ws:global', 120);
        upgradeLimiter.consume(`ws:${source}`, 30);
        if (wss.clients.size >= 128 || [...socketSources.values()].filter((value) => value === source).length >= 12) throw new Error('limit');
      } catch {
        socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      socketSources.set(ws, source);
      wss.emit('connection', ws, req);
    });
  }

  function attachToServer(httpServer) {
    httpServer.on('upgrade', handleUpgrade);
  }

  function shutdown() {
    for (const [, entry] of desktopSockets.entries()) {
      if (entry.authCheckTimer) {
        clearInterval(entry.authCheckTimer);
      }
      try {
        entry.ws.close(1001, 'Server shutting down');
      } catch {
        // ignore
      }
    }
    desktopSockets.clear();
    for (const ws of wss.clients) {
      if (ws.readyState !== 3) ws.terminate();
    }
    try {
      wss.close();
    } catch {
      // ignore
    }
  }

  return {
    wss,
    emitDesktopEvent,
    getDesktopSocketBufferedAmount,
    handleClientMessage,
    handleUpgrade,
    attachToServer,
    shutdown
  };
}

module.exports = {
  createDesktopWsServer
};
