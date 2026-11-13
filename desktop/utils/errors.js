const { nanoid } = require('nanoid');

class DesktopError extends Error {
  constructor(status, code, msg, { retryable = false, details = undefined } = {}) {
    super(msg);
    this.name = 'DesktopError';
    this.status = status;
    this.code = code;
    this.retryable = Boolean(retryable);
    this.details = details;
  }
}

function getRequestId(req) {
  if (req && req.desktopRequestId) {
    return req.desktopRequestId;
  }
  const incoming = req?.headers?.['x-request-id'];
  const id =
    typeof incoming === 'string' && incoming.trim().length > 0 && incoming.trim().length <= 64
      ? incoming.trim()
      : `req_${nanoid(12)}`;
  if (req) {
    req.desktopRequestId = id;
  }
  return id;
}

function sendOk(res, data, msg = 'ok', httpStatus = 200) {
  return res.status(httpStatus).json({
    status: true,
    msg,
    data
  });
}

function sendError(req, res, err) {
  const requestId = getRequestId(req);
  if (err instanceof DesktopError) {
    const payload = {
      code: err.code,
      requestId,
      retryable: err.retryable
    };
    if (err.details !== undefined) {
      payload.details = err.details;
    }
    return res.status(err.status).json({
      status: false,
      msg: err.message,
      data: payload
    });
  }

  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({
      status: false,
      msg: '请求体超过大小限制',
      data: {
        code: 'LIMIT_EXCEEDED',
        requestId,
        retryable: false
      }
    });
  }

  if (err instanceof SyntaxError && 'body' in err) {
    return res.status(400).json({
      status: false,
      msg: '请求 JSON 格式无效',
      data: {
        code: 'INVALID_INPUT',
        requestId,
        retryable: false
      }
    });
  }

  const status = Number.isInteger(err?.status) ? err.status : 500;
  return res.status(status).json({
    status: false,
    msg: err?.message || '桌面服务内部错误',
    data: {
      code: err?.code || 'INTERNAL_ERROR',
      requestId,
      retryable: false
    }
  });
}

module.exports = {
  DesktopError,
  getRequestId,
  sendOk,
  sendError
};
