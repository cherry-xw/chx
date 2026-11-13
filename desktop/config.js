const path = require('path');
const net = require('net');
const { parseProtectedEndpoints, controlPlaneProtection } = require('./ssh/targetPolicy');

function parsePositiveInt(value, fallback, name) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  const num = Number(value);
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw new Error(`Invalid configuration for ${name}: must be a positive integer`);
  }
  return num;
}

function ipToUint32(ip) {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    return null;
  }
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function parseTargetRule(rawRule) {
  const trimmed = String(rawRule || '').trim();
  if (!trimmed) return null;

  // Format: hostOrCidr[:port] or *[:port]
  let hostPart = trimmed;
  let portRule = null;

  // Check IPv6 bracket format [::1]:22
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx === -1) {
      throw new Error(`Invalid SSH_ALLOWED_TARGETS rule: ${trimmed}`);
    }
    hostPart = trimmed.slice(1, closeIdx).toLowerCase();
    const rest = trimmed.slice(closeIdx + 1);
    if (rest.startsWith(':')) {
      const p = Number(rest.slice(1));
      if (!Number.isInteger(p) || p < 1 || p > 65535) {
        throw new Error(`Invalid port in SSH_ALLOWED_TARGETS rule: ${trimmed}`);
      }
      portRule = p;
    } else if (rest) {
      throw new Error(`Invalid SSH_ALLOWED_TARGETS rule: ${trimmed}`);
    }
  } else {
    const lastColon = trimmed.lastIndexOf(':');
    const firstColon = trimmed.indexOf(':');
    if (lastColon !== -1 && lastColon === firstColon) {
      hostPart = trimmed.slice(0, lastColon).trim().toLowerCase();
      const portStr = trimmed.slice(lastColon + 1).trim();
      if (!portStr) throw new Error(`Invalid port in SSH_ALLOWED_TARGETS rule: ${trimmed}`);
      if (portStr !== '*') {
        const p = Number(portStr);
        if (!Number.isInteger(p) || p < 1 || p > 65535) {
          throw new Error(`Invalid port in SSH_ALLOWED_TARGETS rule: ${trimmed}`);
        }
        portRule = p;
      }
    } else {
      hostPart = trimmed.toLowerCase();
    }
  }

  if (hostPart.includes('/')) {
    if (hostPart.split('/').length !== 2) throw new Error(`Invalid CIDR in SSH_ALLOWED_TARGETS rule: ${trimmed}`);
    const [ipStr, prefixStr] = hostPart.split('/');
    const prefix = Number(prefixStr);
    const baseInt = ipToUint32(ipStr);
    if (!prefixStr || baseInt === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
      throw new Error(`Invalid CIDR in SSH_ALLOWED_TARGETS rule: ${trimmed}`);
    }
    const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
    return {
      raw: trimmed,
      kind: 'cidr4',
      baseInt: (baseInt & mask) >>> 0,
      mask,
      port: portRule
    };
  }

  if (!hostPart || (!net.isIP(hostPart) && hostPart !== '*' && !/^(\*\.)?[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(hostPart))) {
    throw new Error(`Invalid host in SSH_ALLOWED_TARGETS rule: ${trimmed}`);
  }

  return {
    raw: trimmed,
    kind: hostPart === '*' ? 'any' : net.isIP(hostPart) ? 'ip' : 'host',
    host: hostPart,
    port: portRule
  };
}

function parseAllowedTargets(raw) {
  if (Array.isArray(raw)) {
    return raw.map(parseTargetRule).filter(Boolean);
  }
  const str = String(raw || '').trim();
  if (!str) return [];
  return str
    .split(',')
    .map((item) => parseTargetRule(item))
    .filter(Boolean);
}

function matchTargetRule(rule, { host, resolvedAddress, port }) {
  if (rule.port !== null && rule.port !== Number(port)) {
    return false;
  }
  const normalizedHost = String(host || '').trim().toLowerCase();
  const normalizedAddr = resolvedAddress ? String(resolvedAddress).trim().toLowerCase() : '';

  if (rule.kind === 'any') {
    return true;
  }
  if (rule.kind === 'host') {
    if (rule.host.startsWith('*.')) {
      const suffix = rule.host.slice(1);
      return normalizedHost.endsWith(suffix) && normalizedHost.length > suffix.length;
    }
    return normalizedHost === rule.host;
  }
  if (rule.kind === 'ip') {
    return normalizedHost === rule.host || normalizedAddr === rule.host;
  }
  if (rule.kind === 'cidr4') {
    const candidateIp = net.isIPv4(normalizedAddr)
      ? normalizedAddr
      : net.isIPv4(normalizedHost)
        ? normalizedHost
        : null;
    if (!candidateIp) return false;
    const ipInt = ipToUint32(candidateIp);
    if (ipInt === null) return false;
    return (ipInt & rule.mask) >>> 0 === rule.baseInt;
  }
  return false;
}

function isTargetAllowed(allowedRules, { host, resolvedAddress, port }) {
  if (!Array.isArray(allowedRules) || allowedRules.length === 0) {
    return false;
  }
  return allowedRules.some((rule) => matchTargetRule(rule, { host, resolvedAddress, port }));
}

function resolveDesktopConfig(overrides, environment, local = false) {
  const sshTargetMode = String(overrides.sshTargetMode ?? environment.SSH_TARGET_MODE ?? 'allowlist');
  if (!['allowlist', 'public'].includes(sshTargetMode)) throw new Error('Invalid SSH_TARGET_MODE');
  const sshDeniedTargets = String(overrides.sshDeniedTargets ?? environment.SSH_DENIED_TARGETS ?? '').split(',').map((value) => value.trim()).filter(Boolean);
  if (sshDeniedTargets.some((value) => !net.isIP(value))) throw new Error('SSH_DENIED_TARGETS must contain IP addresses');
  if (sshTargetMode === 'public' && sshDeniedTargets.length) throw new Error('Migrate SSH_DENIED_TARGETS to SSH_PROTECTED_ENDPOINTS (IP:port); whole-host blocking is no longer supported');
  const sshProtectedEndpoints = parseProtectedEndpoints(overrides.sshProtectedEndpoints ?? environment.SSH_PROTECTED_ENDPOINTS ?? '');
  const bindHost = String(
    overrides.bindHost ?? environment.DESKTOP_BIND_HOST ?? '127.0.0.1'
  ).trim();
  const port = parsePositiveInt(
    overrides.port ?? environment.DESKTOP_PORT,
    4010,
    'DESKTOP_PORT'
  );
  const frontendOrigin = String(
    overrides.frontendOrigin ?? environment.FRONTEND_ORIGIN ?? 'http://localhost:5173'
  ).trim();
  const sqlitePath =
    overrides.sqlitePath ??
    environment.DESKTOP_SQLITE_PATH ??
    path.resolve(__dirname, '..', 'data', 'desktop.db');

  const authInternalBaseUrl = String(
    overrides.authInternalBaseUrl ??
      environment.AUTH_INTERNAL_BASE_URL ??
      (local ? '' : 'http://127.0.0.1:4000')
  )
    .trim()
    .replace(/\/+$/, '');
  const authInternalSecret = String(
    overrides.authInternalSecret ??
      environment.AUTH_INTERNAL_SECRET ??
      environment.DESKTOP_INTERNAL_SECRET ??
      ''
  ).trim();

  const sshAllowedTargetsRaw =
    overrides.sshAllowedTargets ??
    environment.SSH_ALLOWED_TARGETS ??
    '127.0.0.1,localhost,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16';
  const sshAllowedTargets = parseAllowedTargets(sshAllowedTargetsRaw);

  const sshConnectTimeoutMs = parsePositiveInt(
    overrides.sshConnectTimeoutMs ?? environment.SSH_CONNECT_TIMEOUT_MS,
    20000,
    'SSH_CONNECT_TIMEOUT_MS'
  );
  const sshConfirmTtlMs = parsePositiveInt(
    overrides.sshConfirmTtlMs ?? environment.SSH_CONFIRM_TTL_MS,
    120000,
    'SSH_CONFIRM_TTL_MS'
  );
  const sshKeepaliveIntervalMs = parsePositiveInt(
    overrides.sshKeepaliveIntervalMs ?? environment.SSH_KEEPALIVE_INTERVAL_MS,
    10000,
    'SSH_KEEPALIVE_INTERVAL_MS'
  );
  const sshKeepaliveMax = parsePositiveInt(
    overrides.sshKeepaliveMax ?? environment.SSH_KEEPALIVE_MAX,
    3,
    'SSH_KEEPALIVE_MAX'
  );

  const maxDesktopsPerUser = parsePositiveInt(
    overrides.maxDesktopsPerUser ?? environment.MAX_DESKTOPS_PER_USER,
    4,
    'MAX_DESKTOPS_PER_USER'
  );
  const maxTerminalsPerConnection = parsePositiveInt(
    overrides.maxTerminalsPerConnection ?? environment.MAX_TERMINALS_PER_CONNECTION,
    4,
    'MAX_TERMINALS_PER_CONNECTION'
  );
  const maxConnectionsGlobal = parsePositiveInt(
    overrides.maxConnectionsGlobal ?? environment.MAX_CONNECTIONS_GLOBAL,
    32,
    'MAX_CONNECTIONS_GLOBAL'
  );

  const wsTicketTtlMs = parsePositiveInt(
    overrides.wsTicketTtlMs ?? environment.WS_TICKET_TTL_MS,
    30000,
    'WS_TICKET_TTL_MS'
  );
  const wsAuthTimeoutMs = parsePositiveInt(
    overrides.wsAuthTimeoutMs ?? environment.WS_AUTH_TIMEOUT_MS,
    5000,
    'WS_AUTH_TIMEOUT_MS'
  );
  const wsHeartbeatMs = parsePositiveInt(
    overrides.wsHeartbeatMs ?? environment.WS_HEARTBEAT_MS,
    15000,
    'WS_HEARTBEAT_MS'
  );
  const wsDeadMs = parsePositiveInt(
    overrides.wsDeadMs ?? environment.WS_DEAD_MS,
    45000,
    'WS_DEAD_MS'
  );
  const desktopDetachedTtlMs = parsePositiveInt(
    overrides.desktopDetachedTtlMs ?? environment.DESKTOP_DETACHED_TTL_MS,
    1800000,
    'DESKTOP_DETACHED_TTL_MS'
  );
  const maxWsMessageBytes = parsePositiveInt(
    overrides.maxWsMessageBytes ?? environment.MAX_WS_MESSAGE_BYTES,
    262144,
    'MAX_WS_MESSAGE_BYTES'
  );

  const maxControlJsonBytes = parsePositiveInt(
    overrides.maxControlJsonBytes ?? environment.MAX_CONTROL_JSON_BYTES,
    65536,
    'MAX_CONTROL_JSON_BYTES'
  );
  const maxEditorJsonBytes = parsePositiveInt(
    overrides.maxEditorJsonBytes ?? environment.MAX_EDITOR_JSON_BYTES,
    16777216,
    'MAX_EDITOR_JSON_BYTES'
  );

  const terminalOutputHighBytes = parsePositiveInt(
    overrides.terminalOutputHighBytes ?? environment.TERMINAL_OUTPUT_HIGH_BYTES,
    1048576,
    'TERMINAL_OUTPUT_HIGH_BYTES'
  );
  const terminalOutputLowBytes = parsePositiveInt(
    overrides.terminalOutputLowBytes ?? environment.TERMINAL_OUTPUT_LOW_BYTES,
    262144,
    'TERMINAL_OUTPUT_LOW_BYTES'
  );
  const terminalOutputHardBytes = parsePositiveInt(
    overrides.terminalOutputHardBytes ?? environment.TERMINAL_OUTPUT_HARD_BYTES,
    2097152,
    'TERMINAL_OUTPUT_HARD_BYTES'
  );
  const terminalInputQueueBytes = parsePositiveInt(
    overrides.terminalInputQueueBytes ?? environment.TERMINAL_INPUT_QUEUE_BYTES,
    65536,
    'TERMINAL_INPUT_QUEUE_BYTES'
  );
  const scrollbackLines = parsePositiveInt(
    overrides.scrollbackLines ?? environment.SCROLLBACK_LINES,
    5000,
    'SCROLLBACK_LINES'
  );

  if (
    terminalOutputLowBytes >= terminalOutputHighBytes ||
    terminalOutputHighBytes > terminalOutputHardBytes
  ) {
    throw new Error(
      'Invalid terminal backpressure watermarks: require LOW < HIGH <= HARD'
    );
  }

  const maxTransferBytes = parsePositiveInt(
    overrides.maxTransferBytes ?? environment.MAX_TRANSFER_BYTES,
    1073741824,
    'MAX_TRANSFER_BYTES'
  );
  const activeTransfersPerConnection = parsePositiveInt(
    overrides.activeTransfersPerConnection ?? environment.ACTIVE_TRANSFERS,
    2,
    'ACTIVE_TRANSFERS'
  );
  const transferChunkBytes = parsePositiveInt(
    overrides.transferChunkBytes ?? environment.TRANSFER_CHUNK_BYTES,
    1048576,
    'TRANSFER_CHUNK_BYTES'
  );
  const transferIdleMs = parsePositiveInt(
    overrides.transferIdleMs ?? environment.TRANSFER_IDLE_MS,
    60000,
    'TRANSFER_IDLE_MS'
  );
  const downloadTicketTtlMs = parsePositiveInt(
    overrides.downloadTicketTtlMs ?? environment.DOWNLOAD_TICKET_TTL_MS,
    60000,
    'DOWNLOAD_TICKET_TTL_MS'
  );

  const maxTextBytes = parsePositiveInt(
    overrides.maxTextBytes ?? environment.MAX_TEXT_BYTES,
    2097152,
    'MAX_TEXT_BYTES'
  );
  const maxImageBytes = parsePositiveInt(
    overrides.maxImageBytes ?? environment.MAX_IMAGE_BYTES,
    20971520,
    'MAX_IMAGE_BYTES'
  );
  const maxImagePixels = parsePositiveInt(
    overrides.maxImagePixels ?? environment.MAX_IMAGE_PIXELS,
    40000000,
    'MAX_IMAGE_PIXELS'
  );
  const maxDirectoryEntries = parsePositiveInt(
    overrides.maxDirectoryEntries ?? environment.MAX_DIRECTORY_ENTRIES,
    10000,
    'MAX_DIRECTORY_ENTRIES'
  );
  const directoryPageSize = parsePositiveInt(
    overrides.directoryPageSize ?? environment.DIRECTORY_PAGE_SIZE,
    200,
    'DIRECTORY_PAGE_SIZE'
  );
  const directorySnapshotTtlMs = parsePositiveInt(
    overrides.directorySnapshotTtlMs ?? environment.DIRECTORY_SNAPSHOT_TTL_MS,
    5 * 60 * 1000,
    'DIRECTORY_SNAPSHOT_TTL_MS'
  );

  const readTimeoutMs = parsePositiveInt(
    overrides.readTimeoutMs ?? environment.READ_TIMEOUT_MS,
    15000,
    'READ_TIMEOUT_MS'
  );
  const pairTimeoutMs = parsePositiveInt(
    overrides.pairTimeoutMs ?? environment.PAIR_TIMEOUT_MS,
    120000,
    'PAIR_TIMEOUT_MS'
  );
  const networkRollbackSeconds = parsePositiveInt(
    overrides.networkRollbackSeconds ?? environment.NETWORK_ROLLBACK_SECONDS,
    120,
    'NETWORK_ROLLBACK_SECONDS'
  );
  const taskRetentionMs = parsePositiveInt(
    overrides.taskRetentionMs ?? environment.TASK_RETENTION_MS,
    86400000,
    'TASK_RETENTION_MS'
  );

  const helperExecCommand = String(
    overrides.helperExecCommand ??
      environment.DESKTOP_HELPER_COMMAND ??
      '/usr/lib/chery-desktop/helper/desktop-helper stdio'
  ).trim();

  const allowedOrigins = Array.from(
    new Set([frontendOrigin].filter(Boolean))
  );
  if (port > 65535) throw new Error('DESKTOP_PORT must be in 1-65535');
  if (wsDeadMs <= wsHeartbeatMs) throw new Error('WS_DEAD_MS must exceed WS_HEARTBEAT_MS');
  if (networkRollbackSeconds < 15 || networkRollbackSeconds > 600) throw new Error('NETWORK_ROLLBACK_SECONDS must be in 15-600');
  if (transferChunkBytes > 16 * 1024 * 1024) throw new Error('TRANSFER_CHUNK_BYTES exceeds the 16MiB safety ceiling');
  for (const [label, raw, originOnly] of [['FRONTEND_ORIGIN', frontendOrigin, true], ['AUTH_INTERNAL_BASE_URL', authInternalBaseUrl, false]]) {
    if (local) continue;
    let url;
    try { url = new URL(raw); } catch { throw new Error(`Invalid ${label} URL`); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error(`Invalid ${label}: expected an HTTP(S) origin without credentials`);
    if (originOnly && url.origin !== raw) throw new Error('FRONTEND_ORIGIN must be an exact origin without a trailing slash');
  }

  const limits = {
    maxDesktopsPerUser,
    maxTerminalsPerConnection,
    maxConnectionsGlobal,
    maxWsMessageBytes,
    maxControlJsonBytes,
    maxEditorJsonBytes,
    terminalOutputHighBytes,
    terminalOutputLowBytes,
    terminalOutputHardBytes,
    terminalInputQueueBytes,
    scrollbackLines,
    maxTransferBytes: String(maxTransferBytes),
    activeTransfersPerConnection,
    transferChunkBytes,
    transferIdleMs,
    maxTextBytes,
    maxImageBytes,
    maxImagePixels,
    maxDirectoryEntries,
    directoryPageSize,
    readTimeoutMs,
    pairTimeoutMs,
    networkRollbackSeconds
  };

  return {
    prefix: '/api/desktop',
    wsPath: '/api/desktop/ws',
    bindHost,
    port,
    frontendOrigin,
    allowedOrigins,
    sqlitePath,
    authInternalBaseUrl,
    authInternalSecret,
    sshAllowedTargets,
    sshTargetMode,
    sshDeniedTargets,
    sshProtectedEndpoints,
    sshConnectTimeoutMs,
    sshConfirmTtlMs,
    sshKeepaliveIntervalMs,
    sshKeepaliveMax,
    maxDesktopsPerUser,
    maxTerminalsPerConnection,
    maxConnectionsGlobal,
    wsTicketTtlMs,
    wsAuthTimeoutMs,
    wsHeartbeatMs,
    wsDeadMs,
    desktopDetachedTtlMs,
    maxWsMessageBytes,
    maxControlJsonBytes,
    maxEditorJsonBytes,
    terminalOutputHighBytes,
    terminalOutputLowBytes,
    terminalOutputHardBytes,
    terminalInputQueueBytes,
    scrollbackLines,
    maxTransferBytes,
    activeTransfersPerConnection,
    transferChunkBytes,
    transferIdleMs,
    downloadTicketTtlMs,
    maxTextBytes,
    maxImageBytes,
    maxImagePixels,
    maxDirectoryEntries,
    directoryPageSize,
    directorySnapshotTtlMs,
    readTimeoutMs,
    pairTimeoutMs,
    networkRollbackSeconds,
    taskRetentionMs,
    helperExecCommand,
    limits
    ,explicitDeploymentConfig: ['DESKTOP_PORT', 'FRONTEND_ORIGIN', 'AUTH_INTERNAL_BASE_URL', 'SSH_ALLOWED_TARGETS'].every((name, index) => {
      const key = ['port', 'frontendOrigin', 'authInternalBaseUrl', 'sshAllowedTargets'][index];
      return overrides[key] !== undefined || Boolean(environment[name]);
    })
  };
}

function loadDesktopConfig(overrides = {}, environment = process.env) {
  return resolveDesktopConfig(overrides, environment);
}

function createLocalDesktopConfig(overrides = {}) {
  const mode = overrides.mode ?? 'extension';
  if (!['extension', 'web', 'combined'].includes(mode)) throw new Error('Invalid local core mode');
  if (mode === 'web' ? overrides.frontendOrigin !== `http://127.0.0.1:${overrides.port}` :
      (typeof overrides.frontendOrigin !== 'string' || !/^chrome-extension:\/\/[a-p]{32}$/.test(overrides.frontendOrigin))) {
    throw new Error('Local configuration requires an exact origin for its mode');
  }
  if (typeof overrides.sqlitePath !== 'string' || !path.isAbsolute(overrides.sqlitePath)) {
    throw new Error('Local configuration requires an absolute SQLite path');
  }
  if (overrides.authInternalBaseUrl || overrides.authInternalSecret) throw new Error('Local configuration must not contain cloud credentials');
  const config = resolveDesktopConfig({ ...overrides, bindHost: '127.0.0.1', sshTargetMode: 'public',
    authInternalBaseUrl: '', authInternalSecret: '', sshAllowedTargets: '', maxDesktopsPerUser: 4 }, {}, true);
  config.explicitDeploymentConfig = false;
  return config;
}

function assertProductionReadyConfig(config) {
  if (!config.authInternalBaseUrl || !config.authInternalSecret) {
    throw new Error(
      'Desktop server requires AUTH_INTERNAL_BASE_URL and AUTH_INTERNAL_SECRET'
    );
  }
  if (!config.explicitDeploymentConfig) throw new Error('Deployment requires explicit DESKTOP_PORT, FRONTEND_ORIGIN, AUTH_INTERNAL_BASE_URL and SSH_ALLOWED_TARGETS');
  if (typeof config.sqlitePath !== 'string' || !path.isAbsolute(config.sqlitePath)) throw new Error('DESKTOP_SQLITE_PATH must be an absolute path');
  if (Buffer.byteLength(config.authInternalSecret, 'utf8') < 32 || /replace-with|change-in-prod|your-.*secret/i.test(config.authInternalSecret)) throw new Error('AUTH_INTERNAL_SECRET must be a non-placeholder secret of at least 32 bytes');
  if (!Array.isArray(config.sshAllowedTargets) || config.sshAllowedTargets.length === 0) {
    throw new Error('Desktop server requires non-empty SSH_ALLOWED_TARGETS');
  }
  if (config.sshTargetMode === 'public') {
    if (!config.sshProtectedEndpoints.length) throw new Error('Public mode requires explicit SSH_PROTECTED_ENDPOINTS control-plane endpoints');
    controlPlaneProtection(config);
  }
}

module.exports = {
  loadDesktopConfig,
  createLocalDesktopConfig,
  assertProductionReadyConfig,
  parseAllowedTargets,
  isTargetAllowed
};
