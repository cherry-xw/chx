const crypto = require('crypto');
const { DesktopError } = require('./errors');

const SENSITIVE_KEYS = new Set(['password', 'value', 'ticket', 'clientSecret']);

function canonicalizePayloadForHash(value, hmacSecret) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizePayloadForHash(item, hmacSecret));
  }
  const sortedKeys = Object.keys(value).sort();
  const result = {};
  for (const key of sortedKeys) {
    const v = value[key];
    if (SENSITIVE_KEYS.has(key) && typeof v === 'string') {
      result[key] = `__secret_hmac__:${crypto
        .createHmac('sha256', hmacSecret || 'desktop-idempotency-secret')
        .update(v, 'utf8')
        .digest('hex')}`;
    } else {
      result[key] = canonicalizePayloadForHash(v, hmacSecret);
    }
  }
  return result;
}

function computePayloadDigest(payload, hmacSecret) {
  const canonical = canonicalizePayloadForHash(payload, hmacSecret);
  const serialized = JSON.stringify(canonical);
  return crypto
    .createHmac('sha256', hmacSecret || 'desktop-idempotency-secret')
    .update(serialized, 'utf8')
    .digest('hex');
}

function buildIdempotencyScopeKey({
  siteSessionId,
  desktopId = '',
  method,
  routeKey,
  idempotencyKey
}) {
  return `${siteSessionId}:${desktopId || '-'}:${method.toUpperCase()}:${routeKey}:${idempotencyKey}`;
}

function extractIdempotencyKey(req, { required = false } = {}) {
  const raw = req.headers?.['idempotency-key'];
  if (raw === undefined || raw === null || raw === '') {
    if (required) {
      throw new DesktopError(400, 'INVALID_INPUT', '缺少 Idempotency-Key 请求头');
    }
    return null;
  }
  if (typeof raw !== 'string') {
    throw new DesktopError(400, 'INVALID_INPUT', 'Idempotency-Key 格式无效');
  }
  const trimmed = raw.trim();
  if (trimmed.length < 1 || trimmed.length > 128 || /[\0\r\n]/.test(trimmed)) {
    throw new DesktopError(400, 'INVALID_INPUT', 'Idempotency-Key 长度需在 1-128 之间');
  }
  return trimmed;
}

function createIdempotencyHelper({ desktopRepo, hmacSecret }) {
  function checkOrExecute({
    req,
    res,
    routeKey,
    desktopId = null,
    payloadForDigest,
    required = false
  }) {
    const idempotencyKey = extractIdempotencyKey(req, { required });
    if (!idempotencyKey) {
      return {
        replayed: false,
        commit() {}
      };
    }

    const auth = req.desktopAuth;
    const scopeKey = buildIdempotencyScopeKey({
      siteSessionId: auth.siteSessionId,
      desktopId,
      method: req.method,
      routeKey,
      idempotencyKey
    });
    const payloadDigest = computePayloadDigest(payloadForDigest, hmacSecret);
    const existing = desktopRepo.getIdempotencyRecord(scopeKey);
    if (existing) {
      if (existing.payload_digest !== payloadDigest) {
        throw new DesktopError(
          409,
          'IDEMPOTENCY_CONFLICT',
          '相同 Idempotency-Key 不能用于不同请求载荷'
        );
      }
      res.status(existing.http_status).json(existing.response);
      return {
        replayed: true,
        commit() {}
      };
    }

    // Persist a reservation before awaiting any side effect. A retry after a
    // disconnect/restart must not execute the same write a second time.
    desktopRepo.saveIdempotencyRecord({
      scopeKey, ownerUserId: auth.userId, siteSessionId: auth.siteSessionId,
      desktopId, method: req.method, routeKey, idempotencyKey, payloadDigest,
      httpStatus: 409,
      response: { status: false, msg: '原请求正在执行或结果未确认，请查询任务或读取现状；不得自动重发写操作',
        data: { code: 'IDEMPOTENCY_PENDING', retryable: false } }
    });
    return {
      replayed: false,
      commit(httpStatus, responseBody) {
        desktopRepo.saveIdempotencyRecord({
          scopeKey,
          ownerUserId: auth.userId,
          siteSessionId: auth.siteSessionId,
          desktopId,
          method: req.method,
          routeKey,
          idempotencyKey,
          payloadDigest,
          httpStatus,
          response: responseBody
        });
      }
    };
  }

  return {
    checkOrExecute,
    computePayloadDigest,
    extractIdempotencyKey
  };
}

module.exports = {
  createIdempotencyHelper,
  computePayloadDigest,
  extractIdempotencyKey
};
