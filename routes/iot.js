const express = require('express');
const { randomBytes, createHmac } = require('node:crypto');
const { customAlphabet } = require('nanoid');
const { checkPassword } = require('../utils/hashers');
const { createRateLimiter, requestSource } = require('../desktop/auth/publicAccess');
const { createAuthGuards } = require('../middleware/auth');
const { createRelayService, deviceIdPattern } = require('../utils/iotRelay');
const { createIotBroker, digest } = require('../utils/iotBroker');

const generateCode = customAlphabet('23456789ABCDEFGHJKLMNPQRSTUVWXYZ', 26);

function createIot({ db, authRepo, tokenService, relayOptions, config, oidcService }) {
  const { requireAuth } = createAuthGuards({ authRepo, tokenService, requireSession: true });
  const router = express.Router();
  const relays = createRelayService(db, relayOptions);
  const limiter = createRateLimiter();
  const challenges = new Map();
  const proofs = new Map();
  const operator = req => config.operators.includes(req.user.id);
  const configured = Buffer.byteLength(config.secret) >= 32 && config.host.length <= 63 &&
    config.host.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(part)) &&
    !config.host.toLowerCase().endsWith('.invalid');
  const hashCode = (id, code) => createHmac('sha256', config.secret).update(`${id}:${code}`).digest();
  const invalidate = db.prepare(`UPDATE iot_bind_codes SET revoked_at=? WHERE device_id=? AND used_at IS NULL AND revoked_at IS NULL`);
  const changeOwner = db.prepare(`UPDATE iot_devices SET owner=?, name=?, state=NULL, reported_at=NULL,
    auth_version=auth_version+1 WHERE id=?`);
  const rename = db.prepare('UPDATE iot_devices SET name = ? WHERE id = ?');
  const revoke = db.prepare('UPDATE auth_sessions SET iot_revoked = 1 WHERE user_id = ?');
  const validName = name => typeof name === 'string' && name.trim().length > 0 && name.trim().length <= 64;
  const send = (res, data, code = 200, msg = '操作成功') => res.status(code).json({ status: true, msg, data });
  const fail = (res, code, msg) => res.status(code).json({ status: false, msg, data: null });
  let gateway;

  function activeSession({ owner, sid }) {
    return authRepo.isAuthSessionActive(sid, owner) && !authRepo.getAuthSession(sid).iot_revoked &&
      authRepo.findUserById(owner)?.state === 1;
  }

  function requireGateway(req, res, next) {
    res.set('Cache-Control', 'no-store');
    if (!gateway) return fail(res, 503, '平台 MQTT 服务未启用，请检查服务端 TLS 配置');
    if (!req.secure) return fail(res, 403, '请通过 IoT HTTPS 上游访问');
    next();
  }

  function requireIotSession(req, res, next) {
    if (authRepo.getAuthSession(req.authSessionId).iot_revoked) {
      return fail(res, 403, '设备授权已撤销，请重新登录');
    }
    next();
  }

  const access = [requireGateway, requireAuth, requireIotSession];
  router.use(access);
  router.post('/mqtt-ticket', (req, res) => send(res, gateway.ticket(req.user.id, req.authSessionId)));
  const summaries = db.prepare(`SELECT id AS _id, name, 'device' AS type, 'ESP-01S · 请在设备控制中操作' AS intro
    FROM iot_devices WHERE owner = ? ORDER BY rowid`);
  const deviceList = (req, res) => send(res, summaries.all(req.user.id));
  router.get('/device/list', deviceList);
  router.get('/devices', (req, res) => send(res, relays.devices(req.user.id)));
  router.get('/access', (req, res) => send(res, {
    factory: operator(req), password: Boolean(authRepo.findUserById(req.user.id).password_hash)
  }));

  function issue(id, transfer = false) {
    const bindCode = generateCode();
    const now = Date.now();
    const expiresAt = transfer ? now + 900000 : null;
    invalidate.run(now, id);
    db.prepare(`INSERT INTO iot_bind_codes(device_id,digest,auth_version,issued_at,expires_at)
      VALUES (?,?,?,?,?)`).run(id, hashCode(id, bindCode), relays.find(id).auth_version, now, expiresAt);
    return { deviceId: id, bindCode, expiresAt };
  }

  router.use('/admin', (req, res, next) => operator(req) ? next() : fail(res, 403, '需要生产权限'));
  router.get('/admin/devices', (req, res) => send(res, db.prepare(`SELECT id AS deviceId, model,
    production_status AS status, tested, owner IS NOT NULL AS bound, credential_version AS credentialVersion
    FROM iot_devices ORDER BY rowid DESC`).all()));

  const maintain = db.transaction((action, id) => {
    const row = relays.find(id);
    if (action === 'provision') {
      if (row) return null;
    } else if (!row) return null;
    if (action === 'disable') {
      invalidate.run(Date.now(), id);
      db.prepare("UPDATE iot_devices SET production_status='disabled', tested=0 WHERE id=?").run(id);
      return { deviceId: id };
    }
    if (action === 'release') {
      if (row.production_status !== 'pending' || !row.tested || relays.pending(id)) return null;
      db.prepare("UPDATE iot_devices SET production_status='ready' WHERE id=?").run(id);
      return row.owner ? { deviceId: id } : issue(id);
    }
    if (action === 'reissue') return !row.owner && row.production_status === 'ready' ? issue(id) : null;
    const password = randomBytes(32).toString('base64url');
    if (action === 'rotate') {
      invalidate.run(Date.now(), id);
      db.prepare(`UPDATE iot_devices SET password_hash=?, credential_version=credential_version+1,
        production_status='pending', tested=0, state=NULL, reported_at=NULL WHERE id=?`).run(digest(password), id);
    } else if (action === 'provision') {
      db.prepare('INSERT INTO iot_devices(id,password_hash) VALUES (?,?)').run(id, digest(password));
    } else return null;
    return {
      deviceId: id, credentialVersion: relays.find(id).credential_version,
      host: config.host, port: config.mqttPort, tls: true, user: id, password
    };
  });

  router.post(['/admin/devices/provision', '/admin/devices/:hardware/:operation(release|disable|rotate|reissue)'], (req, res) => {
    const action = req.params.operation?.toLowerCase() || 'provision';
    const id = req.params.hardware ?? req.body.deviceId;
    if (typeof id !== 'string' || !deviceIdPattern.test(id)) return fail(res, 400, '设备 ID 无效');
    if (!configured && action !== 'disable') return fail(res, 503, '请配置工位地址和绑定密钥');
    const result = maintain.immediate(action, id);
    if (!result) return fail(res, 409, '设备已登记或不符合操作条件，请刷新并检查工测结果');
    if (action === 'disable' || action === 'rotate') relays.disconnect(id);
    if (action === 'release') relays.ownershipChanged(id);
    relays.notify(relays.find(id).owner, id, 'production');
    send(res, result, action === 'provision' ? 201 : 200);
  });

  function limited(req, res, next) {
    try {
      limiter.consume(`account:${req.user.id}`, 10);
      limiter.consume(`ip:${requestSource(req)}`, 40);
      const id = req.params.id ?? req.body.deviceId;
      if (typeof id === 'string' && deviceIdPattern.test(id)) limiter.consume(`device:${id}`, 15);
    } catch (error) {
      if (error.code !== 'RATE_LIMITED') return next(error);
      return fail(res, 429, '请求过于频繁，请稍后重试');
    }
    next();
  }

  const bind = db.transaction((id, code, owner, name) => {
    const row = relays.find(id);
    if (!row || row.owner || row.production_status !== 'ready' || row.uncertain) return false;
    const now = Date.now();
    const used = db.prepare(`UPDATE iot_bind_codes SET used_at=? WHERE device_id=? AND digest=? AND auth_version=?
      AND used_at IS NULL AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?)`)
      .run(now, id, hashCode(id, code), row.auth_version, now);
    if (!used.changes) return false;
    changeOwner.run(owner, name || id, id);
    return true;
  });
  router.post('/devices/bind', limited, (req, res) => {
    if (!configured) return fail(res, 503, '绑定服务未配置');
    const { deviceId, bindCode, name = '' } = req.body;
    if (typeof deviceId !== 'string' || !deviceIdPattern.test(deviceId) || typeof bindCode !== 'string' ||
        bindCode.length !== 26 || typeof name !== 'string' || name.trim().length > 64 ||
        !bind.immediate(deviceId, bindCode.toUpperCase(), req.user.id, name.trim())) {
      return fail(res, 409, '设备或绑定码无效、已使用或已过期');
    }
    relays.ownershipChanged(deviceId);
    relays.notify(req.user.id, deviceId, 'created');
    send(res, null);
  });
  router.param('id', (req, res, next, id) => {
    const row = relays.find(id);
    if (row?.owner !== req.user.id) return fail(res, 404, '设备不存在');
    req.device = row;
    next();
  });
  router.get('/devices/:id', (req, res) => send(res, relays.describe(req.device)));
  router.patch('/devices/:id', (req, res) => {
    if (!validName(req.body.name)) return fail(res, 400, '请输入 1–64 字名称');
    rename.run(req.body.name.trim(), req.device.id);
    relays.notify(req.user.id, req.device.id, 'renamed');
    send(res, null);
  });
  function remember(map, key, value) {
    map.set(key, value);
    setTimeout(() => map.delete(key), 180000).unref();
  }
  const context = req => JSON.stringify([req.authSessionId, req.device.id, req.device.auth_version]);
  router.post('/devices/:id/reauth', limited, async (req, res) => {
    try {
      const tx = await oidcService.buildAuthorizationTransaction({ returnTo: '/' });
      const url = new URL(tx.authorizationUrl);
      const state = `iot.${tx.state}`;
      url.searchParams.set('state', state);
      url.searchParams.set('prompt', 'login');
      url.searchParams.set('max_age', '0');
      remember(challenges, state, { ...tx, owner: req.user.id, context: context(req), after: Math.floor(Date.now()/1000) });
      send(res, { url: url.href });
    } catch {
      fail(res, 503, 'Pocket ID 重新验证不可用');
    }
  });
  async function reauthCallback(req, res, next) {
    const { state, code } = req.query;
    if (typeof state !== 'string' || !state.startsWith('iot.')) return next();
    res.set('Cache-Control', 'no-store').type('text');
    const tx = challenges.get(state);
    challenges.delete(state);
    if (!tx || typeof code !== 'string') return res.status(400).send('验证已取消或过期');
    try {
      const identity = await oidcService.exchangeCodeAndVerify({ code, codeVerifier: tx.codeVerifier,
        expectedNonce: tx.nonce, authenticatedAfter: tx.after });
      const match = db.prepare('SELECT user_id FROM oidc_identities WHERE issuer=? AND subject=?').get(identity.issuer, identity.subject);
      if (match?.user_id !== tx.owner) return res.status(403).send('身份不匹配');
      const proof = randomBytes(16).toString('hex');
      remember(proofs, proof, tx.context);
      res.send(`请在原设备解绑窗口输入以下验证码（3 分钟有效），请勿分享：\n${proof}`);
    } catch {
      res.status(403).send('Pocket ID 重新验证失败，请确认支持 auth_time');
    }
  }
  router.post('/devices/:id/unbind', limited, (req, res) => {
    const { id, owner } = req.device;
    const { proof, password, transfer } = req.body;
    const hash = authRepo.findUserById(owner).password_hash;
    const valid = hash ? typeof password === 'string' && checkPassword(password, hash) : proofs.get(proof) === context(req);
    if (!valid) return fail(res, 403, '请重新验证当前账号');
    proofs.delete(proof);
    if (relays.pending(id) || req.device.uncertain) return fail(res, 409, '请先查询确认最终状态');
    if (transfer && (!configured || req.device.production_status !== 'ready')) return fail(res, 409, '当前无法生成转让码');
    const result = db.transaction(() => {
      changeOwner.run(null, null, id);
      invalidate.run(Date.now(), id);
      return transfer === true ? issue(id, true) : null;
    }).immediate();
    relays.ownershipChanged(id);
    relays.notify(owner, id, 'removed');
    send(res, result);
  });
  router.post('/devices/:id/commands', (req, res) => {
    const result = relays.send(req.device.id, req.body);
    if (result.error) return fail(res, result.code, result.error);
    if (result.status === 'pending') return send(res, result, 202, '已受理，等待设备回执');
    send(res, result, 200, '已返回指令记录');
  });

  return {
    router, reauthCallback, legacyList: [...access, deviceList],
    async open() {
      gateway = await createIotBroker(relays, activeSession);
      return gateway;
    },
    closeSession(sid) {
      const session = authRepo.getAuthSession(sid);
      if (!session || session.iot_revoked) return;
      const owner = session.user_id;
      revoke.run(owner);
      gateway?.revoke(owner);
    }
  };
}

module.exports = { createIot };
