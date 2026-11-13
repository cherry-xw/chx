<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { CapabilityDescriptor } from '@/api/desktop'
import { captureDesktopRequestContext, isDesktopRequestContextCurrent, probeSystemCapabilities } from '@/api/desktop'
import { useDesktopStore } from '@/stores/desktop'
import { desktopMessageBox as ElMessageBox } from './desktopDialogs'
import { systemGuidance } from './systemGuidance'

const props = defineProps<{ section: 'network' | 'bluetooth' | 'audio'; capability: CapabilityDescriptor | null | undefined }>()
const emit = defineEmits<{ refreshed: [] }>()
const store = useDesktopStore()
const guidance = computed(() => systemGuidance(props.section, props.capability?.reasonCode))
const busy = ref(false)
const message = ref('')
let generation = 0
let disposed = false
watch(() => [store.configurationIdentity, store.desktopId, store.activeConnection?.connectionId, store.isConnected], () => {
  generation++; busy.value = false; message.value = ''
}, { flush: 'sync' })
onBeforeUnmount(() => { disposed = true; generation++ })
async function probe() {
  if (!store.desktopId || !store.activeConnection || !store.isConnected || store.closePending || busy.value) return
  const desktopId = store.desktopId
  const connectionId = store.activeConnection.connectionId
  const context = captureDesktopRequestContext(), requestGeneration = generation
  const current = () => !disposed && generation === requestGeneration && isDesktopRequestContextCurrent(context) &&
    store.desktopId === desktopId && store.activeConnection?.connectionId === connectionId && store.isConnected
  busy.value = true
  message.value = ''
  try {
    const op = await probeSystemCapabilities(desktopId, connectionId, context)
    if (!current()) return
    store.upsertOperation(op)
    if (op.state !== 'succeeded') throw new Error(op.error?.message || '检测未完成，请稍后重试')
    message.value = '检测完成，请查看当前能力状态。'
    void ElMessageBox.alert(message.value, '环境能力检测', { closeOnClickModal: false }).catch(() => {})
    emit('refreshed')
  } catch (err) {
    if (!current()) return
    message.value = err instanceof Error ? err.message : '检测失败'
    void ElMessageBox.alert(message.value, '环境能力检测', { closeOnClickModal: false }).catch(() => {})
    emit('refreshed')
  } finally { if (current()) busy.value = false }
}
</script>
<template>
  <div class="guidance">
    <strong>{{ guidance.title }}</strong>
    <p v-if="section === 'network'">网络切换可能中断 SSH；没有可靠回滚保护时禁用变更。全局无线开关还需要独立恢复器，不能仅依赖单设备 checkpoint。</p>
    <p v-for="step in guidance.steps" :key="step">{{ step }}</p>
    <label v-for="command in guidance.commands" :key="command">可选检查命令（自行审阅和复制）<input :value="command" readonly @focus="($event.target as HTMLInputElement).select()" /></label>
    <div><button type="button" @click="store.openAppWindow('terminal')">打开 Terminal</button> <button type="button" :disabled="busy || !store.isConnected || store.closePending" @click="probe">{{ busy ? '检测中…' : '重新检测' }}</button></div>
  </div>
</template>
<style scoped>
.guidance { flex-basis: 100%; padding: 8px; border: 1px solid #94a3b8; overflow-wrap: anywhere; }
.guidance p { margin: 6px 0; }.guidance label { display: block; margin: 6px 0; }.guidance input { width: 100%; }
</style>
