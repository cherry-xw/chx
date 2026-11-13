<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue'
import { captureDesktopRequestContext, getSystemSectionState, isDesktopRequestContextCurrent, type NetworkInterfaceItem, type NetworkInventoryState, type SystemNetworkState } from '@/api/desktop'
import { useDesktopStore } from '@/stores/desktop'
import { desktopMessageBox } from './desktopDialogs'
import DesktopIcon from './DesktopIcon.vue'
import NetworkFields from './NetworkFields.vue'
import NetworkInterfaceTags from './NetworkInterfaceTags.vue'
import { networkKeyFields, settingsInterfaceGroups, usefulAddresses } from './networkPresentation'

const props = defineProps<{ state: SystemNetworkState | null; refreshing: boolean }>()
const emit = defineEmits<{ refresh: [] }>()
const store = useDesktopStore()
const selectedId = ref('')
const showSystem = ref(false)
const expanded = ref(false)
const details = ref<NetworkInventoryState | null>(null)
const loadingDetails = ref(false)
const detailsError = ref('')
const detailsId = useId()
const inventory = computed(() => props.state?.inventory)
const groups = computed(() => {
  const { common, system } = settingsInterfaceGroups(inventory.value)
  return [{ id: 'common', label: '常用接口', items: common }, { id: 'system', label: '虚拟与系统接口', items: system }]
})
const interfaces = computed(() => groups.value.flatMap(group => group.id === 'common' || showSystem.value ? group.items : []))
const selected = computed(() => interfaces.value.find(item => item.id === selectedId.value))
const addresses = computed(() => selected.value ? usefulAddresses(selected.value, true) : [])
const cardDetailsId = (item: NetworkInterfaceItem) => `${detailsId}-interface-${item.id}`
const deviceKey = (item: NetworkInterfaceItem) => JSON.stringify([item.id, item.name, item.mac, item.hardware.devicePath])
const selectedDetail = computed(() => {
  const current = selected.value
  const extra = details.value?.interfaces.find(item => current && deviceKey(item) === deviceKey(current))
  if (!current || !extra) return current
  // Only the optional fields belong to the older details read. Live link data
  // always comes from the current baseline snapshot.
  return { ...current, hardware: { ...current.hardware,
    driverVersion: extra.hardware.driverVersion, firmwareVersion: extra.hardware.firmwareVersion,
    busInfo: extra.hardware.busInfo, permanentMac: current.hardware.permanentMac || extra.hardware.permanentMac
  } }
})
const interfaceCapability = computed(() => inventory.value?.capabilities.find(cap => cap.id === 'network.interfaces'))
const addressCapability = computed(() => inventory.value?.capabilities.find(cap => cap.id === 'network.addresses'))
const routeCapability = computed(() => inventory.value?.capabilities.find(cap => cap.id === 'network.routes'))
const dnsCapability = computed(() => inventory.value?.capabilities.find(cap => cap.id === 'network.dns'))
const partial = computed(() => inventory.value?.capabilities.some(cap => !cap.readable || cap.reasonCode || cap.details?.partial))
const defaults = computed(() => inventory.value?.routes.filter(route => route.destination === 'default') || [])
const defaultGateways = computed(() => defaults.value.flatMap(route => {
  const hops = [{ gateway: route.gateway, device: route.device }, ...route.nextHops]
  return hops.filter(hop => hop.device === selected.value?.name).map(hop => `${hop.gateway || '直连'} (${route.family === 'inet' ? 'IPv4' : 'IPv6'} · metric ${route.metric ?? '默认'} · 表 ${route.table})`)
}).join('；'))
const perLinkDns = computed(() => inventory.value?.dns.links.find(link => link.ifindex === selected.value?.ifindex))
const keyFields = (item: NetworkInterfaceItem, summary = false) => networkKeyFields(inventory.value, item, { all: !summary, summary })
const basicHardwareRows = computed<Array<[string, string | number | null]>>(() => {
  const item = selected.value
  if (!item) return []
  const h = item.hardware
  return [
    ...(h.product ? [['设备名称', h.product] as [string, string]] : []),
    ...(h.manufacturer ? [['厂商名称', h.manufacturer] as [string, string]] : []),
    ['驱动', h.driver], ['总线', h.bus], ['MTU', item.mtu],
    ['链路速率', h.speedMbps ? `${h.speedMbps} Mb/s` : null],
    ['双工模式', h.duplex === 'full' ? '全双工' : h.duplex === 'half' ? '半双工' : null]
  ]
})
const hardwareRows = computed<Array<[string, string | number | null]>>(() => {
  const item = selectedDetail.value
  if (!item) return []
  const h = item.hardware
  return [
    ['永久 MAC', h.permanentMac], ['接口索引', item.ifindex], ['内核类型', item.kind],
    ['所属主接口', item.master], ['下层接口/索引', item.link],
    ['厂商 / 设备 ID', [h.vendorId, h.deviceId].filter(Boolean).join(' / ')],
    ['子系统厂商 / 设备 ID', [h.subsystemVendorId, h.subsystemDeviceId].filter(Boolean).join(' / ')],
    ['设备路径', h.devicePath], ['驱动版本', h.driverVersion],
    ['固件版本', h.firmwareVersion], ['总线位置', h.busInfo]
  ]
})
const statLabels: Record<string, string> = { rx_bytes: '接收字节', tx_bytes: '发送字节', rx_packets: '接收包', tx_packets: '发送包', rx_errors: '接收错误', tx_errors: '发送错误', rx_dropped: '接收丢弃', tx_dropped: '发送丢弃' }
function lifetime(value: string | number | null) {
  return value === 4294967295 || value === 'forever' ? '永久' : value == null ? '未知' : `${value} 秒`
}
function diagnostics() { store.openAppWindow('diagnostics') }
function toggleInterface(item: NetworkInterfaceItem) { selectedId.value = selectedId.value === item.id ? '' : item.id }
let generation = 0
let disposed = false
async function toggleDetails() {
  expanded.value = !expanded.value
  if (expanded.value) await loadDetails()
}
async function loadDetails(retry = false) {
  if ((!retry && details.value) || loadingDetails.value || !store.desktopId || !store.activeConnection || !store.isConnected) return
  const current = generation, context = captureDesktopRequestContext(), desktopId = store.desktopId, connectionId = store.activeConnection.connectionId
  const requestedDevices = new Set(inventory.value?.interfaces.map(deviceKey))
  const accepts = () => !disposed && generation === current && store.isConnected && store.desktopId === desktopId && store.activeConnection?.connectionId === connectionId && isDesktopRequestContextCurrent(context)
  loadingDetails.value = true
  detailsError.value = ''
  try {
    const state = await getSystemSectionState<SystemNetworkState>(desktopId, connectionId, 'network-details', context)
    if (accepts()) {
      if (!state.inventory) throw new Error('服务端未返回基础网络详情，请在环境诊断核对版本。')
      details.value = { ...state.inventory, interfaces: state.inventory.interfaces.filter(item => requestedDevices.has(deviceKey(item))) }
    }
  } catch (error) {
    if (accepts()) {
      detailsError.value = error instanceof Error ? error.message : '更多信息读取失败'
      void desktopMessageBox.alert(detailsError.value, '网络详情', { closeOnClickModal: false }).catch(() => {})
    }
  } finally { if (accepts()) loadingDetails.value = false }
}
watch(() => [store.configurationIdentity, store.desktopId, store.activeConnection?.connectionId, store.isConnected], () => {
  generation++; selectedId.value = ''; showSystem.value = false; details.value = null; expanded.value = false; loadingDetails.value = false; detailsError.value = ''
}, { flush: 'sync' })
watch(() => selected.value?.id, () => { expanded.value = false; if (!selected.value) selectedId.value = '' })
watch(() => inventory.value?.interfaces.map(deviceKey).join('|'), () => {
  generation++; loadingDetails.value = false; details.value = null; detailsError.value = ''; expanded.value = false
})
function refresh() { generation++; loadingDetails.value = false; details.value = null; expanded.value = false; emit('refresh') }
onBeforeUnmount(() => { disposed = true; generation++ })
</script>

<template>
  <section class="network-info" aria-label="网络接口与配置" :aria-busy="refreshing">
    <header class="network-toolbar">
      <h3>网络接口</h3>
      <div>
        <button type="button" class="network-refresh" aria-label="刷新网络信息" :title="refreshing ? '正在刷新' : '刷新网络信息'" :disabled="refreshing || !store.isConnected" @click="refresh"><DesktopIcon name="refresh" :size="18" /></button>
        <button type="button" @click="diagnostics">环境诊断</button>
      </div>
    </header>
    <p v-if="!state" role="status">{{ refreshing ? '正在读取网络信息…' : '网络信息未取得，请刷新或查看环境诊断。' }}</p>
    <p v-else-if="!inventory">尚未取得基础网络快照，请在环境诊断中核对服务端版本。</p>
    <p v-else-if="!interfaceCapability?.readable">接口信息暂不可用；可在环境诊断查看原因，不能据此判断没有网卡。</p>
    <p v-else-if="!inventory.interfaces.length">当前网络命名空间未发现接口。</p>
    <template v-if="inventory">
      <p v-if="partial" class="network-note">部分信息未完整取得，可用信息仍正常显示。<button type="button" @click="diagnostics">查看分项诊断</button></p>
      <template v-if="inventory.interfaces.length">
        <section v-for="group in groups" :key="group.id" class="network-group" :aria-label="group.label">
          <h4 class="network-group-heading">
            <button v-if="group.id === 'system'" type="button" class="network-group-toggle" :aria-expanded="showSystem" :aria-controls="`${detailsId}-system`" @click="showSystem = !showSystem">
              <DesktopIcon name="chevron" :size="16" class="network-chevron" :class="{ 'is-expanded': showSystem }" />{{ group.label }}（{{ group.items.length }}）
            </button>
            <template v-else>{{ group.label }}（{{ group.items.length }}）</template>
          </h4>
          <p v-if="group.id === 'common' && !group.items.length" class="network-note">未发现常用接口，可展开虚拟与系统接口查看。</p>
          <ul v-show="group.id === 'common' || showSystem" :id="group.id === 'system' ? `${detailsId}-system` : undefined" class="network-interfaces" :aria-label="`${group.label}列表`">
            <template v-if="group.id === 'common' || showSystem">
              <li v-for="item in group.items" :key="item.id" class="network-interface-card" :class="{ 'is-expanded': selected?.id === item.id }">
                <button type="button" class="network-interface" :aria-expanded="selected?.id === item.id" :aria-controls="cardDetailsId(item)" :aria-label="`${item.name} ${selected?.id === item.id ? '收起详情' : '查看详情'}`" @click="toggleInterface(item)">
                  <span class="network-card-header"><strong>{{ item.name }}</strong><NetworkInterfaceTags :item="item" :inventory="inventory" /><span class="network-detail-entry">{{ selected?.id === item.id ? '收起详情' : '查看详情' }}<DesktopIcon name="chevron" :size="16" class="network-chevron" :class="{ 'is-expanded': selected?.id === item.id }" /></span></span>
                  <span class="network-card-fields">
                    <span v-for="[label, value] in keyFields(item, true)" :key="label" class="network-card-field"><span class="network-card-label">{{ label }}</span><span class="network-card-value">{{ value ?? '未取得' }}</span></span>
                  </span>
                </button>
                <div v-show="selected?.id === item.id" :id="cardDetailsId(item)">
                  <section v-if="selected?.id === item.id" class="network-selected" :aria-label="`${item.name} 网络详情`">
                    <header class="network-selected-header"><strong>接口详情</strong><button type="button" :aria-expanded="expanded" :aria-controls="detailsId" @click="toggleDetails">{{ expanded ? '收起更多信息' : '更多信息' }}</button></header>
                    <NetworkFields class="network-key-fields" :rows="keyFields(selected)" />
                    <section v-show="expanded" :id="detailsId" class="network-more" aria-label="更多网络信息" :aria-busy="loadingDetails">
                      <template v-if="expanded">
                        <p v-if="loadingDetails" role="status">正在补充设备信息…</p>
                        <button v-if="detailsError" type="button" :disabled="loadingDetails || !store.isConnected" @click="loadDetails(true)">重新读取详情</button>
                        <button v-if="detailsError || details?.capabilities.some(cap => !cap.readable || cap.reasonCode || cap.details?.partial)" type="button" @click="diagnostics">查看详情能力诊断</button>
                        <h5>设备与链路详情</h5>
                        <NetworkFields :rows="hardwareRows" />
                        <p class="network-note">硬件关联表示内核设备关系，虚拟机网卡不据此认定为裸机物理设备。</p>
                        <h5>收发统计（累计计数）</h5>
                        <NetworkFields :rows="Object.entries(selected.statistics).map(([key, value]) => [statLabels[key] || key, value] as const)" />
                        <p v-if="!Object.keys(selected.statistics).length">未取得收发统计。</p>
                        <h5>DNS 完整信息</h5>
                        <NetworkFields :rows="[['resolv.conf 原值', inventory.dns.resolvConfServers.join(' · ') || '无可读服务器记录'], ['搜索 / 路由域', inventory.dns.searchDomains.join(' · ') || '未取得或未配置']]" />
                        <NetworkFields v-for="link in inventory.dns.links" :key="link.ifindex" :rows="[[`${link.name} DNS`, link.servers.join(' · ') || '无服务器记录'], [`${link.name} 域`, link.domains.join(' · ') || '无域记录']]" />
                        <h5>完整路由</h5>
                        <ul class="network-routes"><li v-for="(route, index) in inventory.routes" :key="index"><NetworkFields :rows="[
                          ['地址族', route.family === 'inet' ? 'IPv4' : 'IPv6'], ['目的网段', route.destination], ['网关', route.gateway || '直连/无网关'],
                          ['出接口', route.device || '无出接口'], ['metric', route.metric ?? '默认'], ['路由表', route.table], ['协议', route.protocol || '未知'], ['类型', route.type]
                        ]" /><NetworkFields v-for="(hop, hopIndex) in route.nextHops" :key="hopIndex" :rows="[['下一跳', hop.gateway || '直连'], ['下一跳接口', hop.device || '无出接口'], ['权重', hop.weight ?? '默认']]" /></li></ul>
                        <p v-if="!inventory.routes.length">未取得路由或当前没有路由，详见分项诊断。</p>
                      </template>
                    </section>
                    <h5>网关与解析配置</h5>
                    <NetworkFields :rows="[
                      ['接口状态', selected.adminUp == null ? '启停未知' : selected.adminUp ? '已启用' : '已停用'],
                      ['当前默认网关', defaultGateways || (routeCapability?.readable && !routeCapability.details?.partial ? '未发现该接口的默认路由' : '未取得完整默认路由')],
                      ['接口 DNS', perLinkDns?.servers.join(' · ') || '未取得每链路 DNS'],
                      ['已知 DNS 服务器', inventory.dns.servers.join(' · ') || '未取得上游 DNS'],
                      ['本地 DNS stub', inventory.dns.stubResolvers.join(' · ') || (dnsCapability?.readable ? '未发现' : '未取得')],
                      ['DNS 来源', inventory.dns.source]
                    ]" />
                    <h5>IP 地址参数</h5>
                    <p v-if="!selected.addresses.length">{{ addressCapability?.readable && !addressCapability.details?.partial ? '该接口当前未分配 IP 地址。' : '地址未完整取得，请查看分项诊断。' }}</p>
                    <NetworkFields v-for="address in addresses" :key="`${address.family}:${address.address}/${address.prefixLength}`" class="address-values" :rows="[
                      [address.family === 'inet' ? 'IPv4' : 'IPv6', `${address.address}/${address.prefixLength}`],
                      ['子网掩码', address.netmask || (address.family === 'inet6' ? 'IPv6 使用前缀长度' : null)], ['前缀长度', address.prefixLength],
                      ['作用域', address.scope || '未知'], ['广播地址', address.broadcast || '无记录'], ['点对点对端', address.peer || '无记录'],
                      ['有效期', lifetime(address.validLifetime)], ['首选期', lifetime(address.preferredLifetime)]
                    ]" />
                    <h5>设备与链路</h5>
                    <NetworkFields :rows="basicHardwareRows" />
                  </section>
                </div>
              </li>
            </template>
          </ul>
        </section>
      </template>
      <small>采集时间 {{ new Date(inventory.observedAt).toLocaleTimeString() }} · 只读，不探测互联网连通性</small>
    </template>
  </section>
</template>

<style scoped>
.network-info { width:100%; min-width:0; font-size:14px; line-height:1.5; }
.network-info button { min-height:36px; padding:6px 10px; border:1px solid var(--color-border); border-radius:4px; background:var(--color-surface); color:var(--color-text); cursor:pointer; font:inherit; }
.network-info button:hover { background:var(--color-accent-soft); }
.network-info button:disabled { cursor:wait; }
.network-toolbar, .network-toolbar > div { display:flex; align-items:center; flex-wrap:wrap; gap:8px; }
.network-toolbar { justify-content:space-between; }
.network-info h3 { font-size:16px; margin:12px 0; }
.network-info h4, .network-info h5 { font-size:14px; margin:16px 0 8px; }
.network-interfaces, .network-routes { list-style:none; padding:0; margin:12px 0; }
.network-interfaces { display:grid; gap:8px; }
.network-interface-card { min-width:0; border:1px solid var(--color-border); border-radius:4px; background:var(--color-surface); }
.network-interface-card.is-expanded { border-color:var(--color-accent); }
.network-info .network-interface { display:flex; flex-direction:column; align-items:stretch; gap:12px; width:100%; text-align:left; padding:12px; border:0; }
.network-card-header { display:flex; align-items:center; flex-wrap:wrap; gap:8px 12px; }
.network-card-header > strong { overflow-wrap:anywhere; }
.network-detail-entry { display:inline-flex; align-items:center; gap:4px; margin-left:auto; font-size:12px; }
.network-chevron { transform:rotate(-90deg); }
.network-chevron.is-expanded { transform:rotate(0); }
.network-info .network-group-toggle { display:flex; align-items:center; gap:8px; width:100%; text-align:left; }
.network-card-fields { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:8px 12px; width:100%; }
.network-card-field { display:flex; flex-direction:column; gap:4px; min-width:0; }
.network-card-label { color:var(--color-text-secondary); font-size:12px; }
.network-card-value { color:var(--color-text); overflow-wrap:anywhere; white-space:pre-line; }
.network-selected { padding:12px; border-top:1px solid var(--color-border); }
.network-selected-header { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px 12px; margin-bottom:12px; }
.network-interface-card.is-expanded > .network-interface { background:var(--color-accent-soft); }
.network-interfaces code, .network-routes li { overflow-wrap:anywhere; }
.network-refresh { display:grid; place-items:center; min-width:36px; }
.address-values, .network-more { padding:12px 0; border-top:1px solid var(--color-border); }
.network-note, small { color:var(--color-text-muted); line-height:1.6; }
.network-routes { display:grid; gap:8px; }
button:focus-visible { outline:2px solid var(--color-accent); outline-offset:2px; }
@media (pointer:coarse) { .network-info button { min-height:44px; } }
@media (max-width:480px) { .network-card-fields { grid-template-columns:minmax(0, 1fr); } }
</style>
