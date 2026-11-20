const express = require('express');
const cors = require('cors');
const { loadDesktopConfig } = require('./config');
const { createDesktopDatabase } = require('./db/sqlite');
const { createDesktopRepository } = require('./db/desktopRepo');
const { createIntrospectClient } = require('./auth/introspectClient');
const { createGuestSessions, createRateLimiter, requestSource } = require('./auth/publicAccess');
const { createIdempotencyHelper } = require('./utils/idempotency');
const {
  DesktopError,
  getRequestId,
  sendOk,
  sendError
} = require('./utils/errors');
const {
  assertAllowedKeys,
  validateOpaqueId,
  canonicalizeHost,
  validatePort,
  validateProfilePayload,
  validateAttemptPayload,
  normalizePosixRemotePath
} = require('./utils/schemas');
const { createTaskRegistry } = require('./tasks/taskRegistry');
const { createConnectionManager } = require('./ssh/connectionManager');
const { createTerminalGit } = require('./ssh/terminalGit');
const { createFileService } = require('./files/fileService');
const { createSystemBridge } = require('./system/systemBridge');
const { createDesktopWsServer } = require('./ws/wsServer');

function createDesktopApp(options = {}) {
  const pendingHandlers = new Set();
  let disposed = false;
  let disposal = null;
  function asyncHandler(fn) {
    return (req, res, next) => {
      if (disposed) return next(new DesktopError(503, 'LOCAL_STOPPING', '桌面服务正在停止'));
      const pending = Promise.resolve().then(() => fn(req, res, next)).catch((error) => {
        if (!res.destroyed) next(error);
      }).finally(() => pendingHandlers.delete(pending));
      pendingHandlers.add(pending);
    };
  }
  const config = options.resolvedConfig || loadDesktopConfig(options.config);
  const hostPolicy = options.hostPolicy;
  if (hostPolicy?.kind === 'local') {
    if (typeof options.idempotencySecret !== 'string' || Buffer.byteLength(options.idempotencySecret, 'utf8') < 32) {
      throw new TypeError('local host requires an idempotency secret of at least 32 bytes');
    }
    if (typeof hostPolicy.assertHttpSource !== 'function' || typeof hostPolicy.assertWsSource !== 'function' ||
        typeof hostPolicy.assertRouteEnabled !== 'function' ||
        typeof hostPolicy.targetPolicy?.resolve !== 'function' || typeof hostPolicy.targetPolicy?.assertAllowed !== 'function' ||
        config.sshTargetMode !== 'public' ||
        hostPolicy.maxDesktopsPerSession !== 1 || typeof options.directIntrospect !== 'function') {
      throw new TypeError('local host requires complete source, route, target, session and identity policies');
    }
  } else if (hostPolicy && hostPolicy.kind !== 'cloud') {
    throw new TypeError('unknown desktop host policy');
  }
  const db = options.db || createDesktopDatabase(config.sqlitePath);
  const desktopRepo = createDesktopRepository(db, {
    taskRetentionMs: config.taskRetentionMs
  });

  const rateLimiter = createRateLimiter();
  const guestSessions = createGuestSessions({
    ...options.guestSessionOptions,
    onRevoke: (session) => {
      connectionManager.revokeSessionDesktops(session.siteSessionId, 'GUEST_SESSION_EXPIRED');
      desktopRepo.clearGuestTrust(session.userId);
    }
  });
  const introspectClient = createIntrospectClient({
    config,
    guestSessions,
    directIntrospect: options.directIntrospect,
    fetchImpl: options.fetchImpl
  });

  const idempotency = createIdempotencyHelper({
    desktopRepo,
    hmacSecret: options.idempotencySecret ?? (config.authInternalSecret || 'desktop-dev-idempotency-secret')
  });

  let wsServerRef = null;

  const emitDesktopEvent = (desktopId, type, payload, extra) => {
    if (wsServerRef) {
      return wsServerRef.emitDesktopEvent(desktopId, type, payload, extra);
    }
    return false;
  };

  const getDesktopSocketBufferedAmount = (desktopId) => {
    if (wsServerRef) {
      return wsServerRef.getDesktopSocketBufferedAmount(desktopId);
    }
    return 0;
  };

  const taskRegistry = createTaskRegistry({
    desktopRepo,
    emitDesktopEvent
  });

  const connectionManager = createConnectionManager({
    config,
    desktopRepo,
    taskRegistry,
    emitDesktopEvent,
    getDesktopSocketBufferedAmount,
    sshClientFactory: options.sshClientFactory,
    dnsLookup: options.dnsLookup,
    rateLimiter,
    maxDesktopsPerSession: options.hostPolicy?.maxDesktopsPerSession ?? null,
    targetPolicy: options.hostPolicy?.targetPolicy ?? null
  });

  const fileService = createFileService({
    config,
    desktopRepo,
    taskRegistry,
    connectionManager
  });
  const terminalGit = createTerminalGit({ connectionManager, config });

  const systemBridge = createSystemBridge({
    config,
    desktopRepo,
    taskRegistry,
    connectionManager,
    fileService,
    emitDesktopEvent
  });

  connectionManager.setHooks({
    onConnectionEstablished: (conn) => systemBridge.probeConnectionCapabilities(conn),
    onConnectionClosed: (conn) => fileService.handleConnectionClosed(conn)
  });

  const wsServer = createDesktopWsServer({
    config,
    introspectClient,
    connectionManager,
    assertWsSource: hostPolicy?.kind === 'local' ? hostPolicy.assertWsSource : null,
    assertResourceSource: hostPolicy?.kind === 'local' ? hostPolicy.assertResourceSource : null
  });
  wsServerRef = wsServer;

  const app = express();
  app.locals.config = config;
  app.locals.db = db;
  app.locals.desktopRepo = desktopRepo;
  app.locals.taskRegistry = taskRegistry;
  app.locals.connectionManager = connectionManager;
  app.locals.fileService = fileService;
  app.locals.systemBridge = systemBridge;
  app.locals.wsServer = wsServer;
  app.locals.guestSessions = guestSessions;
  const guestCleanupTimer = setInterval(() => { guestSessions.prune(); connectionManager.prune(); }, 1000);
  guestCleanupTimer.unref?.();

  const allowedOrigins = new Set(config.allowedOrigins);
  if (hostPolicy?.kind === 'local') {
    app.use(config.prefix, (req, _res, next) => {
      try {
        for (const check of [() => hostPolicy.assertHttpSource(req), () => hostPolicy.assertRouteEnabled(req.method, req.path, req)]) {
          const result = check();
          if (result === false || (result && typeof result.then === 'function')) {
            if (result && typeof result.catch === 'function') result.catch(() => {});
            throw new DesktopError(403, 'ORIGIN_NOT_ALLOWED', '本地来源或路由校验失败');
          }
        }
        next();
      } catch (err) { next(err); }
    });
  }
  app.all(
    '*',
    cors((req, callback) => {
      const origin = req.header('Origin');
      if (!origin || allowedOrigins.has(origin)) {
        callback(null, { origin: true, credentials: true, optionsSuccessStatus: 200 });
      } else {
        callback(null, { origin: false });
      }
    })
  );

  app.use((req, _res, next) => {
    getRequestId(req);
    next();
  });
  app.use(config.prefix, (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    const origin = req.headers.origin;
    if (hostPolicy?.kind !== 'local' && ((origin && !allowedOrigins.has(origin)) || req.headers['sec-fetch-site'] === 'cross-site')) {
      return next(new DesktopError(403, 'ORIGIN_NOT_ALLOWED', '不允许的请求来源'));
    }
    try {
      req.desktopSource = requestSource(req);
      if (config.sshTargetMode === 'public') {
        rateLimiter.consume('control:global', 1000);
        rateLimiter.consume(`control:${req.desktopSource}`, 300);
      }
      next();
    } catch (err) { next(err); }
  });

  const controlJsonParser = express.json({
    limit: config.maxControlJsonBytes,
    strict: true
  });
  const editorJsonParser = express.json({
    limit: config.maxEditorJsonBytes,
    strict: true
  });
  const formUrlencodedParser = express.urlencoded({
    extended: false,
    limit: config.maxControlJsonBytes
  });

  function requireSiteAuth({
    requireDesktopHeader = false,
    expectedDesktopParam = null,
    enforceSameDesktopSession = false
  } = {}) {
    return asyncHandler(async (req, _res, next) => {
      const rawAuth = req.headers.authorization;
      let expectedSessionId = null;
      let desktopId = null;

      if (expectedDesktopParam && req.params[expectedDesktopParam]) {
        desktopId = validateOpaqueId(req.params[expectedDesktopParam], 'desktopId');
      } else if (requireDesktopHeader || req.headers['x-desktop-id']) {
        desktopId = validateOpaqueId(req.headers['x-desktop-id'], 'X-Desktop-ID', {
          allowEmpty: !requireDesktopHeader
        });
      }

      const authData = await introspectClient.introspect(rawAuth, expectedSessionId);
      if (hostPolicy?.kind === 'local' && hostPolicy.assertResourceSource) hostPolicy.assertResourceSource(req, authData);
      if (authData.authMode === 'guest' && /^\/profiles(?:\/|$)/.test(req.path)) {
        throw new DesktopError(403, 'ACCOUNT_REQUIRED', '账号同步需要网站登录');
      }
      req.desktopAuth = {
        ...authData,
        accessToken: rawAuth,
        desktopId,
        source: req.desktopSource
      };

      if (desktopId && !enforceSameDesktopSession) {
        const desktop = connectionManager.getDesktopForOwner(desktopId, req.desktopAuth);
        desktop.accessToken = rawAuth;
        req.desktopInstance = desktop;
      }

      next();
    });
  }

  const router = express.Router();
  router.post('/guest-session', controlJsonParser, (req, res, next) => {
    try {
      if (config.sshTargetMode !== 'public') throw new DesktopError(403, 'GUEST_DISABLED', '访客入口未开启');
      if (!allowedOrigins.has(req.headers.origin)) throw new DesktopError(403, 'ORIGIN_NOT_ALLOWED', '访客创建需要同源请求');
      assertAllowedKeys(req.body || {}, [], '访客会话请求');
      rateLimiter.consume('guest:global', 60);
      rateLimiter.consume(`guest:${req.desktopSource}`, 6);
      return sendOk(res, guestSessions.issue(req.desktopSource), '访客会话已创建', 201);
    } catch (err) { next(err); }
  });
  router.delete('/guest-session', requireSiteAuth(), (req, res, next) => {
    try {
      if (req.desktopAuth.authMode !== 'guest') throw new DesktopError(400, 'INVALID_INPUT', '当前不是访客身份');
      guestSessions.revoke(req.headers.authorization);
      return sendOk(res, { revoked: true });
    } catch (err) { next(err); }
  });

  // ==================== Desktops & WS Tickets ====================

  router.post(
    '/desktops',
    controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: false }),
    asyncHandler(async (req, res) => {
      const body = assertAllowedKeys(req.body || {}, ['clientInstanceId'], '创建桌面请求');
      const clientInstanceId = validateOpaqueId(
        body.clientInstanceId,
        'clientInstanceId'
      );

      const idem = idempotency.checkOrExecute({
        req,
        res,
        routeKey: 'POST:/desktops',
        payloadForDigest: { clientInstanceId }
      });
      if (idem.replayed) return;

      const desktop = connectionManager.createDesktop({
        userId: req.desktopAuth.userId,
        siteSessionId: req.desktopAuth.siteSessionId,
        accessExpiresAt: req.desktopAuth.accessExpiresAt,
        accessToken: req.desktopAuth.accessToken,
        clientInstanceId
      });

      const responseBody = {
        status: true,
        msg: '桌面已创建',
        data: desktop
      };
      idem.commit(201, responseBody);
      return res.status(201).json(responseBody);
    })
  );

  router.post(
    '/desktops/:id/reauthorize',
    controlJsonParser,
    requireSiteAuth({ expectedDesktopParam: 'id', enforceSameDesktopSession: true }),
    asyncHandler(async (req, res) => {
      assertAllowedKeys(req.body || {}, [], '桌面续期请求');
      if (req.desktopAuth.authMode === 'guest') throw new DesktopError(409, 'GUEST_NOT_RENEWABLE', '访客会话不可续期，请重新连接');
      const result = connectionManager.reauthorizeDesktop(
        req.params.id,
        req.desktopAuth
      );
      return sendOk(res, result, '桌面授权已续期');
    })
  );

  router.delete(
    '/desktops/:id',
    requireSiteAuth({ expectedDesktopParam: 'id' }),
    asyncHandler(async (req, res) => {
      const desktopId = validateOpaqueId(req.params.id, 'desktopId');
      const result = connectionManager.closeDesktop(desktopId, {
        userId: req.desktopAuth.userId,
        reason: 'client-closed'
      });
      return sendOk(res, result, '桌面已关闭');
    })
  );

  router.post(
    '/desktops/:id/ws-tickets',
    controlJsonParser,
    requireSiteAuth({ expectedDesktopParam: 'id' }),
    asyncHandler(async (req, res) => {
      assertAllowedKeys(req.body || {}, [], 'WS 票据请求');
      const result = connectionManager.createWsTicket(req.params.id, req.desktopAuth);
      return sendOk(res, result, '票据已签发');
    })
  );

  // ==================== Profiles & Host Trust ====================

  router.get(
    '/profiles',
    requireSiteAuth({ requireDesktopHeader: false }),
    asyncHandler(async (req, res) => {
      const items = desktopRepo.listProfiles(req.desktopAuth.userId);
      return sendOk(res, { items }, 'ok');
    })
  );

  router.post(
    '/profiles',
    controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: false }),
    asyncHandler(async (req, res) => {
      const payload = validateProfilePayload(req.body);
      const idem = idempotency.checkOrExecute({
        req,
        res,
        routeKey: 'POST:/profiles',
        payloadForDigest: payload
      });
      if (idem.replayed) return;

      const profile = desktopRepo.createProfile(req.desktopAuth.userId, payload);
      const responseBody = {
        status: true,
        msg: '连接档案已保存',
        data: profile
      };
      idem.commit(201, responseBody);
      return res.status(201).json(responseBody);
    })
  );

  router.put(
    '/profiles/:id',
    controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: false }),
    asyncHandler(async (req, res) => {
      const profileId = validateOpaqueId(req.params.id, 'profileId');
      const payload = validateProfilePayload(req.body);
      const idem = idempotency.checkOrExecute({
        req,
        res,
        routeKey: `PUT:/profiles/${profileId}`,
        payloadForDigest: payload
      });
      if (idem.replayed) return;

      const updated = desktopRepo.updateProfile(req.desktopAuth.userId, profileId, payload);
      if (!updated) {
        throw new DesktopError(404, 'RESOURCE_NOT_FOUND', '连接档案不存在');
      }
      const responseBody = {
        status: true,
        msg: '连接档案已更新',
        data: updated
      };
      idem.commit(200, responseBody);
      return res.status(200).json(responseBody);
    })
  );

  router.delete(
    '/profiles/:id',
    requireSiteAuth({ requireDesktopHeader: false }),
    asyncHandler(async (req, res) => {
      const profileId = validateOpaqueId(req.params.id, 'profileId');
      const result = desktopRepo.deleteProfile(req.desktopAuth.userId, profileId);
      return sendOk(res, result, '连接档案已删除');
    })
  );

  router.get(
    '/host-trust',
    requireSiteAuth({ requireDesktopHeader: false }),
    asyncHandler(async (req, res) => {
      const rawHost = req.query.host;
      const rawPort = req.query.port;
      let filter = {};
      if (rawHost) {
        filter = {
          host: canonicalizeHost(String(rawHost)),
          port: validatePort(rawPort, 22)
        };
      }
      const items = desktopRepo.listHostTrust(req.desktopAuth.userId, filter);
      return sendOk(res, { items }, 'ok');
    })
  );

  router.delete(
    '/host-trust/:id',
    controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: false }),
    asyncHandler(async (req, res) => {
      const trustId = validateOpaqueId(req.params.id, 'trustId');
      const body = assertAllowedKeys(
        req.body || {},
        ['expectedFingerprint'],
        '遗忘主机信任请求'
      );
      if (typeof body.expectedFingerprint !== 'string' || !body.expectedFingerprint.trim()) {
        throw new DesktopError(400, 'INVALID_INPUT', '缺少 expectedFingerprint');
      }

      const existing = desktopRepo.getHostTrustById(req.desktopAuth.userId, trustId);
      if (!existing) {
        throw new DesktopError(404, 'RESOURCE_NOT_FOUND', '主机信任记录不存在');
      }
      if (existing.fingerprint !== body.expectedFingerprint.trim()) {
        throw new DesktopError(
          409,
          'FINGERPRINT_MISMATCH',
          '主机信任记录指纹已变化，请刷新后重试'
        );
      }

      // Close any active connections to this host/port for this user before forgetting
      connectionManager.closeConnectionsForHostTrust(req.desktopAuth.userId, {
        host: existing.host,
        port: existing.port
      });

      desktopRepo.deleteHostTrust(req.desktopAuth.userId, trustId);
      return sendOk(res, { deleted: true }, '已遗忘该主机指纹记录');
    })
  );

  // ==================== Connection Attempts & Connections ====================

  router.post(
    '/connection-attempts',
    controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const payload = validateAttemptPayload(req.body);
      const desktopId = req.desktopAuth.desktopId;

      const idem = idempotency.checkOrExecute({
        req,
        res,
        routeKey: 'POST:/connection-attempts',
        desktopId,
        payloadForDigest: payload
      });
      if (idem.replayed) return;

      const attempt = await connectionManager.startAttempt(
        desktopId,
        req.desktopAuth,
        payload
      );
      const responseBody = {
        status: true,
        msg: '已发起 SSH 连接尝试',
        data: attempt
      };
      idem.commit(202, responseBody);
      return res.status(202).json(responseBody);
    })
  );

  router.get(
    '/connection-attempts/:id',
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const attemptId = validateOpaqueId(req.params.id, 'attemptId');
      const attempt = connectionManager.getAttemptForOwner(attemptId, req.desktopAuth);
      return sendOk(res, connectionManager.toAttemptDto(attempt), 'ok');
    })
  );

  router.post(
    '/connection-attempts/:id/confirm-host',
    controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const attemptId = validateOpaqueId(req.params.id, 'attemptId');
      const body = assertAllowedKeys(
        req.body || {},
        ['algorithm', 'fingerprint', 'accept'],
        '确认主机指纹请求'
      );

      const idem = idempotency.checkOrExecute({
        req,
        res,
        routeKey: `POST:/connection-attempts/${attemptId}/confirm-host`,
        desktopId: req.desktopAuth.desktopId,
        payloadForDigest: body
      });
      if (idem.replayed) return;

      const attempt = connectionManager.confirmAttemptHost(
        attemptId,
        req.desktopAuth,
        body
      );
      const responseBody = {
        status: true,
        msg: '主机指纹已确认',
        data: attempt
      };
      idem.commit(200, responseBody);
      return res.status(200).json(responseBody);
    })
  );

  router.post(
    '/connection-attempts/:id/authenticate',
    controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const attemptId = validateOpaqueId(req.params.id, 'attemptId');
      const body = assertAllowedKeys(
        req.body || {},
        ['password'],
        'SSH 密码认证请求'
      );

      const idem = idempotency.checkOrExecute({
        req,
        res,
        routeKey: `POST:/connection-attempts/${attemptId}/authenticate`,
        desktopId: req.desktopAuth.desktopId,
        payloadForDigest: body
      });
      if (idem.replayed) return;

      const attempt = connectionManager.authenticateAttempt(
        attemptId,
        req.desktopAuth,
        body
      );
      const responseBody = {
        status: true,
        msg: '已提交 SSH 认证',
        data: attempt
      };
      idem.commit(202, responseBody);
      return res.status(202).json(responseBody);
    })
  );

  router.delete(
    '/connection-attempts/:id',
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const attemptId = validateOpaqueId(req.params.id, 'attemptId');
      const attempt = connectionManager.cancelAttempt(attemptId, req.desktopAuth);
      return sendOk(res, attempt, '连接尝试已处理');
    })
  );

  router.get(
    '/connections/:id',
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const connectionId = validateOpaqueId(req.params.id, 'connectionId');
      const conn = connectionManager.getConnectionForOwner(connectionId, req.desktopAuth);
      return sendOk(res, connectionManager.toConnectionDto(conn), 'ok');
    })
  );

  router.delete(
    '/connections/:id',
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const connectionId = validateOpaqueId(req.params.id, 'connectionId');
      const result = connectionManager.closeConnection(connectionId, req.desktopAuth);
      return sendOk(res, result, 'SSH 连接已关闭');
    })
  );

  router.get(
    '/connections/:id/capabilities',
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const connectionId = validateOpaqueId(req.params.id, 'connectionId');
      const data = connectionManager.getCapabilities(connectionId, req.desktopAuth);
      return sendOk(res, data, 'ok');
    })
  );

  router.post(
    '/connections/:id/probe',
    controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const connectionId = validateOpaqueId(req.params.id, 'connectionId');
      assertAllowedKeys(req.body || {}, [], '重新检测请求');
      const op = await systemBridge.triggerProbeOperation(connectionId, req.desktopAuth);
      return sendOk(res, op, '已完成只读能力检测', 202);
    })
  );

  // ==================== Terminals ====================

  router.get(
    '/connections/:id/terminals',
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const connectionId = validateOpaqueId(req.params.id, 'connectionId');
      const data = connectionManager.listTerminals(connectionId, req.desktopAuth);
      return sendOk(res, data, 'ok');
    })
  );

  router.post(
    '/connections/:id/terminals',
    controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const connectionId = validateOpaqueId(req.params.id, 'connectionId');
      const body = assertAllowedKeys(req.body || {}, ['cols', 'rows'], '创建终端请求');

      const idem = idempotency.checkOrExecute({
        req,
        res,
        routeKey: `POST:/connections/${connectionId}/terminals`,
        desktopId: req.desktopAuth.desktopId,
        payloadForDigest: body
      });
      if (idem.replayed) return;

      const term = connectionManager.createTerminal(connectionId, req.desktopAuth, body);
      const responseBody = {
        status: true,
        msg: '正在创建终端会话',
        data: term
      };
      idem.commit(202, responseBody);
      return res.status(202).json(responseBody);
    })
  );

  router.delete(
    '/connections/:id/terminals/:terminalId',
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const connectionId = validateOpaqueId(req.params.id, 'connectionId');
      const terminalId = validateOpaqueId(req.params.terminalId, 'terminalId');
      const result = connectionManager.closeTerminal(
        connectionId,
        terminalId,
        req.desktopAuth
      );
      return sendOk(res, result, '终端已关闭');
    })
  );

  for (const operation of ['status', 'index', 'history']) {
    router.post(`/connections/:id/git/${operation}`,
      controlJsonParser, requireSiteAuth({ requireDesktopHeader: true }), asyncHandler(async (req, res) => {
        const connectionId = validateOpaqueId(req.params.id, 'connectionId');
        return sendOk(res, await terminalGit(connectionId, req.desktopAuth, operation, req.body), 'ok');
      }));
  }

  router.post('/operations/:id/resolve-network', controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: true }), asyncHandler(async (req, res) => {
      const body = assertAllowedKeys(req.body || {}, ['connectionId', 'acknowledgeUnknown']);
      const connectionId = validateOpaqueId(body.connectionId, 'connectionId');
      const result = await systemBridge.resolveNetworkOperation(validateOpaqueId(req.params.id, 'operationId'), req.desktopAuth,
        { connectionId, acknowledgeUnknown: body.acknowledgeUnknown });
      return sendOk(res, result, '人工核对已记录；不代表原网络变更或回滚成功');
    }));

  // ==================== Files, Editor & Transfers ====================

  router.get(
    '/connections/:id/files/shortcuts',
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const connectionId = validateOpaqueId(req.params.id, 'connectionId');
      const shortcuts = await fileService.discoverShortcuts(connectionId, req.desktopAuth);
      return sendOk(res, shortcuts, 'ok');
    })
  );

  router.get(
    '/connections/:id/files',
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const connectionId = validateOpaqueId(req.params.id, 'connectionId');
      const page = await fileService.listDirectory(connectionId, req.desktopAuth, {
        path: req.query.path ? String(req.query.path) : undefined,
        sort: req.query.sort ? String(req.query.sort) : 'name',
        order: req.query.order ? String(req.query.order) : 'asc',
        hidden: req.query.hidden ? String(req.query.hidden) : '0',
        filter: req.query.filter ? String(req.query.filter) : '',
        cursor: req.query.cursor ? String(req.query.cursor) : null
      });
      return sendOk(res, page, 'ok');
    })
  );

  router.post(
    '/connections/:id/files/entries',
    controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const connectionId = validateOpaqueId(req.params.id, 'connectionId');
      const body = assertAllowedKeys(req.body || {}, ['directory', 'name', 'kind'], '新建文件请求');
      const idem = idempotency.checkOrExecute({ req, res, required: true,
        routeKey: `POST:/connections/${connectionId}/files/entries`,
        desktopId: req.desktopAuth.desktopId, payloadForDigest: body });
      if (idem.replayed) return;
      const operation = await fileService.createEntry(connectionId, req.desktopAuth, body);
      const responseBody = { status: true, msg: operation.state === 'succeeded' ? '已创建' : '结果待核对，请刷新目录', data: operation };
      idem.commit(201, responseBody);
      return res.status(201).json(responseBody);
    })
  );

  router.post(
    '/connections/:id/files/delete',
    controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const connectionId = validateOpaqueId(req.params.id, 'connectionId');
      const body = assertAllowedKeys(req.body || {}, ['path'], '删除文件请求');
      const idem = idempotency.checkOrExecute({
        req,
        res,
        required: true,
        routeKey: `POST:/connections/${connectionId}/files/delete`,
        desktopId: req.desktopAuth.desktopId,
        payloadForDigest: body
      });
      if (idem.replayed) return;
      const operation = await fileService.deleteEntry(connectionId, req.desktopAuth, body);
      const responseBody = { status: true, msg: '已删除', data: operation };
      idem.commit(200, responseBody);
      return res.status(200).json(responseBody);
    })
  );

  router.post(
    '/connections/:id/files/transfer',
    controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const connectionId = validateOpaqueId(req.params.id, 'connectionId');
      const body = assertAllowedKeys(
        req.body || {},
        ['sourcePath', 'targetDirectory', 'targetName', 'mode'],
        '复制或移动文件请求'
      );
      const idem = idempotency.checkOrExecute({
        req,
        res,
        required: true,
        routeKey: `POST:/connections/${connectionId}/files/transfer`,
        desktopId: req.desktopAuth.desktopId,
        payloadForDigest: body
      });
      if (idem.replayed) return;
      const operation = await fileService.transferEntry(connectionId, req.desktopAuth, body);
      const responseBody = { status: true, msg: body.mode === 'cut' ? '已移动' : '已复制', data: operation };
      idem.commit(200, responseBody);
      return res.status(200).json(responseBody);
    })
  );

  router.post(
    '/connections/:id/files/stat',
    controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const connectionId = validateOpaqueId(req.params.id, 'connectionId');
      const body = assertAllowedKeys(req.body || {}, ['path'], '文件状态请求');
      const entry = await fileService.statFile(connectionId, req.desktopAuth, body.path);
      return sendOk(res, entry, 'ok');
    })
  );

  router.post(
    '/connections/:id/files/text',
    controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const connectionId = validateOpaqueId(req.params.id, 'connectionId');
      const body = assertAllowedKeys(req.body || {}, ['path'], '读取文本文件请求');
      const doc = await fileService.readTextDocument(
        connectionId,
        req.desktopAuth,
        body.path
      );
      return sendOk(res, doc, 'ok');
    })
  );

  router.put(
    '/connections/:id/files/text',
    editorJsonParser,
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const connectionId = validateOpaqueId(req.params.id, 'connectionId');
      const body = assertAllowedKeys(
        req.body || {},
        ['path', 'baseVersion', 'text', 'bom', 'newline', 'createOrReplace'],
        '保存文本文件请求'
      );

      const idem = idempotency.checkOrExecute({
        req,
        res,
        routeKey: `PUT:/connections/${connectionId}/files/text`,
        desktopId: req.desktopAuth.desktopId,
        payloadForDigest: body
      });
      if (idem.replayed) return;

      const op = await fileService.saveTextDocument(connectionId, req.desktopAuth, body);
      const responseBody = {
        status: true,
        msg: '文件已保存',
        data: op
      };
      idem.commit(202, responseBody);
      return res.status(202).json(responseBody);
    })
  );

  router.post(
    '/connections/:id/files/preview',
    controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const connectionId = validateOpaqueId(req.params.id, 'connectionId');
      const body = assertAllowedKeys(req.body || {}, ['path', 'kind'], '预览文件请求');
      const preview = await fileService.previewFile(connectionId, req.desktopAuth, body);
      res.setHeader('Content-Type', preview.mime);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Image-Width', String(preview.width));
      res.setHeader('X-Image-Height', String(preview.height));
      return res.status(200).send(preview.buffer);
    })
  );

  router.post(
    '/connections/:id/uploads',
    controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const connectionId = validateOpaqueId(req.params.id, 'connectionId');
      const body = assertAllowedKeys(
        req.body || {},
        ['directory', 'name', 'size', 'conflict', 'expectedVersion'],
        '创建上传请求'
      );

      const idem = idempotency.checkOrExecute({
        req,
        res,
        routeKey: `POST:/connections/${connectionId}/uploads`,
        desktopId: req.desktopAuth.desktopId,
        payloadForDigest: body
      });
      if (idem.replayed) return;

      const result = await fileService.createUpload(connectionId, req.desktopAuth, body);
      const responseBody = {
        status: true,
        msg: '上传任务已创建',
        data: result
      };
      idem.commit(201, responseBody);
      return res.status(201).json(responseBody);
    })
  );

  router.put(
    '/uploads/:operationId/chunks',
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const operationId = validateOpaqueId(req.params.operationId, 'operationId');
      const result = await fileService.uploadChunk(operationId, req.desktopAuth, req);
      return sendOk(res, result, '分块已写入');
    })
  );

  router.post(
    '/uploads/:operationId/complete',
    controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const operationId = validateOpaqueId(req.params.operationId, 'operationId');
      const body = assertAllowedKeys(
        req.body || {},
        ['size', 'sha256'],
        '完成上传请求'
      );

      const idem = idempotency.checkOrExecute({
        req,
        res,
        routeKey: `POST:/uploads/${operationId}/complete`,
        desktopId: req.desktopAuth.desktopId,
        payloadForDigest: body
      });
      if (idem.replayed) return;

      const op = await fileService.completeUpload(operationId, req.desktopAuth, body);
      const responseBody = {
        status: true,
        msg: '上传文件已提交',
        data: op
      };
      idem.commit(202, responseBody);
      return res.status(202).json(responseBody);
    })
  );

  router.post(
    '/connections/:id/downloads',
    controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const connectionId = validateOpaqueId(req.params.id, 'connectionId');
      const body = assertAllowedKeys(
        req.body || {},
        ['path', 'expectedVersion'],
        '创建下载请求'
      );
      normalizePosixRemotePath(body.path);

      const idem = idempotency.checkOrExecute({
        req,
        res,
        routeKey: `POST:/connections/${connectionId}/downloads`,
        desktopId: req.desktopAuth.desktopId,
        payloadForDigest: body
      });
      if (idem.replayed) return;

      const result = await fileService.createDownload(connectionId, req.desktopAuth, body);
      const responseBody = {
        status: true,
        msg: '下载票据已生成',
        data: result
      };
      idem.commit(201, responseBody);
      return res.status(201).json(responseBody);
    })
  );

  router.post(
    '/downloads/:operationId/content',
    formUrlencodedParser,
    controlJsonParser,
    asyncHandler(async (req, res) => {
      const operationId = validateOpaqueId(req.params.operationId, 'operationId');
      const body = assertAllowedKeys(req.body || {}, ['ticket'], '下载内容流请求');
      await fileService.streamDownloadContent(
        operationId,
        body.ticket,
        introspectClient,
        req,
        res,
        hostPolicy?.kind === 'local' ? hostPolicy.assertResourceSource : null
      );
    })
  );

  // ==================== Operations & System ====================

  router.get(
    '/operations',
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const data = desktopRepo.listOperations({
        ownerUserId: req.desktopAuth.userId,
        desktopId: req.desktopAuth.desktopId,
        connectionId: req.query.connectionId ? String(req.query.connectionId) : null,
        cursor: req.query.cursor ? String(req.query.cursor) : null,
        limit: req.query.limit ? Number(req.query.limit) : 50
      });
      return sendOk(res, data, 'ok');
    })
  );

  router.get(
    '/operations/:id',
    requireSiteAuth({ requireDesktopHeader: false }),
    asyncHandler(async (req, res) => {
      const operationId = validateOpaqueId(req.params.id, 'operationId');
      const raw = taskRegistry.getTaskForOwner(operationId, {
        userId: req.desktopAuth.userId,
        siteSessionId: req.desktopAuth.siteSessionId,
        desktopId: req.desktopAuth.desktopId,
        allowCrossDesktopSameSession: true
      });
      return sendOk(res, raw.dto, 'ok');
    })
  );

  router.post(
    '/operations/:id/cancel',
    controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const operationId = validateOpaqueId(req.params.id, 'operationId');
      assertAllowedKeys(req.body || {}, [], '取消任务请求');
      const dto = await taskRegistry.cancelTask(operationId, req.desktopAuth);
      return sendOk(res, dto, '任务已取消');
    })
  );

  router.get(
    '/connections/:id/system/state',
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const connectionId = validateOpaqueId(req.params.id, 'connectionId');
      const section = req.query.section ? String(req.query.section) : 'environment';
      const state = await systemBridge.getSystemState(
        connectionId,
        req.desktopAuth,
        section
      );
      return sendOk(res, state, 'ok');
    })
  );

  router.post(
    '/connections/:id/system/actions',
    controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const connectionId = validateOpaqueId(req.params.id, 'connectionId');
      const body = assertAllowedKeys(
        req.body || {},
        ['action', 'params'],
        '系统动作请求'
      );

      const idem = idempotency.checkOrExecute({
        req,
        res,
        routeKey: `POST:/connections/${connectionId}/system/actions`,
        desktopId: req.desktopAuth.desktopId,
        payloadForDigest: body
      });
      if (idem.replayed) return;

      const op = await systemBridge.executeSystemAction(
        connectionId,
        req.desktopAuth,
        body
      );
      const responseBody = {
        status: true,
        msg: '系统动作已执行',
        data: op
      };
      idem.commit(202, responseBody);
      return res.status(202).json(responseBody);
    })
  );

  router.post(
    '/operations/:id/challenges/:challengeId/respond',
    controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const operationId = validateOpaqueId(req.params.id, 'operationId');
      const challengeId = validateOpaqueId(req.params.challengeId, 'challengeId');
      const body = assertAllowedKeys(
        req.body || {},
        ['decision', 'value'],
        '响应配对挑战请求'
      );
      if (body.decision !== 'accept' && body.decision !== 'reject') {
        throw new DesktopError(400, 'INVALID_INPUT', 'decision 必须是 accept 或 reject');
      }

      const op = await taskRegistry.respondToChallenge({
        operationId,
        challengeId,
        ownerUserId: req.desktopAuth.userId,
        siteSessionId: req.desktopAuth.siteSessionId,
        desktopId: req.desktopAuth.desktopId,
        decision: body.decision,
        value: body.value
      });
      return sendOk(res, op, '配对挑战响应已处理');
    })
  );

  router.post(
    '/operations/:id/reconcile',
    controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const operationId = validateOpaqueId(req.params.id, 'operationId');
      const body = assertAllowedKeys(req.body || {}, ['connectionId'], '任务状态核对请求');
      const connectionId = validateOpaqueId(body.connectionId, 'connectionId');
      const op = await systemBridge.reconcileOperation(
        operationId,
        req.desktopAuth,
        { connectionId }
      );
      return sendOk(res, op, '任务状态已核对');
    })
  );

  router.post(
    '/operations/:id/rollback',
    controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const operationId = validateOpaqueId(req.params.id, 'operationId');
      const body = assertAllowedKeys(req.body || {}, ['connectionId'], '回滚网络变更请求');
      const connectionId = validateOpaqueId(body.connectionId, 'connectionId');
      const op = await systemBridge.rollbackNetworkOperation(operationId, req.desktopAuth, { connectionId });
      return sendOk(res, op, '已请求回滚，请核对目标网络');
    })
  );

  router.post(
    '/operations/:id/confirm',
    controlJsonParser,
    requireSiteAuth({ requireDesktopHeader: true }),
    asyncHandler(async (req, res) => {
      const operationId = validateOpaqueId(req.params.id, 'operationId');
      const body = assertAllowedKeys(req.body || {}, ['connectionId'], '确认网络变更请求');
      const connectionId = validateOpaqueId(body.connectionId, 'connectionId');
      const op = await systemBridge.confirmNetworkOperation(
        operationId,
        req.desktopAuth,
        { connectionId }
      );
      return sendOk(res, op, '网络变更已确认保留');
    })
  );

  app.use(config.prefix, router);

  app.use((req, res) => {
    sendError(
      req,
      res,
      new DesktopError(404, 'RESOURCE_NOT_FOUND', '桌面接口不存在')
    );
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    sendError(req, res, err);
  });

  app.shutdown = () => {
    if (disposed) return;
    disposed = true;
    clearInterval(guestCleanupTimer);
    wsServer.shutdown();
    connectionManager.shutdown();
    taskRegistry.shutdown();
  };
  app.dispose = () => {
    if (!disposal) {
      app.shutdown();
      disposal = (async () => {
        while (pendingHandlers.size) await Promise.allSettled([...pendingHandlers]);
      })();
    }
    return disposal;
  };

  return app;
}

module.exports = {
  createDesktopApp
};
