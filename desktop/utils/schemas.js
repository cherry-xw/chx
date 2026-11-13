const net = require('net');
const { DesktopError } = require('./errors');

function assertPlainObject(value, label = '请求体') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new DesktopError(400, 'INVALID_INPUT', `${label}必须是 JSON 对象`);
  }
  return value;
}

function assertAllowedKeys(obj, allowedKeys, label = '请求体') {
  const body = assertPlainObject(obj, label);
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) {
      throw new DesktopError(400, 'INVALID_INPUT', `${label}包含未知字段: ${key}`, {
        details: { field: key }
      });
    }
  }
  return body;
}

function validateOpaqueId(value, fieldName, { allowEmpty = false } = {}) {
  if ((value === undefined || value === null || value === '') && allowEmpty) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new DesktopError(400, 'INVALID_INPUT', `${fieldName} 必须是字符串`, {
      details: { field: fieldName }
    });
  }
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > 128 || /[\0\r\n]/.test(trimmed)) {
    throw new DesktopError(400, 'INVALID_INPUT', `${fieldName} 长度需在 1-128 之间且不含控制字符`, {
      details: { field: fieldName }
    });
  }
  return trimmed;
}

function canonicalizeHost(rawHost) {
  if (typeof rawHost !== 'string') {
    throw new DesktopError(400, 'INVALID_INPUT', 'host 必须是字符串', {
      details: { field: 'host' }
    });
  }
  let host = rawHost.trim();
  if (!host || host.length > 255) {
    throw new DesktopError(400, 'INVALID_INPUT', 'host 不能为空且长度不超过 255', {
      details: { field: 'host' }
    });
  }
  if (
    host.includes('://') ||
    host.includes('/') ||
    host.includes('@') ||
    host.includes('?') ||
    host.includes('#') ||
    /\s/.test(host) ||
    /[\0-\x1f\x7f]/.test(host)
  ) {
    throw new DesktopError(400, 'INVALID_INPUT', 'host 不允许包含 URL 协议、路径、内嵌账号或空白字符', {
      details: { field: 'host' }
    });
  }
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  if (net.isIP(host)) {
    return host.toLowerCase();
  }
  // IDNA / hostname normalization via URL
  try {
    const parsed = new URL(`http://${host}`);
    if (!parsed.hostname || parsed.port || parsed.username || parsed.password) {
      throw new Error('invalid host');
    }
    return parsed.hostname.toLowerCase();
  } catch {
    throw new DesktopError(400, 'INVALID_INPUT', 'host 格式不合法', {
      details: { field: 'host' }
    });
  }
}

function validatePort(rawPort, defaultPort = 22) {
  if (rawPort === undefined || rawPort === null || rawPort === '') {
    return defaultPort;
  }
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new DesktopError(400, 'INVALID_INPUT', 'port 必须是 1-65535 的整数', {
      details: { field: 'port' }
    });
  }
  return port;
}

function validateUsername(rawUsername) {
  if (typeof rawUsername !== 'string') {
    throw new DesktopError(400, 'INVALID_INPUT', 'username 必须是字符串', {
      details: { field: 'username' }
    });
  }
  const username = rawUsername.trim();
  if (!username || username.length > 64 || /[\0-\x1f\x7f]/.test(username)) {
    throw new DesktopError(400, 'INVALID_INPUT', 'username 不能为空且不得包含控制字符', {
      details: { field: 'username' }
    });
  }
  return username;
}

function validateProfilePayload(body) {
  const data = assertAllowedKeys(body, ['label', 'host', 'port', 'username', 'rememberHostKey'], '连接档案');
  const host = canonicalizeHost(data.host);
  const port = validatePort(data.port, 22);
  const username = validateUsername(data.username);
  let label = typeof data.label === 'string' ? data.label.trim() : '';
  if (label.length > 80 || /[\0-\x1f\x7f]/.test(label)) {
    throw new DesktopError(400, 'INVALID_INPUT', 'label 长度不能超过 80 字符且不含控制字符', {
      details: { field: 'label' }
    });
  }
  if (!label) {
    label = `${username}@${host}`;
  }
  return { label, host, port, username, ...validateRememberHostKey(data) };
}

function validateRememberHostKey(data) {
  if (!Object.hasOwn(data, 'rememberHostKey')) return {};
  if (typeof data.rememberHostKey !== 'boolean') {
    throw new DesktopError(400, 'INVALID_INPUT', 'rememberHostKey 必须是布尔值', {
      details: { field: 'rememberHostKey' }
    });
  }
  return { rememberHostKey: data.rememberHostKey };
}

function validateAttemptPayload(body) {
  const data = assertAllowedKeys(
    body,
    ['profileId', 'host', 'port', 'username', 'rememberHostKey'],
    '连接请求'
  );
  const profileId = validateOpaqueId(data.profileId, 'profileId', { allowEmpty: true });
  const host = canonicalizeHost(data.host);
  const port = validatePort(data.port, 22);
  const username = validateUsername(data.username);
  return { profileId, host, port, username, ...validateRememberHostKey(data) };
}

function validateNonNegativeDecimalString(value, fieldName) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) {
    throw new DesktopError(400, 'INVALID_INPUT', `${fieldName} 必须是非负十进制字符串`, {
      details: { field: fieldName }
    });
  }
  return value;
}

function normalizePosixRemotePath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new DesktopError(400, 'INVALID_INPUT', 'path 不能为空', {
      details: { field: 'path' }
    });
  }
  if (rawPath.includes('\0')) {
    throw new DesktopError(400, 'INVALID_INPUT', 'path 不能包含 NUL 字符', {
      details: { field: 'path' }
    });
  }
  if (rawPath.includes('\uFFFD')) {
    throw new DesktopError(
      422,
      'UNSUPPORTED_ENCODING',
      '路径包含替换字符 U+FFFD，无法无损表示非 UTF-8 路径',
      { details: { field: 'path' } }
    );
  }
  const posix = require('path').posix;
  const trimmed = rawPath.trim();
  if (!trimmed.startsWith('/')) {
    throw new DesktopError(400, 'INVALID_INPUT', 'path 必须是绝对 POSIX 路径', {
      details: { field: 'path' }
    });
  }
  return posix.normalize(trimmed);
}

function validateUploadFileName(rawName) {
  if (typeof rawName !== 'string' || !rawName) {
    throw new DesktopError(400, 'INVALID_INPUT', 'name 不能为空', {
      details: { field: 'name' }
    });
  }
  if (
    rawName.includes('/') ||
    rawName.includes('\0') ||
    rawName === '.' ||
    rawName === '..' ||
    rawName.includes('\uFFFD') ||
    Buffer.byteLength(rawName, 'utf8') > 255
  ) {
    throw new DesktopError(400, 'INVALID_INPUT', '文件名不合法', {
      details: { field: 'name' }
    });
  }
  return rawName;
}

module.exports = {
  assertPlainObject,
  assertAllowedKeys,
  validateOpaqueId,
  canonicalizeHost,
  validatePort,
  validateUsername,
  validateProfilePayload,
  validateAttemptPayload,
  validateNonNegativeDecimalString,
  normalizePosixRemotePath,
  validateUploadFileName
};
