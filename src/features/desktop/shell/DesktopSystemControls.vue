<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { ElPopover } from 'element-plus'
import 'element-plus/es/components/popover/style/css'
import { desktopMessageBox as ElMessageBox } from './desktopDialogs'
import 'element-plus/es/components/message-box/style/css'
import { captureDesktopRequestContext, isDesktopRequestContextCurrent, executeSystemAction, getSystemSectionState, type DesktopRequestContext, type SystemOverviewState, type SystemAudioState, type SystemNetworkState, type SystemBluetoothState } from '@/api/desktop'
import { useDesktopStore } from '@/stores/desktop'
import type { TileSize, TrayPin } from './desktopPreferences'
import SystemGuidancePanel from './SystemGuidancePanel.vue'
import DesktopIcon from './DesktopIcon.vue'
import NetworkInfoPanel from './NetworkInfoPanel.vue'
import WifiConnectionPanel from './WifiConnectionPanel.vue'
import { currentNetworkLinks, networkInterfaceTags, sortedInterfaces, usefulAddresses } from './networkPresentation'
const props = defineProps<{ compact?: boolean; tile?: boolean; size?: TileSize; pin?: TrayPin | 'wifi' | 'bluetooth' | 'resources'; section?: string }>()
const store = useDesktopStore()
const effectiveTileSize = computed<TileSize>(() => props.size || '2x1')
const cpuRounded = computed(() => overview.value?.cpuPercent == null ? null : Math.min(100, Math.max(0, Math.round(overview.value.cpuPercent))))
const ramRounded = computed(() => overview.value?.memory?.usedPercent == null ? null : Math.min(100, Math.max(0, Math.round(overview.value.memory.usedPercent))))
const connectedBluetoothCount = computed(() => bluetooth.value?.devices?.filter((d) => d.connected).length ?? 0)
function formatBytes(bytes?: number | string | null): string {
  if (bytes == null || bytes === '') return '—'
  const num = Number(bytes)
  if (!Number.isFinite(num)) return '—'
  const gib = num / (1024 * 1024 * 1024)
  if (gib >= 1) return `${gib.toFixed(1)} GiB`
  const mib = num / (1024 * 1024)
  return `${Math.round(mib)} MiB`
}
const overview = ref<SystemOverviewState | null>(null)
const audio = ref<SystemAudioState | null>(null)
const network = ref<SystemNetworkState | null>(null)
const networkLinks = computed(() => currentNetworkLinks(network.value))
const primaryNetwork = computed(() => networkLinks.value[0])
const trayNetworkIcon = computed(() => primaryNetwork.value?.medium === '有线' ? 'ethernet' : primaryNetwork.value?.medium === '无线' ? 'wifi' : 'network')
const wiredInterfaces = computed(() => sortedInterfaces(network.value?.inventory).filter(item => item.medium === 'ethernet'))
const networkSummary = computed(() => networkLinks.value[0]?.ip || (network.value?.inventory?.capabilities.find(cap => cap.id === 'network.addresses')?.readable ? '无可用活动 IP' : '网络信息未取得'))
const networkDescription = computed(() => networkLinks.value.map(item => `${item.medium} ${item.name} · ${item.addresses}`).join('；') || networkSummary.value)
const wifiAdapterId = ref('')
const wifiNetworkId = ref('')
const wifiPassword = ref('')
const wifiRemember = ref(false)
const wifiPasswordError = ref('')
const wifiAdapter = computed(() => network.value?.adapters.find((item) => item.id === wifiAdapterId.value) || network.value?.adapters[0])
const wifiNetworks = computed(() => network.value?.networks.filter((item) => !item.adapterId || item.adapterId === wifiAdapter.value?.id) || [])
const wifiNetwork = computed(() => wifiNetworks.value.find((item) => item.networkId === wifiNetworkId.value))
const wifiTransactionSupported = computed(() => network.value?.capability?.readable && network.value.capability.writable && network.value.capability.details?.checkpointTransactionVersion === 1)
const bluetooth = ref<SystemBluetoothState | null>(null)
const bluetoothAdapterId = ref('')
const bluetoothAdapter = computed(() => bluetooth.value?.adapters.find((item) => item.id === bluetoothAdapterId.value) || bluetooth.value?.adapters[0])
const error = ref('')
const pending = ref(false)
const refreshing = ref(false)
const wifiConfirming = ref(false)
const wifiExpanded = ref(false)
const wifiControlsId = useId()
const networkMenuId = useId()
const networkMenuOpen = ref(false)
const networkMenuPanel = ref<HTMLElement | null>(null)
const networkMenuButton = ref<HTMLButtonElement | null>(null)
const networkMenuVisible = computed({ get: () => networkMenuOpen.value, set: (value: boolean) => { if (!wifiConfirming.value) networkMenuOpen.value = value } })
const scanning = ref(false)
let scanTimer: ReturnType<typeof setTimeout> | null = null
let networkMenuTimer: ReturnType<typeof setInterval> | null = null
function stopNetworkMenuTimer() { if (networkMenuTimer) { clearInterval(networkMenuTimer); networkMenuTimer = null } }
let scanGeneration = 0
function cancelScanReads() {
  scanGeneration++; scanning.value = false
  if (scanTimer) { clearTimeout(scanTimer); scanTimer = null }
}
function clearWifiSelection() { wifiNetworkId.value = ''; wifiPassword.value = ''; wifiRemember.value = false; wifiPasswordError.value = '' }
function notifyError(message: string, alertModal = !props.compact && !props.tile) {
  error.value = message
  if (alertModal) {
    void ElMessageBox.alert(message, '系统控制提示', { closeOnClickModal: false }).catch(() => {})
  }
}
let timer: ReturnType<typeof setInterval> | null = null
let stopped = false
let refreshGeneration = 0
let ownerGeneration = 0
let networkRefreshQueued = false
interface SystemScope { desktopId: string; connectionId: string; context: DesktopRequestContext; generation: number }
let stateScope: SystemScope | null = null
function isCurrent(scope: SystemScope) {
  return !stopped && ownerGeneration === scope.generation && store.isConnected && store.desktopId === scope.desktopId &&
    store.activeConnection?.connectionId === scope.connectionId && isDesktopRequestContextCurrent(scope.context)
}
const requestedSections = computed(() => props.compact ? [props.pin === 'wifi' ? 'network' : props.pin === 'resources' ? 'overview' : props.pin] : props.section ? [props.section === 'wifi' ? 'network' : props.section === 'resources' ? 'overview' : props.section] : ['overview', 'audio', 'network', 'bluetooth'])
async function refresh(manual = false, periodic = false) {
  if (!store.desktopId || !store.activeConnection || !store.isConnected || stopped || refreshing.value) return
  const desktopId = store.desktopId, connectionId = store.activeConnection.connectionId
  const scope = { desktopId, connectionId, context: captureDesktopRequestContext(), generation: ownerGeneration }
  const generation = ++refreshGeneration
  const accepts = () => generation === refreshGeneration && isCurrent(scope)
  refreshing.value = true
  error.value = ''
  const sections = requestedSections.value.filter(section => !periodic || section !== 'network')
  try {
    await Promise.all(sections.map(async (section) => {
      if (!['overview', 'audio', 'network', 'bluetooth'].includes(section || '')) return
      try {
        if (section === 'overview') { const state = await getSystemSectionState<SystemOverviewState>(desktopId, connectionId, 'overview', scope.context); if (accepts()) { overview.value = state; stateScope = scope } }
        if (section === 'audio') { const state = await getSystemSectionState<SystemAudioState>(desktopId, connectionId, 'audio', scope.context); if (accepts()) { audio.value = state; stateScope = scope } }
        if (section === 'network') { const state = await getSystemSectionState<SystemNetworkState>(desktopId, connectionId, 'network', scope.context); if (accepts()) { network.value = state; stateScope = scope } }
        if (section === 'bluetooth') { const state = await getSystemSectionState<SystemBluetoothState>(desktopId, connectionId, 'bluetooth', scope.context); if (accepts()) { bluetooth.value = state; stateScope = scope } }
      } catch (err) { if (accepts()) notifyError(err instanceof Error ? err.message : '无法读取系统状态', manual) }
    }))
  } finally {
    if (generation === refreshGeneration) {
      refreshing.value = false
      if (networkRefreshQueued) { networkRefreshQueued = false; void refresh() }
    }
  }
}
async function act(action: string, params: Record<string, unknown>, scope = stateScope, refreshAfter = true) {
  if (!scope || !isCurrent(scope) || pending.value || store.closePending) return false
  pending.value = true; error.value = ''
  try {
    const op = await executeSystemAction(scope.desktopId, scope.connectionId, { action, params }, scope.context)
    if (!isCurrent(scope)) return false
    store.upsertOperation(op)
    if (op.state === 'failed' || op.state === 'unknown') throw new Error(op.error?.message || '操作结果未知')
    if (refreshAfter) await refresh()
    return isCurrent(scope)
  } catch (err) { if (isCurrent(scope)) notifyError(err instanceof Error ? err.message : '操作失败', !props.compact); return false }
  finally { if (isCurrent(scope)) pending.value = false }
}
async function scanWifi() {
  const scope = stateScope, adapterId = wifiAdapter.value?.id
  if (!scope || !isCurrent(scope) || !adapterId || scanning.value || pending.value || refreshing.value || store.closePending) return
  cancelScanReads()
  const generation = scanGeneration
  scanning.value = true
  const accepts = () => generation === scanGeneration && isCurrent(scope) && (props.compact ? networkMenuOpen.value : wifiExpanded.value)
  const accepted = await act('network.scan', { adapterId }, scope, false)
  if (!accepts()) return
  if (!accepted) { cancelScanReads(); return }
  await refresh()
  if (!accepts()) return
  // RequestScan is asynchronous. Only this explicit scan gets bounded follow-up reads.
  const delays = [1500, 2500, 4000]
  const schedule = () => {
    const delay = delays.shift()
    if (delay === undefined || !accepts()) { cancelScanReads(); return }
    scanTimer = setTimeout(async () => {
      scanTimer = null
      if (!accepts()) return
      await refresh()
      if (accepts()) schedule()
    }, delay)
  }
  schedule()
}
function refreshNetworkMenu() {
  if (pending.value || refreshing.value || scanning.value || wifiConfirming.value) return
  if (network.value?.capability?.readable && wifiAdapter.value && wifiAdapter.value.enabled !== false && !wifiAdapter.value.hardwareBlocked) void scanWifi()
  else void refresh()
}
function mute() {
  const sink = audio.value?.defaultSink
  if (sink) void act('audio.set-mute', { sinkId: sink.id, sinkSerial: sink.serial, muted: !sink.muted })
}
function volume(event: Event) {
  const sink = audio.value?.defaultSink
  if (sink) void act('audio.set-volume', { sinkId: sink.id, sinkSerial: sink.serial, volumePercent: Number((event.target as HTMLInputElement).value) })
}
async function changeWifi(action: 'network.connect' | 'network.disconnect' | 'network.set-enabled') {
  const scope = stateScope
  const adapterId = wifiAdapter.value?.id
  const connectionId = store.activeConnection?.connectionId
  const selected = wifiNetwork.value
  const isSwitch = action === 'network.set-enabled'
  const originalEnabled = wifiAdapter.value?.enabled
  const supportsSwitch = () => network.value?.capability?.details?.networkSwitchTransactionVersion === 1 && typeof wifiAdapter.value?.enabled === 'boolean'
  if (!scope || !isCurrent(scope) || store.closePending || !adapterId || !connectionId || !wifiTransactionSupported.value || pending.value || scanning.value || wifiConfirming.value || refreshing.value || wifiAdapter.value?.hardwareBlocked || (!isSwitch && wifiAdapter.value?.enabled === false) || (isSwitch && !supportsSwitch())) return
  if (action === 'network.connect' && (!selected || !['open', 'wpa2-psk', 'wpa3-sae'].includes(selected.security))) return
  if (action === 'network.connect' && selected?.security !== 'open') {
    const bytes = new TextEncoder().encode(wifiPassword.value).length
    if (bytes < 8 || bytes > 63) { wifiPasswordError.value = '密码须为 8–63 字节。'; return }
  }
  const password = wifiPassword.value
  const remember = wifiRemember.value
  wifiConfirming.value = true
  try {
    try {
      await ElMessageBox.confirm('此操作可能中断当前 SSH。请先准备独立救援通道；连接后需及时核对并确认保留，否则目标将尝试自动回滚。', '网络变更风险', { confirmButtonText: '已准备救援通道，继续', cancelButtonText: '取消', closeOnClickModal: false })
    } catch { return }
    if (!isCurrent(scope)) return
    if (!wifiTransactionSupported.value || store.closePending || wifiAdapter.value?.hardwareBlocked || (!isSwitch && wifiAdapter.value?.enabled === false) || wifiAdapter.value?.id !== adapterId || (isSwitch && (!supportsSwitch() || wifiAdapter.value?.enabled !== originalEnabled)) || (action === 'network.connect' && (wifiNetwork.value?.networkId !== selected?.networkId || wifiNetwork.value?.security !== selected?.security))) { notifyError('目标或网络已变化，请重新选择。', !props.compact); return }
    wifiPassword.value = ''
    await act(action, action === 'network.connect' ? { adapterId, networkId: selected?.networkId, ...(selected?.security === 'open' ? {} : { password }), remember } : isSwitch ? { adapterId, enabled: !originalEnabled } : { adapterId }, scope)
  } finally { if (isCurrent(scope)) wifiConfirming.value = false }
}
function openSectionSettings(tab: string) {
  store.toggleLauncher(false)
  store.openAppWindow('settings', { initialTab: tab })
}
function openDiagnostics() {
  store.toggleLauncher(false)
  store.openAppWindow('diagnostics')
}
const tileCapability = computed(() => {
  if (props.section === 'wifi' || props.section === 'network') return network.value?.inventory?.capabilities.find(cap => cap.id === 'network.interfaces') || store.getCapability('network.interfaces')
  if (props.section === 'bluetooth') return bluetooth.value?.capability || store.getCapability('bluetooth')
  if (props.section === 'audio') return audio.value?.capability || store.getCapability('audio')
  return null
})
const tileUnavailable = computed(() => {
  if (!store.isConnected) return true
  const cap = tileCapability.value
  if (!cap) return false
  return cap.state !== 'available' && cap.state !== 'probing'
})
function syncTimer() {
  if (timer) { clearInterval(timer); timer = null }
  if (requestedSections.value.some(section => section !== 'network')) timer = setInterval(() => { void refresh(false, true) }, 5000)
}
onMounted(() => { void refresh(); syncTimer() })
defineExpose({ refresh })
watch(() => [props.section, props.pin, props.compact, store.configurationIdentity, store.desktopId, store.activeConnection?.connectionId, store.isConnected], () => {
  cancelScanReads(); networkRefreshQueued = false; networkMenuOpen.value = false; wifiExpanded.value = false; wifiPasswordError.value = ''
  refreshGeneration++; ownerGeneration++; stateScope = null; pending.value = false; refreshing.value = false; wifiConfirming.value = false
  overview.value = null; audio.value = null; network.value = null; bluetooth.value = null; bluetoothAdapterId.value = ''; wifiAdapterId.value = ''; wifiNetworkId.value = ''; wifiPassword.value = ''; wifiRemember.value = false; error.value = ''
  void refresh(); syncTimer()
}, { flush: 'sync' })
watch(networkMenuOpen, open => {
  stopNetworkMenuTimer()
  if (open) {
    void refresh()
    // Auto refresh only serves the Wi-Fi network list; skip entirely when wireless is unusable.
    networkMenuTimer = setInterval(() => {
      if (!networkMenuOpen.value || !store.isConnected || store.closePending || pending.value || refreshing.value || scanning.value || wifiConfirming.value) return
      const wifiUsable = network.value?.capability?.readable && !!wifiAdapter.value && wifiAdapter.value.enabled !== false && !wifiAdapter.value.hardwareBlocked
      if (wifiUsable) void refresh()
    }, 30000)
    void nextTick(() => { if (networkMenuOpen.value) networkMenuPanel.value?.focus() })
  } else {
    const hadFocus = networkMenuPanel.value?.contains?.(document.activeElement)
    cancelScanReads(); clearWifiSelection()
    if (hadFocus) networkMenuButton.value?.focus()
  }
})
watch(wifiExpanded, open => { if (!open) { cancelScanReads(); clearWifiSelection() } })
// Compare each identity field, not a new array reference on every list refresh.
watch([() => wifiAdapter.value?.id, () => wifiNetwork.value?.networkId, () => wifiNetwork.value?.security], () => { wifiPassword.value = ''; wifiRemember.value = false; wifiPasswordError.value = '' })
watch(wifiPassword, () => { wifiPasswordError.value = '' })
watch(() => store.operations.filter(op => op.connectionId === store.activeConnection?.connectionId &&
  ['network.connect', 'network.disconnect', 'network.set-enabled', 'network.confirm', 'network.rollback'].includes(op.kind) &&
  ['awaiting-user', 'succeeded', 'failed', 'cancelled', 'interrupted', 'unknown'].includes(op.state))
  .map(op => `${op.operationId}:${op.state}`).sort().join('|'), (value, previous) => {
  if (!value || value === previous || !stateScope || !isCurrent(stateScope) || !requestedSections.value.includes('network')) return
  if (refreshing.value) networkRefreshQueued = true
  else void refresh()
})
onBeforeUnmount(() => { stopped = true; refreshGeneration++; cancelScanReads(); stopNetworkMenuTimer(); if (timer) clearInterval(timer) })
</script>
<template>
  <div class="system-controls" :class="{ 'is-compact': compact, 'is-tile': tile, 'is-tile-unavailable': tile && tileUnavailable }">
    <template v-if="compact">
      <button v-if="pin === 'resources'" class="resource-capsule tray-control" type="button" :title="error || '目标服务器 CPU / 内存使用率 · 点击打开环境诊断'" :aria-label="`CPU ${overview?.cpuPercent ?? '未知'}%，内存 ${overview?.memory?.usedPercent ?? '未知'}%`" @click="openDiagnostics"><DesktopIcon name="resources" :size="17" /><span>CPU {{ overview?.cpuPercent == null ? '—' : Math.round(overview.cpuPercent) }}%<small>RAM {{ overview?.memory?.usedPercent == null ? '—' : Math.round(overview.memory.usedPercent) }}%</small></span></button>
      <button v-else-if="pin === 'audio'" class="tray-control" type="button" :disabled="!audio?.defaultSink || !audio?.capability?.writable || pending || !store.isConnected || store.closePending" :title="error || `目标音量 ${audio?.defaultSink?.volumePercent ?? '未知'}% · ${audio?.defaultSink?.muted ? '点击取消静音' : '点击静音'}`" :aria-label="audio?.defaultSink?.muted ? '取消目标静音' : '将目标静音'" :aria-pressed="!!audio?.defaultSink?.muted" @click="mute"><DesktopIcon :name="audio?.defaultSink?.muted ? 'muted' : 'audio'" :size="19" /></button>
      <ElPopover v-else-if="pin === 'wifi'" v-model:visible="networkMenuVisible" trigger="click" role="group" placement="top-end" :width="380" :teleported="false" popper-class="desktop-network-popover">
        <template #reference><button ref="networkMenuButton" class="tray-control" type="button" :title="error ? '网络暂不可用，请前往环境诊断。' : `网络 · ${networkDescription}`" aria-label="打开网络菜单" aria-haspopup="dialog" :aria-expanded="networkMenuOpen" :aria-controls="networkMenuId" :disabled="!store.isConnected || store.closePending"><DesktopIcon :name="trayNetworkIcon" :size="19" /></button></template>
        <div v-if="networkMenuOpen" :id="networkMenuId" ref="networkMenuPanel" class="network-quick-menu" role="dialog" aria-label="网络快捷菜单" :aria-modal="false" tabindex="-1" @keydown.esc.stop="networkMenuVisible = false">
          <header><h3>网络</h3><div class="network-menu-tools">
            <button type="button" aria-label="刷新网络信息" title="刷新网络信息" :disabled="refreshing || pending || scanning || wifiConfirming" @click="refreshNetworkMenu"><DesktopIcon :name="refreshing || scanning ? 'loader' : 'refresh'" :size="18" :class="{ 'is-spinning': refreshing || scanning }" /></button>
            <button type="button" aria-label="网络设置" title="网络设置" :disabled="wifiConfirming" @click="networkMenuOpen = false; openSectionSettings('network')"><DesktopIcon name="settings" :size="18" /></button>
            <button type="button" aria-label="环境诊断" title="环境诊断" :disabled="wifiConfirming" @click="networkMenuOpen = false; openDiagnostics()"><DesktopIcon name="resources" :size="18" /></button>
          </div></header>
          <p v-if="error" role="status">网络暂不可用，请前往环境诊断。</p>
          <section class="network-wired" aria-label="有线网络"><h4><DesktopIcon name="ethernet" :size="18" />有线</h4>
            <p v-for="item in wiredInterfaces" :key="item.id" class="network-wired-link"><strong>{{ item.name }}</strong><span>{{ networkInterfaceTags(item)[2]?.label }}</span><code>{{ usefulAddresses(item).map(address => address.address).join(' · ') || (item.addresses.length ? '其他地址已收起' : '无可用 IP') }}</code></p>
            <p v-if="!wiredInterfaces.length">{{ network?.inventory?.capabilities.find(cap => cap.id === 'network.interfaces')?.readable ? '未发现有线网卡。' : '有线网络暂不可用，请前往环境诊断。' }}</p>
          </section>
          <WifiConnectionPanel quick :state="network" v-model:adapter-id="wifiAdapterId" v-model:network-id="wifiNetworkId" v-model:password="wifiPassword" v-model:remember="wifiRemember" :busy="pending || wifiConfirming || refreshing || !store.isConnected || store.closePending" :scanning="scanning" :password-error="wifiPasswordError" @connect="changeWifi('network.connect')" @disconnect="changeWifi('network.disconnect')" @toggle="changeWifi('network.set-enabled')" />
        </div>
      </ElPopover>
      <button v-else class="tray-control" type="button" aria-label="打开蓝牙设置" @click="openSectionSettings('bluetooth')"><DesktopIcon name="bluetooth" :size="18" /></button>
    </template>
    <template v-else-if="tile">
      <div class="tile-summary" :class="`is-size-${effectiveTileSize}`">
        <template v-if="section === 'resources'">
          <div v-if="effectiveTileSize === '1x1'" class="tile-res-compact" @click="openDiagnostics">
            <span class="res-kv"><em>CPU</em><strong>{{ cpuRounded == null ? '—' : `${cpuRounded}%` }}</strong></span>
            <span class="res-kv"><em>RAM</em><strong>{{ ramRounded == null ? '—' : `${ramRounded}%` }}</strong></span>
          </div>
          <div v-else-if="effectiveTileSize === '2x1'" class="tile-res-wide">
            <div class="res-bars">
              <div class="res-bar-item">
                <div class="res-bar-head"><span>CPU</span><strong>{{ cpuRounded == null ? '—' : `${cpuRounded}%` }}</strong></div>
                <div class="res-bar-track"><div class="res-bar-fill" :style="{ width: `${cpuRounded ?? 0}%` }" /></div>
              </div>
              <div class="res-bar-item">
                <div class="res-bar-head"><span>内存</span><strong>{{ ramRounded == null ? '—' : `${ramRounded}%` }}</strong></div>
                <div class="res-bar-track"><div class="res-bar-fill" :style="{ width: `${ramRounded ?? 0}%` }" /></div>
              </div>
            </div>
            <div class="tile-meta-foot">
              <small>{{ overview?.memory ? `${formatBytes(overview.memory.usedBytes)} / ${formatBytes(overview.memory.totalBytes)}` : '内存待采样' }} · 1m负载 {{ overview?.loadAvg?.[0] ?? '—' }}</small>
            </div>
          </div>
          <div v-else class="tile-res-large">
            <div class="res-bar-item">
              <div class="res-bar-head"><span>CPU 使用率</span><strong>{{ cpuRounded == null ? '—' : `${cpuRounded}%` }}</strong></div>
              <div class="res-bar-track"><div class="res-bar-fill" :style="{ width: `${cpuRounded ?? 0}%` }" /></div>
            </div>
            <div class="res-bar-item">
              <div class="res-bar-head">
                <span>内存占用</span>
                <strong>{{ ramRounded == null ? '—' : `${ramRounded}%` }} ({{ overview?.memory ? `${formatBytes(overview.memory.usedBytes)} / ${formatBytes(overview.memory.totalBytes)}` : '—' }})</strong>
              </div>
              <div class="res-bar-track"><div class="res-bar-fill" :style="{ width: `${ramRounded ?? 0}%` }" /></div>
            </div>
            <div class="res-load-grid">
              <div class="res-load-cell"><small>1m 负载</small><strong>{{ overview?.loadAvg?.[0] ?? '—' }}</strong></div>
              <div class="res-load-cell"><small>5m 负载</small><strong>{{ overview?.loadAvg?.[1] ?? '—' }}</strong></div>
              <div class="res-load-cell"><small>15m 负载</small><strong>{{ overview?.loadAvg?.[2] ?? '—' }}</strong></div>
            </div>
            <div class="tile-meta-foot">
              <small>{{ overview?.observedAt ? `采样 ${new Date(overview.observedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}` : '等待实时采样' }}</small>
            </div>
          </div>
        </template>

        <template v-else-if="section === 'audio'">
          <div v-if="effectiveTileSize === '1x1'" class="tile-compact-stat">
            <strong class="tile-val">{{ audio?.defaultSink ? (audio.defaultSink.muted ? '已静音' : `${audio.defaultSink.volumePercent ?? 0}%`) : '无输出' }}</strong>
            <button v-if="audio?.defaultSink && audio?.capability?.writable" type="button" class="tile-detail-btn" :disabled="pending" @click.stop="mute">{{ audio.defaultSink.muted ? '恢复' : '静音' }}</button>
          </div>
          <div v-else-if="effectiveTileSize === '2x1'" class="tile-status-row">
            <strong class="tile-val">{{ audio?.defaultSink ? `${audio.defaultSink.name} · ${audio.defaultSink.volumePercent ?? 0}%` : '无输出设备' }}</strong>
            <div v-if="audio?.defaultSink && audio?.capability?.writable" class="tile-audio-inline">
              <button type="button" :disabled="pending" @click.stop="mute">{{ audio.defaultSink.muted ? '取消静音' : '静音' }}</button>
              <input type="range" min="0" max="100" :value="audio.defaultSink.volumePercent ?? 0" :disabled="pending" aria-label="目标音量" @change="volume" @pointerdown.stop />
            </div>
          </div>
          <div v-else class="tile-status-row">
            <strong class="tile-val">{{ audio?.defaultSink ? audio.defaultSink.name : '未检测到默认输出设备' }}</strong>
            <small>{{ audio?.defaultSink ? `当前音量 ${audio.defaultSink.volumePercent ?? 0}% · ${audio.defaultSink.muted ? '静音中' : '正常输出'}` : '目标用户会话音频不可用' }}</small>
            <div v-if="audio?.defaultSink && audio?.capability?.writable" class="tile-audio-inline">
              <button type="button" :disabled="pending" @click.stop="mute">{{ audio.defaultSink.muted ? '取消静音' : '静音' }}</button>
              <input type="range" min="0" max="100" :value="audio.defaultSink.volumePercent ?? 0" :disabled="pending" aria-label="目标音量" @change="volume" @pointerdown.stop />
            </div>
          </div>
        </template>

        <template v-else-if="section === 'wifi'">
          <button v-if="effectiveTileSize === '1x1'" type="button" class="tile-compact-stat" aria-label="打开网络设置" @click="openSectionSettings('network')">
            <strong class="tile-val">{{ networkSummary }}</strong>
            <small>{{ primaryNetwork ? `${primaryNetwork.medium} · ${primaryNetwork.name}` : '网络设置' }}</small>
          </button>
          <div v-else class="tile-network" :class="{ 'is-detailed': effectiveTileSize === '2x2' }">
            <div v-if="effectiveTileSize === '2x1'" class="tile-network-links">
              <div v-for="link in networkLinks.slice(0, 2)" :key="link.id" class="tile-network-link">
                <span class="tile-network-identity">{{ link.medium }} · {{ link.name }}</span>
                <span class="tile-network-address"><small>{{ link.family }}</small><strong class="tile-val">{{ link.ip }}</strong></span>
              </div>
            </div>
            <template v-else-if="primaryNetwork">
              <strong class="tile-network-identity">{{ primaryNetwork.medium }} · {{ primaryNetwork.name }}</strong>
              <dl class="tile-network-fields">
                <div v-for="[label, value] in primaryNetwork.fields" :key="label"><dt>{{ label }}</dt><dd>{{ value ?? '未取得' }}</dd></div>
              </dl>
              <small v-if="networkLinks[1]" class="tile-network-secondary">{{ networkLinks[1].medium }} · {{ networkLinks[1].name }} · {{ networkLinks[1].family }} {{ networkLinks[1].ip }}</small>
            </template>
            <strong v-if="!primaryNetwork" class="tile-val" role="status">{{ networkSummary }}</strong>
            <small v-if="networkLinks.length > 2" class="tile-network-secondary">另 {{ networkLinks.length - 2 }} 张活动网卡</small>
          </div>
        </template>

        <template v-else-if="section === 'bluetooth'">
          <div v-if="effectiveTileSize === '1x1'" class="tile-compact-stat" @click="openSectionSettings('bluetooth')">
            <strong class="tile-val">{{ bluetooth?.adapters?.length ? (bluetoothAdapter?.powered ? '已开启' : '已关闭') : '无设备' }}</strong>
          </div>
          <div v-else-if="effectiveTileSize === '2x1'" class="tile-status-row">
            <strong class="tile-val">{{ bluetooth?.adapters?.length ? (bluetoothAdapter?.powered ? '已开启' : '已关闭') : '无蓝牙适配器' }}</strong>
            <div class="tile-meta-foot">
              <small>已连接 {{ connectedBluetoothCount }} 台 / 发现 {{ bluetooth?.devices?.length ?? 0 }} 台</small>
            </div>
          </div>
          <div v-else class="tile-status-row">
            <strong class="tile-val">{{ bluetooth?.adapters?.length ? `${bluetoothAdapter?.name || '默认适配器'} · ${bluetoothAdapter?.powered ? '已开启' : '已关闭'}` : '无蓝牙适配器' }}</strong>
            <small>已连接 {{ connectedBluetoothCount }} 台 · 已发现 {{ bluetooth?.devices?.length ?? 0 }} 台设备</small>
            <small v-if="bluetoothAdapter?.address">地址：{{ bluetoothAdapter.address }}</small>
          </div>
        </template>
      </div>
    </template>
    <template v-else>
    <template v-if="(!compact && (!section || section === 'resources')) || pin === 'resources'">
      <span>CPU {{ overview?.cpuPercent == null ? '未知' : `${overview.cpuPercent}%` }} · 内存 {{ overview?.memory?.usedPercent == null ? '未知' : `${overview.memory.usedPercent}%` }}</span>
      <small v-if="!compact">负载 {{ overview?.loadAvg?.join(' / ') ?? '未知' }}</small>
    </template>
    <template v-if="(!compact && (!section || section === 'audio')) || pin === 'audio'">
      <button type="button" :disabled="!audio?.defaultSink || !audio?.capability?.writable || pending" @click="mute">{{ audio?.defaultSink?.muted ? '取消静音' : '静音' }} {{ audio?.defaultSink?.volumePercent ?? '—' }}%</button>
      <label v-if="!compact">音量 <input type="range" min="0" max="100" :value="audio?.defaultSink?.volumePercent ?? 0" :disabled="!audio?.defaultSink || !audio?.capability?.writable || pending" @change="volume" /></label>
      <small v-if="!compact && !audio?.defaultSink">{{ audio?.capability?.reasonCode || '未检测到输出设备' }}</small>
      <SystemGuidancePanel v-if="!compact && (!audio?.capability?.writable || !audio?.defaultSink)" section="audio" :capability="audio?.capability" @refreshed="refresh" />
    </template>
    <template v-if="(!compact && (!section || section === 'wifi' || section === 'network')) || pin === 'wifi'">
      <NetworkInfoPanel v-if="!compact" :state="network" :refreshing="refreshing" @refresh="refresh(true)" />
      <section v-if="!compact" class="wifi-operations">
      <button type="button" class="wifi-operations-toggle" :aria-expanded="wifiExpanded" :aria-controls="wifiControlsId" @click="wifiExpanded = !wifiExpanded">Wi-Fi 连接</button>
      <div v-show="wifiExpanded" :id="wifiControlsId">
      <template v-if="wifiExpanded">
      <WifiConnectionPanel :state="network" v-model:adapter-id="wifiAdapterId" v-model:network-id="wifiNetworkId" v-model:password="wifiPassword" v-model:remember="wifiRemember" :busy="pending || wifiConfirming || refreshing || !store.isConnected || store.closePending" :scanning="scanning" :password-error="wifiPasswordError" @scan="scanWifi" @connect="changeWifi('network.connect')" @disconnect="changeWifi('network.disconnect')" @diagnostics="openDiagnostics" />
      </template>
      </div>
      </section>
    </template>
    <template v-if="(!compact && (!section || section === 'bluetooth')) || pin === 'bluetooth'">
      <button type="button" disabled :title="bluetooth?.capability?.reasonCode || '请在完整面板操作蓝牙'">蓝牙 {{ bluetooth?.adapters?.[0]?.powered == null ? '未知' : bluetooth.adapters[0].powered ? '开启' : '关闭' }}</button>
      <div v-if="!compact && bluetooth?.capability?.readable" class="device-list">
        <p v-if="!bluetooth.adapters.length">未发现蓝牙适配器。</p>
        <template v-else><label>蓝牙适配器 <select v-model="bluetoothAdapterId"><option value="">默认适配器</option><option v-for="adapter in bluetooth.adapters" :key="adapter.id" :value="adapter.id">{{ adapter.name }} · {{ adapter.address }}</option></select></label>
          <p>状态：{{ bluetoothAdapter?.powered == null ? '未知' : bluetoothAdapter.powered ? '开启' : '关闭' }}；发现状态：{{ bluetoothAdapter?.discovering == null ? '未知' : bluetoothAdapter.discovering ? '扫描中' : '未扫描' }}</p>
          <button v-if="bluetooth.capability.details?.powerControlSupported && bluetoothAdapter?.powered != null" type="button" :disabled="pending" @click="act('bluetooth.set-enabled', { adapterId: bluetoothAdapter?.id, enabled: !bluetoothAdapter?.powered })">{{ bluetoothAdapter?.powered ? '关闭蓝牙' : '开启蓝牙' }}</button>
          <template v-if="bluetooth.capability.details?.discoverySupported"><button type="button" :disabled="pending || !bluetoothAdapter?.powered" @click="act('bluetooth.scan-start', { adapterId: bluetoothAdapter?.id })">开始扫描（30 秒）</button><button type="button" :disabled="pending" @click="act('bluetooth.scan-stop', { adapterId: bluetoothAdapter?.id })">停止本次扫描</button></template>
          <p v-for="device in bluetooth.devices.filter((item) => !item.adapterId || item.adapterId === bluetoothAdapter?.id)" :key="device.id">{{ device.name || device.address }} · {{ device.paired == null ? '配对状态未知' : device.paired ? '已配对' : '未配对' }} · {{ device.connected == null ? '连接状态未知' : device.connected ? '已连接' : '未连接' }}
            <button v-if="device.paired === false && bluetooth.capability.details?.pairSupported" type="button" :disabled="pending || !bluetoothAdapter?.powered" @click="act('bluetooth.pair', { adapterId: bluetoothAdapter?.id, deviceId: device.id })">配对</button>
            <button v-if="device.paired && device.connected != null && bluetooth.capability.details?.pairedDeviceActionsSupported" type="button" :disabled="pending || !bluetoothAdapter?.powered" @click="act(device.connected ? 'bluetooth.disconnect' : 'bluetooth.connect', { adapterId: bluetoothAdapter?.id, deviceId: device.id })">{{ device.connected ? '断开' : '连接' }}</button>
          </p>
        </template>
      </div>
      <small v-if="!compact">{{ bluetooth?.capability?.details?.pairSupported === false ? '蓝牙配对依赖不可用；可尝试对已配对设备执行上方操作。' : bluetooth?.capability?.details?.pairSupported ? '配对不等于已连接；音频输出还取决于目标用户会话。' : bluetooth?.capability?.reasonCode || '请先检测设备能力。' }}</small>
      <SystemGuidancePanel v-if="!compact" section="bluetooth" :capability="bluetooth?.capability" @refreshed="refresh" />
    </template>
    </template>
  </div>
</template>
<style scoped>
.system-controls { display:flex; flex-wrap:wrap; gap:8px; align-items:center; font-size:12px; color:var(--color-text-secondary); }
.wifi-operations { width:100%; padding-top:12px; border-top:1px solid var(--color-border); }
.wifi-operations-toggle { font-size:14px; font-weight:600; }
.network-quick-menu { max-height:min(620px, calc(100dvh - 100px)); overflow:auto; color:var(--color-text); font-size:14px; }
.network-quick-menu > header, .network-menu-tools { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px; }
.network-quick-menu h3 { margin:0; font-size:16px; }
.network-quick-menu button { min-height:36px; padding:6px 10px; border:1px solid var(--color-border); border-radius:4px; background:var(--color-surface); color:var(--color-text); cursor:pointer; }
.network-menu-tools button { display:grid; place-items:center; width:36px; padding:6px; }
.network-menu-tools .is-spinning { animation: network-icon-spin 1s linear infinite; }
@keyframes network-icon-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
.network-wired { padding:8px 0 12px; margin-bottom:4px; border-bottom:1px solid var(--color-border); }
.network-wired h4 { display:flex; align-items:center; gap:8px; margin:8px 0; font-size:14px; }
.network-wired p { margin:8px 0; }
.network-wired-link { display:flex; flex-wrap:wrap; gap:4px 8px; }
.network-wired-link > span { color:var(--color-text-secondary); font-size:12px; }
.network-wired-link code { flex-basis:100%; overflow-wrap:anywhere; color:var(--color-text); user-select:text; -webkit-user-select:text; }
.network-quick-menu button:focus-visible, .tray-control:focus-visible { outline:2px solid var(--color-accent); outline-offset:2px; }
:global(.desktop-network-popover.el-popover) { max-width:calc(100vw - 24px); border:1px solid var(--color-border-hover); background:var(--color-surface); color:var(--color-text); box-shadow:var(--color-card-shadow); padding:12px; }
:global(.desktop-network-popover .el-popper__arrow::before) { background:var(--color-surface); border-color:var(--color-border-hover); }
.system-controls small { display:block; color:var(--color-text-muted); font-size:11px; }
.system-controls p[role="alert"] { margin:0; padding:8px; border:1px solid var(--color-border-hover); color:var(--color-text); }
.system-controls:not(.is-compact) button { min-height:36px; padding:6px 10px; border:1px solid var(--color-border); border-radius:5px; background:var(--color-surface); color:var(--color-text); cursor:pointer; }
.system-controls button:hover:not(:disabled) { background:var(--color-accent-soft); }.system-controls button:disabled { cursor:not-allowed; opacity:.65; }
.system-controls:not(.is-compact) input:not([type="range"]):not([type="checkbox"]),.system-controls select { width:100%; min-height:36px; margin-top:4px; padding:5px 8px; border:1px solid var(--color-border-hover); border-radius:4px; background:var(--color-surface); color:var(--color-text); }
.device-list { flex-basis:100%; }.device-list p { margin:6px 0; overflow-wrap:anywhere; }.device-list label { display:block; margin:8px 0; }.device-list button { margin:3px; }
.is-compact { flex-wrap:nowrap; gap:0; flex:none; color:var(--color-text); }
.tray-control { display:grid; place-items:center; min-width:34px; height:40px; padding:0 6px; border:1px solid transparent; border-radius:4px; background:transparent; color:inherit; cursor:pointer; }
.tray-control:hover { border-color:var(--color-border); background:var(--color-accent-soft); }
.resource-capsule { display:inline-flex; align-items:center; gap:5px; font-variant-numeric:tabular-nums; font-size:11px; line-height:1.3; white-space:nowrap; }.resource-capsule small { font-size:10px; margin-left:4px; }
.is-tile { width:100%; flex:1; min-height:0; align-items:stretch; overflow:hidden; }
.is-tile button { border:0 !important; border-color:transparent !important; }
.tile-summary { display:flex; flex-direction:column; justify-content:space-between; gap:8px; width:100%; flex:1; }
.tile-status-row { display:flex; flex-direction:column; gap:6px; flex:1; }
.tile-val { font-size:13px; font-weight:600; color:var(--color-heading); overflow-wrap:anywhere; }
.tile-compact-stat { display:flex; flex-direction:column; justify-content:space-between; gap:6px; flex:1; cursor:pointer; }
.tile-res-compact { display:flex; flex-direction:column; justify-content:center; gap:6px; flex:1; cursor:pointer; font-variant-numeric:tabular-nums; }
.res-kv { display:flex; justify-content:space-between; align-items:baseline; gap:4px; }
.res-kv em { font-style:normal; font-size:11px; color:var(--color-text-muted); }
.res-kv strong { font-size:14px; font-weight:600; color:var(--color-heading); }
.tile-res-wide, .tile-res-large { display:flex; flex-direction:column; justify-content:space-between; gap:8px; flex:1; font-variant-numeric:tabular-nums; }
.res-bars { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:10px; }
.res-bar-item { display:flex; flex-direction:column; gap:4px; min-width:0; }
.res-bar-head { display:flex; justify-content:space-between; align-items:baseline; gap:6px; font-size:12px; color:var(--color-text-secondary); }
.res-bar-head strong { color:var(--color-heading); font-weight:600; }
.res-bar-track { height:6px; border-radius:4px; background:var(--color-background-mute); overflow:hidden; }
.res-bar-fill { height:100%; border-radius:4px; background:var(--color-accent); }
.res-load-grid { display:grid; grid-template-columns:repeat(3, minmax(0, 1fr)); gap:6px; }
.res-load-cell { padding:6px 8px; border-radius:4px; background:var(--color-surface); display:flex; flex-direction:column; gap:2px; }
.res-load-cell strong { font-size:13px; color:var(--color-heading); }
.tile-meta-foot { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:6px; margin-top:auto; }
.tile-audio-inline { display:flex; align-items:center; gap:8px; margin-top:4px; }
.tile-audio-inline input[type="range"] { flex:1; min-width:0; }
.tile-detail-btn { min-height:28px !important; padding:4px 10px !important; font-size:12px; border:0 !important; background:var(--color-surface) !important; }
.tile-network { display:flex; flex-direction:column; gap:8px; min-width:0; flex:1; }
.tile-network-links { display:grid; grid-template-columns:repeat(auto-fit, minmax(min(100%, 140px), 1fr)); gap:8px 12px; }
.tile-network-link { display:flex; flex-direction:column; gap:4px; min-width:0; }
.tile-network-identity { color:var(--color-text-secondary); font-size:12px; overflow-wrap:anywhere; }
.tile-network-address { display:flex; align-items:baseline; flex-wrap:wrap; gap:4px 8px; }
.tile-network-address small { font-size:12px; }
.tile-network-fields { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:8px 12px; margin:0; }
.tile-network-fields > div { min-width:0; }
.tile-network-fields dt { margin-bottom:4px; font-size:12px; color:var(--color-text-secondary); }
.tile-network-fields dd { margin:0; font-size:13px; color:var(--color-heading); overflow-wrap:anywhere; white-space:pre-line; }
.tile-network-secondary { overflow-wrap:anywhere; }
.tile-network-actions { justify-content:flex-end; }
.tile-network-actions > small { margin-right:auto; }
.tile-network button:focus-visible, .tile-compact-stat:focus-visible { outline:2px solid var(--color-accent); outline-offset:2px; }
@media (pointer:coarse) {
  .system-controls:not(.is-tile) :is(button,input:not([type=checkbox]),select) { min-height:44px; min-width:44px; }
  .system-controls:not(.is-tile) :is(input,select) { max-width:100%; font-size:16px; }
}
</style>
