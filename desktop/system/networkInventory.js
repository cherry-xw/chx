'use strict';

const { isIP } = require('node:net');

const MAX_NETWORK_BYTES = 1024 * 1024;
const inflight = new WeakMap();

// No browser data is interpolated into these scripts. Interface paths come
// exclusively from the remote kernel's sysfs directory and remain quoted.
function buildReadScript(details) {
  return `export LC_ALL=C LANG=C
section() { printf '\nCHERY_NET_V1\t%s\n' "$1"; }
end_section() { printf '\nCHERY_NET_RC\t%s\n' "$1"; }
value() { if [ -r "$2" ]; then v=$(cat "$2" 2>/dev/null) && printf '%s=%s\n' "$1" "$v"; fi; }
count=0
for p in /sys/class/net/*; do
  [ -d "$p" ] || continue
  index=$(cat "$p/ifindex" 2>/dev/null)
  case "$index" in ''|*[!0-9]*) continue ;; esac
  count=$((count + 1))
  [ "$count" -le 256 ] || break
  section "sysfs:$index"
  printf 'name=%s\n' "\${p##*/}"
  for key in address mtu type flags carrier operstate speed duplex iflink; do value "$key" "$p/$key"; done
  printf 'path=%s\n' "$(readlink -f "$p" 2>/dev/null)"
  if [ -e "$p/device" ]; then
    printf 'devicePath=%s\n' "$(readlink -f "$p/device" 2>/dev/null)"
    printf 'driver=%s\n' "$(readlink -f "$p/device/driver" 2>/dev/null)"
    printf 'bus=%s\n' "$(readlink -f "$p/device/subsystem" 2>/dev/null)"
    for key in vendor device subsystem_vendor subsystem_device manufacturer product; do value "$key" "$p/device/$key"; done
  fi
  if [ -d "$p/wireless" ] || [ -e "$p/phy80211" ]; then printf 'wireless=1\n'; fi
  for key in rx_bytes tx_bytes rx_packets tx_packets rx_errors tx_errors rx_dropped tx_dropped; do value "$key" "$p/statistics/$key"; done
  end_section 0
done
section sysfs-count
printf '%s\n' "$count"
if [ -r /sys/class/net ] && [ -x /sys/class/net ]; then end_section 0; else end_section 1; fi
section links
ip -j -d link show 2>&1
end_section "$?"
section addresses
ip -j address show 2>&1
end_section "$?"
section routes4
ip -j -4 route show table all 2>&1
end_section "$?"
section routes6
ip -j -6 route show table all 2>&1
end_section "$?"
section resolv-conf
cat /etc/resolv.conf 2>&1
end_section "$?"
section resolved-dns
if command -v resolvectl >/dev/null 2>&1 && command -v timeout >/dev/null 2>&1 && systemctl is-active --quiet systemd-resolved.service 2>/dev/null; then
  timeout 1s resolvectl --no-pager dns 2>&1
  end_section "$?"
else end_section 127; fi
section resolved-domains
if command -v resolvectl >/dev/null 2>&1 && command -v timeout >/dev/null 2>&1 && systemctl is-active --quiet systemd-resolved.service 2>/dev/null; then
  timeout 1s resolvectl --no-pager domain 2>&1
  end_section "$?"
else end_section 127; fi
${details ? `section driver-tool
if command -v ethtool >/dev/null 2>&1 && command -v timeout >/dev/null 2>&1; then end_section 0; else end_section 127; fi
count=0
for p in /sys/class/net/*; do
  [ -e "$p/device" ] || continue
  index=$(cat "$p/ifindex" 2>/dev/null)
  case "$index" in ''|*[!0-9]*) continue ;; esac
  count=$((count + 1))
  [ "$count" -le 256 ] || break
  section "driver:$index"
  printf 'interface-name: %s\ndevice-path: %s\n' "\${p##*/}" "$(readlink -f "$p/device" 2>/dev/null)"
  if command -v ethtool >/dev/null 2>&1 && command -v timeout >/dev/null 2>&1; then
    timeout 1s ethtool -i "\${p##*/}" 2>&1
    end_section "$?"
  else end_section 127; fi
  section "permanent:$index"
  printf 'interface-name: %s\ndevice-path: %s\n' "\${p##*/}" "$(readlink -f "$p/device" 2>/dev/null)"
  if command -v ethtool >/dev/null 2>&1 && command -v timeout >/dev/null 2>&1; then
    timeout 1s ethtool -P "\${p##*/}" 2>&1
    end_section "$?"
  else end_section 127; fi
done` : ''}
section done
end_section 0
`;
}

const BASE_READ_SCRIPT = buildReadScript(false);
const DETAILS_READ_SCRIPT = buildReadScript(true);

function recordsFrom(text) {
  const records = new Map();
  const matches = [...text.matchAll(/^CHERY_NET_V1\t([^\r\n]+)\r?\n/gm)];
  for (let i = 0; i < matches.length; i++) {
    const body = text.slice(matches[i].index + matches[i][0].length, matches[i + 1]?.index ?? text.length);
    const ending = body.match(/\nCHERY_NET_RC\t(\d+)\s*$/);
    if (ending) records.set(matches[i][1], { text: body.slice(0, ending.index).trim(), code: Number(ending[1]) });
  }
  return records;
}

const string = (value) => typeof value === 'string' && value.length <= 1024 ? value : null;
const number = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
const lastPath = (value) => string(value)?.split('/').filter(Boolean).pop() || null;
function properties(text, separator = '=') {
  return Object.fromEntries(text.split('\n').flatMap((line) => {
    const at = line.indexOf(separator);
    return at > 0 ? [[line.slice(0, at).trim(), line.slice(at + 1).trim().slice(0, 1024)]] : [];
  }));
}
function parseArray(record, validate) {
  if (!record || record.code !== 0) return null;
  try { const value = JSON.parse(record.text); return Array.isArray(value) && value.every(validate) ? value : null; } catch { return null; }
}
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const interfaceIndex = (value) => Number.isSafeInteger(value) && value > 0;
const validLink = (item) => object(item) && interfaceIndex(item.ifindex) && Boolean(string(item.ifname)) && (item.flags === undefined || Array.isArray(item.flags));
const validAddress = (item) => object(item) && Boolean(string(item.local)) && ['inet', 'inet6'].includes(item.family) && isIP(item.local) === (item.family === 'inet' ? 4 : 6) && Number.isInteger(item.prefixlen) && item.prefixlen >= 0 && item.prefixlen <= (item.family === 'inet' ? 32 : 128);
const validAddresses = (item) => object(item) && interfaceIndex(item.ifindex) && Array.isArray(item.addr_info) && item.addr_info.every(validAddress);
const optionalString = (value) => value === undefined || value === null || typeof value === 'string';
const validRoute = (item) => object(item) && Boolean(string(item.dst)) && optionalString(item.gateway) && optionalString(item.dev) &&
  (item.table === undefined || typeof item.table === 'string' || Number.isSafeInteger(item.table)) &&
  (item.nexthops === undefined || Array.isArray(item.nexthops) && item.nexthops.every((hop) => object(hop) && optionalString(hop.gateway) && optionalString(hop.dev)));
function failure(record, terminalCode) {
  if (!record) return terminalCode || 'NETWORK_OUTPUT_INVALID';
  if (record.code === 127) return 'NETWORK_TOOL_MISSING';
  if (record.code === 124) return 'NETWORK_READ_TIMEOUT';
  if (/permission denied|operation not permitted/i.test(record.text)) return 'NETWORK_PERMISSION_DENIED';
  return record.code === 0 ? 'NETWORK_OUTPUT_INVALID' : 'NETWORK_READ_FAILED';
}
function capability(id, provider, readable, reasonCode = null, message = null, partial = false) {
  return { id: `network.${id}`, provider, state: readable ? 'available' : reasonCode === 'NETWORK_TOOL_MISSING' ? 'missing-dependency' : reasonCode === 'NETWORK_PERMISSION_DENIED' ? 'permission-denied' : 'service-unavailable',
    readable, writable: false, reasonCode, providerVersion: null, details: { message, partial }, observedAt: Date.now() };
}
function mask(prefix) {
  const bits = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return [24, 16, 8, 0].map((shift) => (bits >>> shift) & 255).join('.');
}
function parseResolverLines(text) {
  const result = [];
  let current = null;
  for (const line of text.split('\n')) {
    const match = line.match(/^(?:Global|Link (\d+) \(([^)]+)\)):\s*(.*)$/);
    if (match) { current = { ifindex: number(match[1]), name: match[2] || null, values: match[3].split(/\s+/).filter(Boolean) }; result.push(current); }
    else if (/^\s+\S/.test(line) && current) current.values.push(...line.trim().split(/\s+/));
    else if (line.trim()) return null;
  }
  return result.length ? result : null;
}
function resolverHost(address) {
  const value = address.split('#')[0];
  const bracketed = value.match(/^\[([^\]]+)\](?::\d+)?$/);
  const host = bracketed ? bracketed[1] : /^\d+\.\d+\.\d+\.\d+:\d+$/.test(value) ? value.split(':')[0] : value;
  return host.split('%')[0];
}
const isResolver = (address) => Boolean(isIP(resolverHost(address)));
const isStub = (address) => /^(?:127\.|::ffff:127\.)/.test(resolverHost(address)) || resolverHost(address) === '::1';
function permanentAddress(value) {
  const address = string(value);
  return address && /^(?:[\da-f]{2}:){5}[\da-f]{2}$/i.test(address) && !/^(?:00:){5}00$/.test(address) ? address : null;
}

function parseNetworkInventory(text, { terminalCode = null, details = false } = {}) {
  const records = recordsFrom(text);
  const links = parseArray(records.get('links'), validLink);
  const addresses = parseArray(records.get('addresses'), validAddresses);
  const routes4 = parseArray(records.get('routes4'), validRoute), routes6 = parseArray(records.get('routes6'), validRoute);
  const sysfs = new Map([...records].filter(([key, record]) => /^sysfs:\d+$/.test(key) && record.code === 0).map(([key, record]) => [Number(key.split(':')[1]), properties(record.text)]).filter(([index, data]) => interfaceIndex(index) && data.name));
  const interfaceMap = new Map();
  for (const entry of links || []) {
    if (entry && Number.isSafeInteger(entry.ifindex) && entry.ifindex > 0 && string(entry.ifname)) interfaceMap.set(entry.ifindex, entry);
  }
  for (const [ifindex, entry] of sysfs) if (!interfaceMap.has(ifindex) && string(entry.name)) interfaceMap.set(ifindex, { ifindex, ifname: entry.name });
  const observedAt = Date.now();
  const interfaces = [...interfaceMap.values()].slice(0, 256).map((entry) => {
    // The index may have been reused between commands during hot unplug.
    const candidate = sysfs.get(entry.ifindex);
    const data = candidate?.name === entry.ifname ? candidate : {};
    const hardwareClass = data.devicePath ? 'hardware' : data.path?.includes('/devices/virtual/net/') ? 'virtual' : 'unknown';
    const kind = string(entry.linkinfo?.info_kind) || string(entry.link_type) || (entry.ifindex === 1 && entry.ifname === 'lo' ? 'loopback' : 'unknown');
    const medium = data.wireless === '1' ? 'wireless' : kind === 'loopback' || hardwareClass === 'virtual' ? 'other' : entry.link_type === 'ether' || data.type === '1' ? 'ethernet' : 'unknown';
    const deviceAddresses = addresses?.find((item) => item.ifindex === entry.ifindex && (!item.ifname || item.ifname === entry.ifname))?.addr_info || [];
    const driverRecord = records.get(`driver:${entry.ifindex}`);
    const driverData = driverRecord?.code === 0 ? properties(driverRecord.text, ':') : {};
    const matchesDevice = (info) => data.devicePath && info['interface-name'] === entry.ifname && info['device-path'] === data.devicePath;
    const driver = matchesDevice(driverData) ? driverData : {};
    const permanentRecord = records.get(`permanent:${entry.ifindex}`);
    const permanentData = permanentRecord?.code === 0 ? properties(permanentRecord.text, ':') : {};
    const permanentMac = permanentAddress(entry.permaddr) || (matchesDevice(permanentData) ? permanentAddress(permanentData['Permanent address']) : null);
    const flags = number(data.flags);
    return { id: String(entry.ifindex), ifindex: entry.ifindex, name: entry.ifname, kind, hardwareClass, medium,
      adminUp: Array.isArray(entry.flags) ? entry.flags.includes('UP') : flags === null ? null : Boolean(flags & 1),
      carrier: data.carrier === '1' ? true : data.carrier === '0' ? false : Array.isArray(entry.flags) && entry.flags.includes('LOWER_UP') ? true : null,
      operstate: string(entry.operstate)?.toLowerCase() || string(data.operstate), mac: string(entry.address) || string(data.address), mtu: number(entry.mtu ?? data.mtu),
      master: string(entry.master), link: string(entry.link) || (number(data.iflink) !== entry.ifindex ? number(data.iflink) : null),
      addresses: deviceAddresses.map((item) => ({ family: item.family, address: item.local, prefixLength: item.prefixlen,
        netmask: item.family === 'inet' ? mask(item.prefixlen) : null, scope: string(item.scope), broadcast: string(item.broadcast), peer: string(item.peer) || string(item.address),
        validLifetime: item.valid_life_time ?? null, preferredLifetime: item.preferred_life_time ?? null })),
      hardware: { devicePath: string(data.devicePath), bus: lastPath(data.bus), driver: string(driver.driver) || lastPath(data.driver), permanentMac,
        driverVersion: string(driver.version), firmwareVersion: string(driver['firmware-version']), busInfo: string(driver['bus-info']),
        vendorId: string(data.vendor), deviceId: string(data.device), subsystemVendorId: string(data.subsystem_vendor), subsystemDeviceId: string(data.subsystem_device),
        manufacturer: string(data.manufacturer), product: string(data.product),
        speedMbps: number(data.speed) > 0 ? number(data.speed) : null, duplex: ['full', 'half'].includes(data.duplex) ? data.duplex : null,
        driverReasonCode: details && hardwareClass === 'hardware' && !string(driver.driver) ? failure(driverRecord, terminalCode) : null },
      statistics: Object.fromEntries(Object.entries(data).filter(([key, value]) => /^(rx|tx)_(bytes|packets|errors|dropped)$/.test(key) && /^\d{1,25}$/.test(value))) };
  });
  const allRoutes = [[routes4, 'inet'], [routes6, 'inet6']].flatMap(([entries, family]) => (entries || []).filter((item) => item && typeof item === 'object').map((item) => ({ family,
    destination: string(item.dst) || 'default', gateway: string(item.gateway), device: string(item.dev), metric: number(item.metric), table: item.table ?? 'main',
    protocol: string(item.protocol), type: string(item.type) || 'unicast', nextHops: Array.isArray(item.nexthops) ? item.nexthops.slice(0, 32).map((hop) => ({ gateway: string(hop.gateway), device: string(hop.dev), weight: number(hop.weight) })) : [] })));
  const resolver = records.get('resolv-conf');
  const config = resolver?.code === 0 ? resolver.text.split('\n').map((line) => line.split(/[;#]/)[0].trim().split(/\s+/)) : [];
  const resolvConfServers = [...new Set(config.filter(([key]) => key === 'nameserver').map(([, address]) => address).filter((address) => address && isResolver(address)))];
  const configuredDomains = config.filter(([key]) => key === 'search' || key === 'domain').flatMap(([, ...domains]) => domains);
  const resolvedDns = records.get('resolved-dns'), resolvedDomains = records.get('resolved-domains');
  const dnsLines = resolvedDns?.code === 0 ? parseResolverLines(resolvedDns.text) : null;
  const domainLines = resolvedDomains?.code === 0 ? parseResolverLines(resolvedDomains.text) : null;
  const linksDns = dnsLines?.filter((line) => line.ifindex !== null).map((line) => ({ ifindex: line.ifindex, name: line.name,
    servers: line.values.filter(isResolver), domains: domainLines?.find((item) => item.ifindex === line.ifindex)?.values || [] })) || [];
  const knownServers = [...new Set((dnsLines ? dnsLines.flatMap((line) => line.values.filter(isResolver)) : resolvConfServers).filter((address) => !isStub(address)))];
  const truncatedInterfaces = interfaceMap.size > 256 || Number(records.get('sysfs-count')?.text) > 256;
  const sysfsComplete = records.get('sysfs-count')?.code === 0 && /^\d+$/.test(records.get('sysfs-count').text);
  const readableInterfaces = links !== null || sysfsComplete || sysfs.size > 0;
  const partialInterfaces = truncatedInterfaces || links === null && !sysfsComplete;
  const partialHardware = interfaces.some((item) => sysfs.get(item.ifindex)?.name !== item.name);
  const changedAddresses = addresses?.some((item) => item.ifname && interfaceMap.has(item.ifindex) && interfaceMap.get(item.ifindex).ifname !== item.ifname) || false;
  const capabilities = [
    capability('interfaces', links !== null ? 'iproute2/sysfs' : 'sysfs', readableInterfaces, truncatedInterfaces ? 'NETWORK_OUTPUT_LIMIT' : readableInterfaces && !partialInterfaces ? null : failure(records.get('links'), terminalCode), truncatedInterfaces ? '接口超过256项，当前列表不完整。' : '当前SSH网络命名空间内的接口。', partialInterfaces),
    capability('addresses', 'iproute2', addresses !== null, addresses !== null ? changedAddresses ? 'NETWORK_READ_FAILED' : null : failure(records.get('addresses'), terminalCode), '全部IPv4/IPv6地址；不推断地址分配方式，采集间设备变化时不合并旧地址。', changedAddresses),
    capability('routes', 'iproute2', routes4 !== null || routes6 !== null, routes4 !== null && routes6 !== null ? allRoutes.length > 1024 ? 'NETWORK_OUTPUT_LIMIT' : null : failure(records.get(routes4 === null ? 'routes4' : 'routes6'), terminalCode), 'IPv4/IPv6路由分别读取；超限最多展示1024条。', routes4 === null || routes6 === null || allRoutes.length > 1024),
    capability('dns', dnsLines ? 'systemd-resolved' : 'resolv.conf', dnsLines !== null || resolver?.code === 0, dnsLines === null && resolvConfServers.some(isStub) ? 'DNS_UPSTREAM_UNKNOWN' : dnsLines === null ? failure(resolver?.code === 0 ? resolvedDns : resolver, terminalCode) : domainLines === null ? failure(resolvedDomains, terminalCode) : null, dnsLines === null ? '仅能读取解析器配置；每链路DNS、上游或路由域可能不可取得。' : '解析服务提供的全局/每链路DNS。', dnsLines === null || domainLines === null),
    capability('hardware', 'sysfs', sysfs.size > 0 || sysfsComplete, partialHardware || !sysfs.size && !sysfsComplete ? terminalCode || 'NETWORK_READ_FAILED' : null, '设备ID/总线/驱动及链路属性按内核实际可读值展示；空值表示未取得。', partialHardware)
  ];
  if (details) {
    const physical = interfaces.filter((item) => item.hardwareClass === 'hardware');
    const success = physical.filter((item) => !item.hardware.driverReasonCode);
    const missing = physical.find((item) => !success.includes(item) || !item.hardware.permanentMac);
    const noHardware = physical.length === 0 && readableInterfaces && !partialHardware;
    const reason = missing ? failure(records.get('driver-tool')?.code !== 0 ? records.get('driver-tool') : records.get(`${!success.includes(missing) ? 'driver' : 'permanent'}:${missing.ifindex}`), terminalCode) : noHardware || success.length ? null : terminalCode || 'NETWORK_READ_FAILED';
    capabilities.push(capability('driver', 'ethtool', success.length > 0 || noHardware, reason,
      noHardware ? '当前没有可补充驱动详情的硬件关联接口。' : '驱动版本/固件及永久MAC详情需要已有ethtool、timeout及对应驱动读取权限；不自动安装。', Boolean(missing) || !noHardware && !success.length));
  }
  return { observedAt, interfaces, routes: allRoutes.slice(0, 1024), dns: { source: dnsLines ? 'systemd-resolved' : resolver?.code === 0 ? 'resolv.conf' : null,
    resolvConfServers, stubResolvers: resolvConfServers.filter(isStub), servers: knownServers,
    searchDomains: [...new Set(domainLines ? domainLines.flatMap((line) => line.values) : configuredDomains)], links: linksDns }, capabilities };
}

function collect(conn, timeoutMs, details) {
  return new Promise((resolve) => {
    let settled = false, stream = null, length = 0;
    const chunks = [];
    const finish = (terminalCode = null) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      try { stream?.close?.(); } catch { /* dedicated read channel only */ }
      resolve(parseNetworkInventory(Buffer.concat(chunks).toString('utf8'), { terminalCode, details }));
    };
    const timer = setTimeout(() => finish('NETWORK_READ_TIMEOUT'), Math.max(1, timeoutMs));
    if (!conn?.client?.exec || !['connected', 'degraded'].includes(conn.state)) return finish('NETWORK_READ_FAILED');
    try {
      conn.client.exec(details ? DETAILS_READ_SCRIPT : BASE_READ_SCRIPT, { pty: false }, (err, channel) => {
        channel?.on('error', () => finish('NETWORK_READ_FAILED'));
        channel?.stderr?.on('error', () => finish('NETWORK_READ_FAILED'));
        channel?.stderr?.on('data', () => {});
        if (err || !channel) return finish('NETWORK_READ_FAILED');
        if (settled) { try { channel.close?.(); } catch { /* late channel */ } return; }
        stream = channel;
        channel.on('data', (chunk) => {
          if (settled) return;
          const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          if (length + bytes.length > MAX_NETWORK_BYTES) return finish('NETWORK_OUTPUT_LIMIT');
          length += bytes.length; chunks.push(bytes);
        });
        channel.on('close', () => finish());
      });
    } catch { finish('NETWORK_READ_FAILED'); }
  });
}

function readNetworkInventory(conn, timeoutMs = 4000, details = false) {
  let reads = inflight.get(conn);
  if (!reads) { reads = new Map(); inflight.set(conn, reads); }
  const key = details ? 'details' : 'base';
  if (!reads.has(key)) {
    const promise = collect(conn, timeoutMs, details).finally(() => { if (reads.get(key) === promise) reads.delete(key); });
    reads.set(key, promise);
  }
  return reads.get(key);
}

module.exports = { BASE_READ_SCRIPT, DETAILS_READ_SCRIPT, MAX_NETWORK_BYTES, parseNetworkInventory, readNetworkInventory };
