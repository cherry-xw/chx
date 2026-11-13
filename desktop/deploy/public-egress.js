#!/usr/bin/env node
const fs = require('node:fs');
const net = require('node:net');
const { spawnSync } = require('node:child_process');
const { loadDesktopConfig, assertProductionReadyConfig } = require('../config');
const { controlPlaneProtection, METADATA_ADDRESSES, nat64Alias } = require('../ssh/targetPolicy');

function runNft(args, options = {}, execute = spawnSync) {
  // The restricted desktop PATH deliberately omits administrator directories.
  const result = execute('/usr/sbin/nft', args, { ...options, encoding: 'utf8' });
  if (result.error) throw new Error(`Cannot execute nft: ${result.error.message}`);
  return result;
}

function buildEgressRules({ uid, protection, dnsAddresses, authUrl, replace = false }) {
  if (!Number.isSafeInteger(uid) || uid < 1 || !dnsAddresses.length ||
      dnsAddresses.some((ip) => !net.isIP(ip) || ip.includes('%')) || !protection?.endpoints?.length ||
      protection.endpoints.some(({ address, port }) => !net.isIP(address) || address.includes('%') || !Number.isInteger(port) || port < 1 || port > 65535) ||
      !protection.localPorts?.length || protection.localPorts.some((port) => !Number.isInteger(port) || port < 1 || port > 65535)) throw new Error('Invalid fixed egress configuration');
  const auth = new URL(authUrl);
  const authIp = auth.hostname.replace(/^\[|\]$/g, '');
  if (!net.isIP(authIp)) throw new Error('Public egress requires a fixed IP authentication endpoint');
  const authPort = Number(auth.port || (auth.protocol === 'https:' ? 443 : 80));
  const lines = [
    ...(replace ? ['delete table inet chery_desktop'] : []),
    'table inet chery_desktop {',
    'chain output { type filter hook output priority -5; policy accept;',
    `meta skuid ${uid} jump restricted`,
    '}',
    'chain restricted {',
    'ct direction reply counter accept'
  ];
  for (const address of METADATA_ADDRESSES.flatMap((ip) => [ip, ...(nat64Alias(ip) ? [nat64Alias(ip)] : [])])) {
    lines.push(`${net.isIPv4(address) ? 'ip' : 'ip6'} daddr ${address} counter reject`);
  }
  // This fixed service-to-service exception is NOT user-selectable: the
  // application rejects SSH input targeting it before creating a client.
  lines.push(`${net.isIPv4(authIp) ? 'ip' : 'ip6'} daddr ${authIp} tcp dport ${authPort} counter accept`);
  for (const address of dnsAddresses) {
    const family = net.isIPv4(address) ? 'ip' : 'ip6';
    lines.push(`${family} daddr ${address} udp dport 53 counter accept`, `${family} daddr ${address} tcp dport 53 counter accept`);
  }
  const localPorts = [...new Set(protection.localPorts)].join(', ');
  lines.push(`fib daddr type local tcp dport { ${localPorts} } counter reject`,
    `ip daddr 127.0.0.0/8 tcp dport { ${localPorts} } counter reject`,
    `ip6 daddr 64:ff9b::7f00:0/104 tcp dport { ${localPorts} } counter reject`);
  const endpoints = new Set();
  for (const { address, port } of protection.endpoints) {
    for (const ip of [address, ...(nat64Alias(address) ? [nat64Alias(address)] : [])]) {
      endpoints.add(`${net.isIPv4(ip) ? 'ip' : 'ip6'} daddr ${ip} tcp dport ${port} counter reject`);
    }
  }
  lines.push(...endpoints, 'meta l4proto tcp counter accept',
    'counter reject', '}', '}');
  return lines.join('\n') + '\n';
}

function main() {
  const action = process.argv[2];
  if (!['--check', '--apply'].includes(action)) throw new Error('Usage: public-egress.js --check|--apply (explicit administrator authorization required)');
  if (process.getuid() !== 0) throw new Error('Run as administrator; this modifies only the dedicated desktop UID output chain');
  if (process.env.DESKTOP_ENV_FILE) process.loadEnvFile(process.env.DESKTOP_ENV_FILE);
  const config = loadDesktopConfig();
  assertProductionReadyConfig(config);
  const id = spawnSync('id', ['-u', 'chery-desktop'], { encoding: 'utf8' });
  if (id.status !== 0) throw new Error('Dedicated chery-desktop user is required');
  const dnsAddresses = fs.readFileSync('/etc/resolv.conf', 'utf8').split('\n').flatMap((line) => /^\s*nameserver\s+([^\s#]+)/.exec(line)?.slice(1) || []);
  const exists = runNft(['list', 'table', 'inet', 'chery_desktop'], { stdio: 'ignore' }).status === 0;
  const input = buildEgressRules({ uid: Number(id.stdout.trim()), protection: controlPlaneProtection(config),
    dnsAddresses, authUrl: config.authInternalBaseUrl, replace: exists });
  const check = runNft(['-c', '-f', '-'], { input });
  if (check.status !== 0) throw new Error(`nft preflight failed: ${check.stderr.trim()}`);
  if (action === '--apply') {
    const apply = runNft(['-f', '-'], { input });
    if (apply.status !== 0) throw new Error(`nft apply failed: ${apply.stderr.trim()}`);
  }
  console.log(JSON.stringify({ valid: true, applied: action === '--apply', uid: Number(id.stdout.trim()), table: 'inet chery_desktop', protectedEndpoints: config.sshProtectedEndpoints.length }));
}
if (require.main === module) {
  try { main(); } catch (err) { console.error(err.message); process.exitCode = 1; }
}
module.exports = { buildEgressRules, runNft };
