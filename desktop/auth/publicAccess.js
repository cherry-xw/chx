const crypto = require('node:crypto');
const net = require('node:net');
const { DesktopError } = require('../utils/errors');

function createRateLimiter({ now = Date.now, capacity = 4096 } = {}) {
  const counters = new Map();
  function consume(key, limit, windowMs = 60000) {
    const time = now();
    for (const [id, entry] of counters) if (entry.until <= time) counters.delete(id);
    let entry = counters.get(key);
    if (!entry) {
      if (counters.size >= capacity) throw new DesktopError(429, 'RATE_LIMITED', '服务繁忙，请稍后重试');
      entry = { count: 0, until: time + windowMs };
      counters.set(key, entry);
    }
    if (entry.count >= limit) throw new DesktopError(429, 'RATE_LIMITED', '请求过于频繁，请稍后重试', {
      details: { retryAfterSeconds: Math.max(1, Math.ceil((entry.until - time) / 1000)) }
    });
    entry.count++;
  }
  return { consume };
}

function requestSource(req) {
  const remote = req.socket?.remoteAddress || '';
  const forwarded = req.headers['x-real-ip'];
  // Only the local reverse proxy may supply the single, overwritten source IP.
  let address = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote) &&
    typeof forwarded === 'string' && net.isIP(forwarded) ? forwarded : remote;
  if (net.isIPv6(address)) {
    try { address = new URL(`http://[${address}]`).hostname.slice(1, -1); }
    catch { return 'unknown'; }
    const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(address);
    if (mapped) {
      const hi = parseInt(mapped[1], 16), lo = parseInt(mapped[2], 16);
      return [hi >>> 8, hi & 255, lo >>> 8, lo & 255].join('.');
    }
  }
  if (net.isIPv6(address) && !address.startsWith('::ffff:')) {
    const expanded = new URL(`http://[${address}]`).hostname.slice(1, -1);
    const [left, right = ''] = expanded.split('::');
    const head = left ? left.split(':') : [];
    const tail = right ? right.split(':') : [];
    return [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail].slice(0, 4).join(':') + '::/64';
  }
  return address.replace(/^::ffff:/, '') || 'unknown';
}

function createGuestSessions({ ttlMs = 8 * 3600000, now = Date.now, onRevoke = () => {} } = {}) {
  const sessions = new Map();
  const digest = (token) => crypto.createHash('sha256').update(token).digest('hex');
  function prune() {
    for (const [key, session] of sessions) if (session.expiresAt <= now()) {
      sessions.delete(key); onRevoke(session);
    }
  }
  function evict(key) {
    const session = sessions.get(key);
    if (!session) return false;
    sessions.delete(key); onRevoke(session);
    return true;
  }
  function oldestKeyOf(source) {
    for (const [key, session] of sessions) if (session.source === source) return key;
    return null;
  }
  function issue(source) {
    prune();
    // Replacement instead of rejection: guests who close the browser without
    // revoking leave sessions behind until the TTL elapses, so an inactive
    // oldest session of the same source (or globally) makes room first.
    if (sessions.size >= 512) {
      const oldest = sessions.keys().next();
      if (!oldest.done) evict(oldest.value);
    }
    if ([...sessions.values()].filter((item) => item.source === source).length >= 8) {
      const oldest = oldestKeyOf(source);
      if (oldest !== null) evict(oldest);
    }
    if (sessions.size >= 512 || [...sessions.values()].filter((item) => item.source === source).length >= 8) {
      throw new DesktopError(429, 'LIMIT_EXCEEDED', '访客会话数量已达上限，请稍后重试');
    }
    const token = crypto.randomBytes(32).toString('base64url');
    const id = crypto.randomBytes(16).toString('hex');
    const expiresAt = now() + ttlMs;
    sessions.set(digest(token), { userId: `guest:${id}`, siteSessionId: `guest-session:${id}`, source,
      accessExpiresAt: expiresAt, sessionExpiresAt: expiresAt, expiresAt, authMode: 'guest' });
    return { token, expiresAt };
  }
  function introspect(authorization, expectedSessionId) {
    prune();
    const match = /^Guest ([A-Za-z0-9_-]{43})$/.exec(authorization || '');
    const session = match && sessions.get(digest(match[1]));
    if (!session || (expectedSessionId && session.siteSessionId !== expectedSessionId)) {
      throw new DesktopError(401, 'GUEST_SESSION_EXPIRED', '访客会话已失效，请重新连接');
    }
    return { ...session };
  }
  function revoke(authorization) {
    const session = introspect(authorization);
    sessions.delete(digest(authorization.slice(6)));
    onRevoke(session);
  }
  return { issue, introspect, revoke, prune };
}

module.exports = { createRateLimiter, requestSource, createGuestSessions };
