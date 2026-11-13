const net = require('node:net');
const os = require('node:os');
const dns = require('node:dns').promises;
const { DesktopError } = require('../utils/errors');

// Exact metadata services, not private/link-local/tunnel address categories.
const METADATA_ADDRESSES = ['169.254.169.254', '169.254.170.2', '169.254.170.23',
  '100.100.100.200', 'fd00:ec2::254', 'fd20:ce::254'];
function addressKey(address) {
  if (net.isIPv4(address)) return address;
  if (!net.isIPv6(address)) return '';
  const [ip, scope] = address.split('%');
  if (scope !== undefined && !/^[a-zA-Z0-9_.-]+$/.test(scope)) return '';
  const normalized = new URL(`http://[${ip}]`).hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(normalized);
  if (mapped) {
    const hi = parseInt(mapped[1], 16), lo = parseInt(mapped[2], 16);
    return [hi >>> 8, hi & 255, lo >>> 8, lo & 255].join('.');
  }
  return normalized + (scope ? `%${scope}` : '');
}

function parseProtectedEndpoints(raw = '') {
  const entries = Array.isArray(raw) ? raw : String(raw).split(',');
  return entries.filter((value) => String(value).trim()).map((value) => {
    const match = /^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/.exec(String(value).trim());
    const address = match && addressKey(match[1] || match[2]);
    const port = Number(match?.[3]);
    if (!address || address.includes('%') || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('SSH_PROTECTED_ENDPOINTS requires IP:port or [IPv6]:port entries');
    }
    return { address, port };
  });
}

function isLoopback(address) {
  return address === '::1' || (net.isIPv4(address) && address.startsWith('127.'));
}

function localControlPlaneProtection(config, interfaces = os.networkInterfaces()) {
  const localAddresses = new Set(['0.0.0.0', '::', '::1', '127.0.0.1']);
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries || []) localAddresses.add(addressKey(entry.address).split('%')[0]);
  }
  const endpoints = [...(config.sshProtectedEndpoints || [])];
  for (const address of localAddresses) if (address) endpoints.push({ address, port: config.port });
  return { endpoints, localPorts: [config.port] };
}

function controlPlaneProtection(config, interfaces = os.networkInterfaces()) {
  const local = localControlPlaneProtection(config, interfaces);
  const localAddresses = new Set(local.endpoints.map((endpoint) => endpoint.address));
  const auth = new URL(config.authInternalBaseUrl);
  const authAddress = addressKey(auth.hostname.replace(/^\[|\]$/g, ''));
  if (!authAddress) throw new Error('Public mode requires a fixed IP authentication endpoint');
  const authPort = Number(auth.port || (auth.protocol === 'https:' ? 443 : 80));
  const endpoints = [...(config.sshProtectedEndpoints || []), { address: authAddress, port: authPort }];
  // A wildcard/local listener can be reached through any local interface/loopback alias.
  const localPorts = new Set([config.port]);
  if (localAddresses.has(authAddress) || isLoopback(authAddress)) localPorts.add(authPort);
  for (const address of localAddresses) {
    if (address) for (const port of localPorts) endpoints.push({ address, port });
  }
  return { endpoints, localPorts: [...localPorts] };
}

function nat64Alias(address) {
  return net.isIPv4(address) ? addressKey(`64:ff9b::${address}`) : null;
}

function protectedAddressKeys(address) {
  const key = addressKey(address).split('%')[0];
  const keys = [key];
  // RFC 6052 well-known /96 prefix; keep the real address for socket pinning.
  if (key.startsWith('64:ff9b::')) {
    const words = key.slice('64:ff9b::'.length).split(':');
    if (words.length <= 2) {
      const hi = words.length === 2 ? parseInt(words[0] || '0', 16) : 0;
      const lo = parseInt(words.at(-1) || '0', 16);
      keys.push([hi >>> 8, hi & 255, lo >>> 8, lo & 255].join('.'));
    }
  }
  return keys;
}

function createPublicTargetPolicy({ endpoints = [], localPorts = [], lookup = (host) => dns.lookup(host, { all: true }) } = {}) {
  const metadata = new Set(METADATA_ADDRESSES.map(addressKey));
  const protectedTargets = new Set(endpoints.map(({ address, port }) => `${addressKey(address)}|${port}`));
  function isAllowed(address, port) {
    if (!addressKey(address) || !Number.isInteger(port) || port < 1 || port > 65535) return false;
    return protectedAddressKeys(address).every((key) => !metadata.has(key) &&
      !protectedTargets.has(`${key}|${port}`) && !(localPorts.includes(port) &&
        (isLoopback(key) || Object.values(os.networkInterfaces()).some((entries) =>
          entries?.some((entry) => addressKey(entry.address).split('%')[0] === key)))));
  }
  function assertAllowed(address, port) {
    if (!isAllowed(address, port)) throw new DesktopError(403, 'TARGET_NOT_ALLOWED', '目标为受保护的本站控制面端点或云元数据地址，不能用作SSH目标');
  }
  async function resolve(host, port) {
    let records;
    try { records = net.isIP(host) ? [{ address: host }] : await lookup(host); }
    catch { throw new DesktopError(422, 'DNS_RESOLUTION_FAILED', '无法解析目标主机'); }
    if (!Array.isArray(records)) records = [typeof records === 'string' ? { address: records } : records];
    if (!records.length || records.length > 64) throw new DesktopError(422, 'DNS_RESOLUTION_FAILED', '目标解析结果无效');
    for (const record of records) assertAllowed(record?.address, port);
    return records[0].address;
  }
  return { resolve, assertAllowed, isAllowed };
}
module.exports = { createPublicTargetPolicy, addressKey, parseProtectedEndpoints, controlPlaneProtection, localControlPlaneProtection, METADATA_ADDRESSES, nat64Alias };
