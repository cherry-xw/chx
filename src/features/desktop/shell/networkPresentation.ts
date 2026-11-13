import type { NetworkAddress, NetworkInterfaceItem, NetworkInventoryState, SystemNetworkState } from '@/api/desktop'

export type NetworkFieldRow = readonly [string, string | number | null | undefined]
export interface NetworkTag { label: string; tone: 'neutral' | 'success' | 'warning' | 'info' }
export interface CurrentNetworkLink {
  id: string
  name: string
  medium: string
  ip: string
  family: 'IPv4' | 'IPv6'
  addresses: string
  fields: NetworkFieldRow[]
}

export function isLoopback(item: NetworkInterfaceItem): boolean {
  return item.kind === 'loopback' || item.name === 'lo'
}

export function usefulAddresses(item: NetworkInterfaceItem, all = false): NetworkAddress[] {
  return item.addresses.filter(address => {
    if (all) return true
    const ip = address.address.toLowerCase()
    return address.scope !== 'host' && address.scope !== 'link' && !/^127\./.test(ip) &&
      !/^169\.254\./.test(ip) && !/^(?:0*:)*0*1$/.test(ip) && !/^fe[89ab][0-9a-f]:/.test(ip)
  }).slice().sort((a, b) => Number(a.family === 'inet6') - Number(b.family === 'inet6') || a.address.localeCompare(b.address))
}

export function isActiveInterface(item: NetworkInterfaceItem): boolean {
  return !isLoopback(item) && item.adminUp !== false && item.carrier !== false &&
    !['down', 'lowerlayerdown', 'notpresent', 'dormant'].includes(item.operstate || '') && usefulAddresses(item).length > 0
}

function routeRank(inventory: NetworkInventoryState, name: string): number {
  const ranks = inventory.routes.filter(route => route.destination === 'default' &&
    (route.device === name || route.nextHops.some(hop => hop.device === name)))
    .map(route => (route.family === 'inet' ? 0 : 1e12) + (route.metric ?? 0))
  return ranks.length ? Math.min(...ranks) : Infinity
}

export function sortedInterfaces(inventory?: NetworkInventoryState, all = false): NetworkInterfaceItem[] {
  if (!inventory) return []
  const group = (item: NetworkInterfaceItem) => isLoopback(item) ? 5 : Number.isFinite(routeRank(inventory, item.name)) ? 0 :
    isActiveInterface(item) ? (['ethernet', 'wireless'].includes(item.medium) ? 1 : 2) : item.hardwareClass !== 'virtual' ? 3 : 4
  return inventory.interfaces.filter(item => all || (!isLoopback(item) &&
    (item.hardwareClass !== 'virtual' || isActiveInterface(item) || Number.isFinite(routeRank(inventory, item.name)))))
    .slice().sort((a, b) => group(a) - group(b) ||
      (Number.isFinite(routeRank(inventory, a.name)) && Number.isFinite(routeRank(inventory, b.name)) ? routeRank(inventory, a.name) - routeRank(inventory, b.name) : 0) ||
      a.name.localeCompare(b.name, undefined, { numeric: true }) || a.ifindex - b.ifindex)
}

// Settings groups all interfaces; do not change the tray/tile visibility policy.
export function settingsInterfaceGroups(inventory?: NetworkInventoryState): { common: NetworkInterfaceItem[]; system: NetworkInterfaceItem[] } {
  const common: NetworkInterfaceItem[] = [], system: NetworkInterfaceItem[] = []
  for (const item of sortedInterfaces(inventory, true)) {
    const secondary = (isLoopback(item) || (item.hardwareClass === 'virtual' && !['ethernet', 'wireless'].includes(item.medium))) &&
      !(inventory && Number.isFinite(routeRank(inventory, item.name)))
    if (secondary) system.push(item)
    else common.push(item)
  }
  return { common, system }
}

function summarize(values: string[], summary: boolean): string {
  return summary && values.length > 1 ? `${values[0]}（另 ${values.length - 1} 项）` : values.join('\n')
}

export function networkKeyFields(inventory: NetworkInventoryState | undefined, item: NetworkInterfaceItem, options: { all?: boolean; summary?: boolean } = {}): NetworkFieldRow[] {
  const visible = usefulAddresses(item, options.all)
  const addressText = (family: NetworkAddress['family']) => {
    const addresses = visible.filter(address => address.family === family)
    if (addresses.length) return summarize(addresses.map(address => `${address.address}/${address.prefixLength}`), !!options.summary)
    if (item.addresses.some(address => address.family === family)) return '其他地址已收起'
    const cap = inventory?.capabilities?.find(cap => cap.id === 'network.addresses')
    return cap?.readable && !cap.details?.partial ? '未分配' : '地址未取得'
  }
  const dns = inventory?.dns
  const perLink = dns?.links.find(link => link.ifindex === item.ifindex)?.servers || []
  let dnsRow: NetworkFieldRow
  if (perLink.length) dnsRow = ['接口 DNS', summarize(perLink, !!options.summary)]
  else if (dns?.servers.length) dnsRow = ['系统 DNS', summarize(dns.servers, !!options.summary)]
  else if (dns?.stubResolvers.length) dnsRow = ['本地 DNS stub', summarize(dns.stubResolvers, !!options.summary)]
  else dnsRow = ['DNS', '未取得已知服务器']
  return [['IPv4', addressText('inet')], ['IPv6', addressText('inet6')], dnsRow, ['MAC 地址', item.mac]]
}

export function networkInterfaceTags(item: NetworkInterfaceItem, inventory?: NetworkInventoryState): NetworkTag[] {
  const tags: NetworkTag[] = [
    { label: mediumLabel(item.medium), tone: 'neutral' },
    { label: ({ hardware: '硬件关联', virtual: '软件虚拟', unknown: '类型未知' })[item.hardwareClass], tone: 'neutral' }
  ]
  let status: NetworkTag
  if (item.adminUp === false) status = { label: '已停用', tone: 'neutral' }
  else if (item.carrier === false) status = { label: '无链路', tone: 'warning' }
  else if (item.operstate === 'up' || (item.carrier === true && item.operstate === 'unknown')) status = { label: '链路已连接', tone: 'success' }
  else status = { label: ({ down: '链路断开', dormant: '等待链路就绪', lowerlayerdown: '下层链路断开', notpresent: '设备不在位', testing: '测试中' } as Record<string, string>)[item.operstate || ''] || '链路状态未知', tone: 'warning' }
  tags.push(status)
  if (inventory && Number.isFinite(routeRank(inventory, item.name))) tags.push({ label: '默认路由', tone: 'info' })
  return tags
}

export function currentNetworkLinks(state: SystemNetworkState | null): CurrentNetworkLink[] {
  const inventory = state?.inventory
  const links = sortedInterfaces(inventory).filter(item => isActiveInterface(item) &&
    (['ethernet', 'wireless'].includes(item.medium) || (inventory && Number.isFinite(routeRank(inventory, item.name)))))
    .map((item): CurrentNetworkLink => ({ id: item.id, name: item.name, medium: mediumLabel(item.medium),
      ip: usefulAddresses(item)[0]?.address || '', family: usefulAddresses(item)[0]?.family === 'inet6' ? 'IPv6' : 'IPv4',
      addresses: usefulAddresses(item).map(address => address.address).join(' · '), fields: networkKeyFields(inventory, item, { summary: true }) }))
  if (!inventory) for (const adapter of state?.adapters || []) {
    if (adapter.currentNetwork && adapter.ipAddresses.length) links.push({ id: adapter.id, name: adapter.name, medium: '无线', ip: adapter.ipAddresses[0]!,
      family: adapter.ipAddresses[0]!.includes(':') ? 'IPv6' : 'IPv4', addresses: adapter.ipAddresses.join(' · '),
      fields: [['IPv4', summarize(adapter.ipAddresses.filter(ip => !ip.includes(':')), true) || '地址未取得'],
        ['IPv6', summarize(adapter.ipAddresses.filter(ip => ip.includes(':')), true) || '地址未取得'], ['DNS', '未取得已知服务器'], ['MAC 地址', null]] })
  }
  return links
}

export function mediumLabel(medium: string): string {
  return ({ ethernet: '有线', wireless: '无线', other: '其他', unknown: '介质未知' } as Record<string, string>)[medium] || '未知'
}
