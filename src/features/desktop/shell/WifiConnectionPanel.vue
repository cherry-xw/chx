<script setup lang="ts">
import { computed, useId } from 'vue'
import type { SystemNetworkState } from '@/api/desktop'
import DesktopIcon from './DesktopIcon.vue'
import NetworkFields from './NetworkFields.vue'

const props = defineProps<{ state: SystemNetworkState | null; busy: boolean; scanning: boolean; passwordError: string; quick?: boolean }>()
const adapterId = defineModel<string>('adapterId', { required: true })
const networkId = defineModel<string>('networkId', { required: true })
const password = defineModel<string>('password', { required: true })
const remember = defineModel<boolean>('remember', { required: true })
const emit = defineEmits<{ scan: []; connect: []; disconnect: []; diagnostics: []; toggle: [] }>()
const errorId = useId()
const adapter = computed(() => props.state?.adapters.find(item => item.id === adapterId.value) || props.state?.adapters[0])
const networks = computed(() => (props.state?.networks || []).filter(item => !item.adapterId || item.adapterId === adapter.value?.id)
  .slice().sort((a, b) => Number(b.connected) - Number(a.connected) || b.signal - a.signal || a.ssidDisplay.localeCompare(b.ssidDisplay) || a.networkId.localeCompare(b.networkId)))
const selected = computed(() => networks.value.find(item => item.networkId === networkId.value))
const protectedChanges = computed(() => props.state?.capability?.readable && props.state.capability.writable && props.state.capability.details?.checkpointTransactionVersion === 1)
const blocked = computed(() => adapter.value?.hardwareBlocked === true || adapter.value?.enabled === false)
const switchSupported = computed(() => protectedChanges.value && props.state?.capability.details?.networkSwitchTransactionVersion === 1 && typeof adapter.value?.enabled === 'boolean' && !adapter.value.hardwareBlocked)
const supported = (security: string) => ['open', 'wpa2-psk', 'wpa3-sae'].includes(security)
function resetSelection() { networkId.value = ''; password.value = ''; remember.value = false }
function choose(id: string) { password.value = ''; remember.value = false; networkId.value = id }
</script>

<template>
  <section class="wifi-panel" aria-label="Wi-Fi 连接">
    <header><h4><DesktopIcon v-if="quick" name="wifi" :size="18" />Wi-Fi</h4>
      <span v-if="quick" class="wifi-power"><span>{{ typeof adapter?.enabled !== 'boolean' ? '状态未知' : adapter.enabled ? '已开启' : '已关闭' }}</span><button type="button" class="wifi-switch" role="switch" aria-label="Wi-Fi 开关" :aria-checked="adapter?.enabled === true" :disabled="busy || scanning || !switchSupported" @click="emit('toggle')"><span /></button></span>
      <button v-else-if="state?.capability?.readable && adapter" type="button" :disabled="busy || scanning || blocked" @click="emit('scan')">{{ scanning ? '正在扫描 Wi-Fi…' : '请求扫描 Wi-Fi' }}</button>
    </header>
    <p v-if="!state" role="status">正在读取无线网络…</p>
    <template v-else-if="state.capability?.readable">
      <p v-if="!state.adapters.length">{{ quick ? 'Wi-Fi 暂不可用，请前往环境诊断。' : '未发现 NetworkManager 管理的无线设备。' }}</p>
      <template v-else>
        <label v-if="state.adapters.length > 1">无线适配器<select v-model="adapterId" :disabled="busy || scanning" @change="resetSelection"><option value="">默认适配器</option><option v-for="item in state.adapters" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
        <p v-if="quick && adapter?.currentNetwork" class="wifi-current">{{ adapter.currentNetwork.ssidDisplay }} · {{ adapter.ipAddresses.join(' · ') || '无可用 IP' }}</p>
        <NetworkFields v-else-if="!quick && adapter" :rows="[['无线网卡', adapter.name], ['当前网络', adapter.currentNetwork?.ssidDisplay || '未连接或未知'], ['IP 地址', adapter.ipAddresses.join(' · ') || '无可用地址']]" />
        <p v-if="quick && (!switchSupported || !protectedChanges || blocked)" role="status">{{ !protectedChanges || blocked ? 'Wi-Fi 控制暂不可用，请前往环境诊断。' : 'Wi-Fi 开关暂不可用，请前往环境诊断。' }}</p>
        <p v-else-if="blocked">{{ adapter?.hardwareBlocked ? '无线设备被硬件开关阻断。' : '无线设备未启用。' }}请在目标主机核对。</p>
        <p v-if="!networks.length">{{ quick ? '暂无无线网络，请手动刷新。' : '尚无可用无线网络结果；可手动请求扫描。' }}</p>
        <ul v-else class="wifi-networks" aria-label="可用无线网络">
          <li v-for="item in networks" :key="item.networkId">
            <button type="button" :aria-label="`选择 ${item.ssidDisplay}`" :aria-pressed="networkId === item.networkId" :disabled="busy || blocked || !supported(item.security)" @click="choose(item.networkId)">
              <DesktopIcon name="wifi" :size="18" /><span><strong>{{ item.ssidDisplay }}</strong><small>{{ item.security }} · 信号 {{ item.signal }}%{{ item.connected ? ' · 已连接' : '' }}{{ supported(item.security) ? '' : quick ? ' · 暂不可用' : ' · 暂不支持此认证方式' }}</small></span>
            </button>
          </li>
        </ul>
        <form v-if="protectedChanges && adapter" @submit.prevent="emit('connect')">
          <p v-if="selected">连接到 <strong>{{ selected.ssidDisplay }}</strong></p>
          <label v-if="selected && selected.security !== 'open'">网络密码<input v-model="password" type="password" autocomplete="off" required :disabled="busy" :aria-invalid="!!passwordError" :aria-describedby="passwordError ? errorId : undefined" /></label>
          <p v-if="passwordError" :id="errorId" role="alert">{{ passwordError }}</p>
          <label v-if="selected" class="wifi-remember"><input v-model="remember" type="checkbox" :disabled="busy" />记住此网络（凭据由目标 NetworkManager 保存）</label>
          <div class="wifi-actions"><button type="submit" :disabled="busy || blocked || !selected || !supported(selected.security)">连接</button><button type="button" :disabled="busy || blocked || !adapter.currentNetwork" @click="emit('disconnect')">断开</button></div>
          <small>网络变更须先确认风险，并由 checkpoint 保护。连接后在任务中心确认保留。</small>
        </form>
      </template>
    </template>
    <p v-else>{{ quick ? 'Wi-Fi 暂不可用，请前往环境诊断。' : 'Wi-Fi 读取暂不可用；有线及基础网络信息不受影响。' }}</p>
    <template v-if="!quick && state && !protectedChanges"><p>{{ state.capability?.reasonCode || '缺少可写能力或 checkpoint 回滚保护，暂不能安全切换网络。' }}</p><button type="button" @click="emit('diagnostics')">查看 Wi-Fi 能力诊断</button></template>
  </section>
</template>

<style scoped>
.wifi-panel { width:100%; min-width:0; color:var(--color-text); font-size:14px; line-height:1.5; }
header, .wifi-actions { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px; }
h4 { margin:8px 0; font-size:14px; } p { margin:8px 0; overflow-wrap:anywhere; }
h4, .wifi-power { display:flex; align-items:center; gap:8px; }
.wifi-power { font-size:12px; color:var(--color-text-secondary); }
button.wifi-switch { display:flex; align-items:center; width:36px; min-height:28px; padding:4px; border-radius:12px; background:var(--color-background-mute); border-color:var(--color-border-hover); }
.wifi-switch > span { width:12px; height:12px; border-radius:50%; background:var(--color-text-secondary); }
button.wifi-switch[aria-checked="true"] { justify-content:flex-end; background:var(--color-accent); }
.wifi-switch[aria-checked="true"] > span { background:var(--color-on-accent); }
button { min-height:36px; padding:6px 10px; border:1px solid var(--color-border); border-radius:4px; background:var(--color-surface); color:var(--color-text); cursor:pointer; font:inherit; }
button:hover:not(:disabled), button[aria-pressed="true"] { background:var(--color-accent-soft); border-color:var(--color-accent); }
button:disabled { opacity:.65; cursor:not-allowed; }
button:focus-visible, input:focus-visible, select:focus-visible { outline:2px solid var(--color-accent); outline-offset:2px; }
label { display:block; margin:8px 0; }
input[type="password"], select { display:block; width:100%; min-height:36px; padding:6px 8px; margin-top:4px; border:1px solid var(--color-border-hover); border-radius:4px; background:var(--color-surface); color:var(--color-text); font:inherit; }
input[aria-invalid="true"] { border-color:var(--color-state-danger-fg); } [role="alert"] { color:var(--color-state-danger-fg); }
.wifi-remember { display:flex; align-items:center; gap:8px; }
.wifi-networks { list-style:none; padding:0; margin:8px 0; display:grid; gap:4px; }
.wifi-networks button { width:100%; display:flex; align-items:center; gap:12px; text-align:left; }
.wifi-networks span { min-width:0; } strong, small { display:block; overflow-wrap:anywhere; } small { color:var(--color-text-secondary); font-size:12px; }
.wifi-actions { justify-content:flex-start; margin:8px 0; }
@media (pointer:coarse) { button, input[type="password"], select, .wifi-remember { min-height:44px; } }
</style>
