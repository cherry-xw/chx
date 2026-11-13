<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { desktopMessageBox as ElMessageBox } from '../shell/desktopDialogs'
import 'element-plus/es/components/message-box/style/css'
import {
  captureDesktopRequestContext,
  isDesktopRequestContextCurrent,
  getSystemSectionState,
  probeSystemCapabilities,
  type SystemOverviewState,
  type SystemNetworkState,
  type CapabilityDescriptor
} from '@/api/desktop'
import { useDesktopStore } from '@/stores/desktop'
import { systemGuidance } from '../shell/systemGuidance'
import { localDownloadSummary } from '@/features/desktop/transport/downloadStatus'

const props = defineProps<{ mode?: 'tasks' | 'diagnostics' }>()
const store = useDesktopStore()
const router = useRouter()
const error = ref('')
const pending = ref('')
const overview = ref<SystemOverviewState | null>(null)
const networkCapabilities = ref<CapabilityDescriptor[]>([])
const networkReadError = ref('')
const diagnosticsLoading = ref(false)
const probing = ref(false)
const probeNotice = ref('')
const context = captureDesktopRequestContext()
const desktopId = store.desktopId
const configurationIdentity = store.configurationIdentity
let generation = 0
let disposed = false
let readGeneration = 0
function captureScope() { return { generation, connectionId: store.activeConnection?.connectionId } }
function isCurrent(scope: ReturnType<typeof captureScope>) {
  return !disposed && generation === scope.generation && store.configurationIdentity === configurationIdentity &&
    store.desktopId === desktopId && isDesktopRequestContextCurrent(context) && store.activeConnection?.connectionId === scope.connectionId
}

const viewMode = computed(() => props.mode || 'tasks')

function notifyError(message: string) {
  error.value = message
  void ElMessageBox.alert(message, '任务与诊断提示', { closeOnClickModal: false }).catch(() => {})
}
function notifyNotice(message: string) {
  probeNotice.value = message
  void ElMessageBox.alert(message, '环境诊断提示', { closeOnClickModal: false }).catch(() => {})
}

async function run(id: string, action: () => Promise<unknown>) {
  const scope = captureScope()
  if (pending.value || !isCurrent(scope)) return
  pending.value = id
  error.value = ''
  try {
    await action()
  } catch (err) {
    if (isCurrent(scope)) notifyError(err instanceof Error ? err.message : '操作失败')
  } finally {
    if (isCurrent(scope)) pending.value = ''
  }
}

async function loadDiagnostics(includeNetworkDetails = false, manual = false, includeNetwork = true) {
  const scope = captureScope()
  if (!desktopId || !store.activeConnection || !store.isConnected || !isCurrent(scope) || (!manual && diagnosticsLoading.value)) return
  const request = ++readGeneration
  const accepts = () => request === readGeneration && isCurrent(scope) && store.isConnected
  diagnosticsLoading.value = true
  try {
    await Promise.all([
      getSystemSectionState<SystemOverviewState>(desktopId, store.activeConnection.connectionId, 'overview', context)
        .then(state => { if (accepts()) overview.value = state })
        .catch(err => { if (accepts() && !error.value) notifyError(err instanceof Error ? err.message : '无法读取系统概览') }),
      includeNetwork ? getSystemSectionState<SystemNetworkState>(desktopId, store.activeConnection.connectionId, includeNetworkDetails ? 'network-details' : 'network', context)
        .then(network => {
          if (!accepts()) return
           // Keep optional detail diagnostics across baseline-only explicit reads.
           const merged = new Map(networkCapabilities.value.map(cap => [cap.id, cap]))
           if (network.capability) merged.set('network', { ...network.capability, id: 'network', observedAt: network.capability.observedAt || network.observedAt || 0 })
          for (const cap of network.inventory?.capabilities || []) merged.set(cap.id, cap)
          networkCapabilities.value = [...merged.values()]
          networkReadError.value = network.inventory ? '' : '服务端未提供基础网络快照，请核对版本。'
        })
        .catch(err => { if (accepts()) networkReadError.value = err instanceof Error ? err.message : '基础网络读取失败' }) : Promise.resolve()
    ])
  } finally { if (accepts()) diagnosticsLoading.value = false }
}

async function runProbe() {
  const scope = captureScope()
  if (!desktopId || !store.activeConnection || !store.isConnected || store.closePending || probing.value || !isCurrent(scope)) return
  probing.value = true
  probeNotice.value = ''
  error.value = ''
  try {
    let succeeded = false
    try {
      const op = await probeSystemCapabilities(desktopId, store.activeConnection.connectionId, context)
      if (!isCurrent(scope)) return
      store.upsertOperation(op)
      succeeded = op.state === 'succeeded'
    } catch (err) {
      if (!isCurrent(scope)) return
      error.value = err instanceof Error ? err.message : '设备能力检测失败'
    }
    // A missing helper cannot prevent re-reading unprivileged network data.
    await loadDiagnostics(store.capabilitiesMap.has('network.driver') || networkCapabilities.value.some(cap => cap.id === 'network.driver'), true)
    if (isCurrent(scope) && store.isConnected) notifyNotice(succeeded && !networkReadError.value ? '已完成只读能力重新检测。' : '已重新检测；部分能力未就绪，请查看分项诊断。')
  } catch (err) {
    if (isCurrent(scope)) notifyError(err instanceof Error ? err.message : '能力检测失败')
  } finally {
    if (isCurrent(scope)) probing.value = false
  }
}

async function confirmNetwork(id: string) {
  const scope = captureScope()
  if (!isCurrent(scope) || !store.isConnected || store.closePending) return
  try {
    await ElMessageBox.confirm(
      '确认当前 SSH 目标和网络状态正确，并保留此次网络变更？确认后检查点将被销毁。请确保已准备独立救援通道。',
      '保留网络变更',
      { confirmButtonText: '确认保留', cancelButtonText: '暂不保留', closeOnClickModal: false }
    )
  } catch {
    return
  }
  if (isCurrent(scope) && store.isConnected && !store.closePending) await run(id, () => store.confirmPendingNetworkChange(id))
}

async function rollbackNetwork(id: string) {
  const scope = captureScope()
  if (!isCurrent(scope) || !store.isConnected || store.closePending) return
  try {
    await ElMessageBox.confirm(
      '回滚可能中断当前 SSH。请确认独立救援通道可用，并在完成后核对原网络是否恢复。',
      '回滚网络变更',
      { confirmButtonText: '请求回滚', cancelButtonText: '取消', closeOnClickModal: false }
    )
  } catch {
    return
  }
  if (isCurrent(scope) && store.isConnected && !store.closePending) await run(id, () => store.rollbackPendingNetworkChange(id))
}

async function resolveNetwork(id: string) {
  const scope = captureScope()
  if (!isCurrent(scope) || !store.isConnected || store.closePending) return
  try {
    await ElMessageBox.confirm(
      '此操作不会回滚或重发网络动作。仅在原检查点已不存在、且你已通过独立救援通道核对目标当前网络后，记录人工收口并允许新变更。原结果仍为未知。',
      '人工核对并解除互斥',
      { confirmButtonText: '已独立核对，记录收口', closeOnClickModal: false }
    )
  } catch {
    return
  }
  if (isCurrent(scope) && store.isConnected && !store.closePending) await run(id, () => store.resolveReviewedNetworkChange(id))
}

const capabilityGuidanceList = computed(() => {
  const merged = new Map(store.capabilitiesMap)
  for (const cap of networkCapabilities.value) {
    if ((cap.observedAt || 0) >= (merged.get(cap.id)?.observedAt || 0)) merged.set(cap.id, cap)
  }
  const list = [...merged.values()]
  return list.map((cap) => {
    const sectionKey =
      cap.id.startsWith('network') ? 'network' : cap.id === 'bluetooth' ? 'bluetooth' : 'audio'
    const missingProtection = cap.id === 'network' && cap.readable && cap.details?.checkpointTransactionVersion !== 1
    const missingSwitch = cap.id === 'network' && cap.readable && cap.details?.networkSwitchTransactionVersion !== 1
    const guidance =
      (cap.state !== 'available' || cap.reasonCode || cap.details?.partial || missingProtection || missingSwitch) && (cap.id.startsWith('network') || ['bluetooth', 'audio', 'system.helper'].includes(cap.id))
        ? systemGuidance(sectionKey, cap.reasonCode || (missingProtection ? 'CHECKPOINT_UNAVAILABLE' : missingSwitch ? 'WIFI_SWITCH_UNAVAILABLE' : cap.id.startsWith('network.') ? 'NETWORK_READ_FAILED' : null))
        : null
    const labels: Record<string, string> = { network: 'Wi-Fi 控制', 'network.interfaces': '网络接口', 'network.addresses': 'IP 地址', 'network.routes': '路由信息', 'network.dns': 'DNS 信息', 'network.hardware': '基础设备信息', 'network.driver': '驱动与固件详情' }
    return { cap, guidance, label: labels[cap.id] || cap.id }
  })
})

let diagTimer: ReturnType<typeof setInterval> | null = null
function syncDiagnosticsTimer() {
  if (diagTimer) { clearInterval(diagTimer); diagTimer = null }
  if (viewMode.value === 'diagnostics' && isCurrent(captureScope()) && store.isConnected) {
    void loadDiagnostics()
    diagTimer = setInterval(() => { if (!probing.value) void loadDiagnostics(false, false, false) }, 5000)
  }
}

onMounted(syncDiagnosticsTimer)

watch(
  () => store.operationsSyncError,
  (syncErr) => {
    if (syncErr && isCurrent(captureScope())) {
      notifyError(`任务状态待核对：${syncErr}。请刷新后确认，勿重复提交原动作。`)
    }
  }
)

watch(
  () => [viewMode.value, store.configurationIdentity, store.desktopId, store.activeConnection?.connectionId, store.isConnected],
  () => { generation++; readGeneration++; diagnosticsLoading.value = false; overview.value = null; networkCapabilities.value = []; networkReadError.value = ''; pending.value = ''; probing.value = false; error.value = ''; probeNotice.value = ''; syncDiagnosticsTimer() },
  { flush: 'sync' }
)

onBeforeUnmount(() => {
  disposed = true; generation++
  if (diagTimer) clearInterval(diagTimer)
})
</script>

<template>
  <div class="tasks-diagnostics-app">
    <template v-if="viewMode === 'diagnostics'">
      <header class="view-header">
        <div>
          <h2>环境诊断</h2>
          <p>展示远端 Ubuntu 24 目标的能力检测状态、缺失条件与恢复指导（只读，不直接修改设备配置）</p>
        </div>
        <div class="header-actions">
          <button
            type="button"
            :disabled="!store.isConnected || probing"
            @click="runProbe"
          >
            {{ probing ? '正在检测…' : '重新检测能力' }}
          </button>
          <button type="button" @click="store.openAppWindow('settings')">打开系统设置</button>
        </div>
      </header>

      <div v-if="!store.isConnected" class="empty-box">
        <p>当前尚未建立 SSH 连接。连接服务器后可查看目标环境与能力探针详情。</p>
        <button type="button" @click="router.push({ name: 'desktop' })">连接服务器</button>
      </div>

      <template v-else>
        <section v-if="overview" class="diag-section">
          <h3>目标主机与资源概览</h3>
          <div class="overview-grid">
            <div class="overview-item">
              <span>主机名 / 系统</span>
              <strong>{{ overview.hostname || '未知' }} · {{ overview.os || 'Ubuntu' }} {{ overview.versionId || '' }}</strong>
            </div>
            <div class="overview-item">
              <span>内核 / 架构</span>
              <strong>{{ overview.kernel || '未知' }} ({{ overview.arch || '未知' }})</strong>
            </div>
            <div class="overview-item">
              <span>CPU / 平均负载</span>
              <strong>
                {{ overview.cpuPercent == null ? '未知' : `${Math.round(overview.cpuPercent)}%` }} ·
                负载 {{ overview.loadAvg?.join(' / ') ?? '未知' }}
              </strong>
            </div>
            <div class="overview-item">
              <span>内存使用</span>
              <strong>
                {{
                  overview.memory?.usedPercent == null
                    ? '未知'
                    : `${Math.round(overview.memory.usedPercent)}%`
                }}
              </strong>
            </div>
          </div>
        </section>

        <section class="diag-section">
          <h3>子系统能力探测详情</h3>
          <p v-if="networkReadError" role="status">基础网络信息未取得：{{ networkReadError }}。可重新检测；不能据此判断没有网卡。</p>
          <div v-if="!capabilityGuidanceList.length" class="empty-box">
            <p>正在获取能力探测结果…</p>
          </div>
          <div v-else class="cap-list">
            <article v-for="{ cap, guidance, label } in capabilityGuidanceList" :key="cap.id" class="cap-card">
              <div class="cap-header">
                <strong>{{ label }}</strong>
                <span class="cap-badge" :class="cap.state === 'available' ? 'is-ok' : 'is-warn'">
                  {{ cap.state }}
                </span>
                <small v-if="cap.reasonCode">原因码：<code>{{ cap.reasonCode }}</code></small>
                <small class="cap-time">检测时间：{{ new Date(cap.observedAt).toLocaleTimeString() }}</small>
              </div>
              <p class="cap-meta">
                提供方：{{ cap.provider || '未知' }}
                {{ cap.providerVersion ? `(${cap.providerVersion})` : '' }} ·
                可读：{{ cap.readable ? '是' : '否' }} · 可写：{{ cap.writable ? '是' : '否' }}
              </p>
              <p v-if="cap.details?.message" class="cap-meta">{{ cap.details.message }}{{ cap.details?.partial ? '（部分信息）' : '' }}</p>
              <div v-if="guidance" class="guidance-box">
                <strong>{{ guidance.title }}</strong>
                <ul>
                  <li v-for="step in guidance.steps" :key="step">{{ step }}</li>
                </ul>
                <pre v-if="guidance.commands.length"><code>{{ guidance.commands.join('\n') }}</code></pre>
              </div>
            </article>
          </div>
        </section>
      </template>
    </template>

    <template v-else>
      <header class="view-header">
        <div>
          <h2>任务中心</h2>
          <p>展示文件传输、文本保存与系统操作的实时进度、结果及待确认事务（关闭此窗口不会取消任务）</p>
        </div>
        <div class="header-actions">
          <button
            type="button"
            :disabled="!!pending"
            @click="run('refresh', () => store.refreshOperations())"
          >
            刷新任务列表
          </button>
          <button type="button" @click="store.openAppWindow('diagnostics')">环境诊断</button>
        </div>
      </header>

      <div v-if="!store.operations.length" class="empty-box">
        <p>暂无进行中或历史任务。</p>
      </div>

      <ul v-else class="task-list">
        <li v-for="op in store.operations" :key="op.operationId" class="task-card">
          <div class="task-top">
            <strong>{{ op.kind }}</strong>
            <span class="task-state">{{ op.state }}</span>
            <small class="task-time">{{ new Date(op.updatedAt).toLocaleString() }}</small>
          </div>
          <p v-if="op.error" class="task-error" role="alert">{{ op.error.message }}</p>
          <p v-if="op.progress" class="task-progress">
            进度：{{ op.progress.completedBytes ?? '—' }} / {{ op.progress.totalBytes ?? '—' }} 字节
          </p>
          <p v-if="op.cleanupPending" class="task-note">
            临时文件清理待完成，请在同一目标重新连接后检测。
          </p>
          <p v-if="op.result?.warning" class="task-error" role="alert">{{ op.result.warning }}</p>
          <p v-if="op.kind === 'file.download' && (store.connectionMethod === 'local-extension' || store.connectionMethod === 'local-direct')" class="task-note" role="status">{{ localDownloadSummary(op, store.browserDownloads[op.operationId]) }}</p>
          <p v-else-if="op.state === 'sent-to-browser'" class="task-note">
            服务端已发送至浏览器，本地落盘完成状态由浏览器管理。
          </p>

          <template
            v-if="
              op.kind.startsWith('network.') &&
              ['unknown', 'awaiting-user'].includes(op.state) &&
              !op.result?.manuallyResolved
            "
          >
            <div class="network-checkpoint-box">
              <p>网络状态可能已变化；不要重复提交，请使用同一目标连接核对，并准备独立救援通道。</p>
              <p v-if="op.result?.checkpointExpiresAt">
                检查点期限：{{ new Date(Number(op.result.checkpointExpiresAt)).toLocaleString() }}
              </p>
              <div class="task-actions">
                <button
                  type="button"
                  :disabled="!!pending || !store.isConnected"
                  @click="run(op.operationId, () => store.reconcilePendingOperation(op.operationId))"
                >
                  重新核对
                </button>
                <button
                  v-if="op.state === 'awaiting-user'"
                  type="button"
                  :disabled="!!pending || !store.isConnected"
                  @click="confirmNetwork(op.operationId)"
                >
                  确认保留
                </button>
                <button
                  type="button"
                  :disabled="!!pending || !store.isConnected"
                  @click="rollbackNetwork(op.operationId)"
                >
                  请求回滚
                </button>
                <button
                  v-if="op.result?.requiresManualResolution"
                  type="button"
                  :disabled="!!pending || !store.isConnected"
                  @click="resolveNetwork(op.operationId)"
                >
                  已独立核对，人工收口
                </button>
              </div>
              <pre v-if="op.result?.observedAdapters">{{
                JSON.stringify(op.result.observedAdapters, null, 2)
              }}</pre>
            </div>
          </template>

          <div v-if="op.cancellable || (op.kind === 'file.download' && store.browserDownloads[op.operationId]?.state === 'in_progress')" class="task-actions">
            <button
              type="button"
              :disabled="!!pending"
              @click="run(op.operationId, () => store.cancelTaskOperation(op.operationId))"
            >
              取消任务
            </button>
          </div>
        </li>
      </ul>
    </template>
  </div>
</template>

<style scoped>
.tasks-diagnostics-app {
  padding: 16px 20px;
  height: 100%;
  overflow: auto;
  background: var(--color-surface);
  color: var(--color-text);
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.view-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--color-border);
}

.view-header h2 {
  margin: 0 0 4px;
  font-size: 18px;
  font-weight: 600;
  color: var(--color-heading);
}

.view-header p {
  margin: 0;
  font-size: 12px;
  color: var(--color-text-muted);
}

.header-actions,
.task-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

button {
  min-height: 36px;
  padding: 6px 12px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-surface);
  color: var(--color-text);
  font-size: 13px;
  cursor: pointer;
}

button:hover:not(:disabled) {
  background: var(--color-accent-soft);
  border-color: var(--color-border-hover);
}

button:disabled {
  cursor: not-allowed;
  border-style: dashed;
  color: var(--color-text-muted);
}

.feedback {
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--color-border-hover);
  border-radius: 4px;
  background: var(--color-background-soft);
  font-size: 13px;
}

.empty-box {
  padding: 20px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-background-soft);
  font-size: 13px;
  color: var(--color-text-secondary);
}

.diag-section h3 {
  margin: 0 0 10px;
  font-size: 15px;
  font-weight: 600;
  color: var(--color-heading);
}

.overview-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 10px;
}

.overview-item {
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-background-soft);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.overview-item span {
  font-size: 12px;
  color: var(--color-text-muted);
}

.overview-item strong {
  font-size: 13px;
  color: var(--color-heading);
}

.cap-list,
.task-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  list-style: none;
  padding: 0;
  margin: 0;
}

.cap-card,
.task-card {
  padding: 12px 14px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-background-soft);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.cap-header,
.task-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.cap-badge,
.task-state {
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 600;
  border: 1px solid var(--color-border);
  background: var(--color-surface);
}

.cap-time,
.task-time {
  margin-left: auto;
  font-size: 11px;
  color: var(--color-text-muted);
}

.cap-meta,
.task-progress,
.task-note {
  margin: 0;
  font-size: 12px;
  color: var(--color-text-secondary);
}

.task-error {
  margin: 0;
  font-size: 12px;
  color: var(--color-text);
  font-weight: 600;
}

.guidance-box,
.network-checkpoint-box {
  margin-top: 6px;
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-surface);
  font-size: 12px;
}

.guidance-box ul {
  margin: 6px 0;
  padding-left: 18px;
}

.guidance-box pre,
.network-checkpoint-box pre {
  margin: 6px 0 0;
  padding: 8px;
  background: var(--color-background-soft);
  border-radius: 4px;
  overflow-x: auto;
}
</style>
