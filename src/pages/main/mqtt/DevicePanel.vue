<script setup lang="ts">
import { computed, nextTick, onDeactivated, ref, watch } from 'vue'
import { Loading, Refresh } from '@element-plus/icons-vue'
import { relayApi, type RelayDevice } from '@/api/devices'
import { esp01Id, useRelayControl } from './useRelayControl'
import MessageMonitor from './MessageMonitor.vue'
import BindingCard from './BindingCard.vue'
import FactoryPanel from './FactoryPanel.vue'

const props = defineProps<{ view: 'control' | 'manage' | 'debug' }>()
const {
  devices,
  loading,
  busy,
  loadError,
  actionError,
  commandErrors,
  sending,
  feed,
  streaming,
  credentials,
  refreshManually,
  refreshing,
  refreshed,
  operate,
  send
} = useRelayControl()
const disabled = computed(() => loading.value || busy.value || !!loadError.value)
const online = computed(() => devices.value.filter((device) => device.online).length)
function commandDisabled(device: RelayDevice) {
  return disabled.value || sending.has(device.deviceId) || device.commands[0]?.status === 'pending'
}
const deviceId = ref('')
const bindCode = ref('')
const verification = ref('')
const transfer = ref(false)
const verificationUrl = ref('')
const access = ref<Awaited<ReturnType<typeof relayApi.access>>>()
const scanning = ref(false)
let generation = 0
const name = ref('')
const newName = ref('')
const dialog = ref<HTMLDialogElement>()
const titles = { off: '关闭继电器', unbind: '解绑设备', rename: '重命名' }
type Action = keyof typeof titles
const selection = ref<{ action: Action; device: RelayDevice }>()
const sources = { boot: '上电', button: '本地按键', mqtt: 'MQTT' }
const results = {
  pending: '等待设备回执',
  success: '设备已确认',
  failed: '指令失败',
  unknown: '结果未知'
}
const reasons: Record<string, string> = {
  CONFLICT: '状态已变化',
  STALE_SESSION: '会话已变化',
  TIMEOUT: '回执超时',
  DISCONNECTED: '设备断线',
  RESTART: '服务重启',
  PUBLISH_ERROR: '下发失败',
  INVALID_ACTION: '动作无效',
  INVALID_PAYLOAD: '指令格式无效'
}

function duration(seconds: number) {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  return `${hours} 时 ${minutes} 分 ${seconds % 60} 秒`
}

function receipt(command: RelayDevice['commands'][number]) {
  const action = command.action === 'get' ? '查询' : command.relay ? '开启' : '关闭'
  const reason = command.error ? `（${reasons[command.error] ?? command.error}）` : ''
  return `${action} · ${results[command.status]}${reason}`
}

async function add() {
  if (await operate(() => relayApi.bind(deviceId.value, bindCode.value, name.value))) {
    deviceId.value = ''
    bindCode.value = ''
    name.value = ''
  }
}

async function scan(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  const current = generation
  scanning.value = true
  actionError.value = ''
  bindCode.value = ''
  let bitmap: ImageBitmap | undefined
  try {
    const { default: jsQR } = await import('jsqr')
    bitmap = await createImageBitmap(file)
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width * scale
    canvas.height = bitmap.height * scale
    const context = canvas.getContext('2d')
    if (!context) throw new Error('无法读取图片')
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
    const qr = jsQR(pixels.data, pixels.width, pixels.height)
    const data = JSON.parse(qr?.data ?? 'null')
    if (
      data?.version !== 1 ||
      typeof data.deviceId !== 'string' ||
      !esp01Id.test(data.deviceId) ||
      typeof data.bindCode !== 'string' ||
      !/^[2-9A-HJ-NP-Z]{26}$/.test(data.bindCode)
    )
      throw new Error('绑定码无效')
    if (generation !== current) return
    deviceId.value = data.deviceId
    bindCode.value = data.bindCode
  } catch {
    if (generation === current) actionError.value = '未识别到有效绑定二维码，请重新拍摄或手动输入。'
  } finally {
    bitmap?.close()
    scanning.value = false
  }
}

async function ask(action: Action, device: RelayDevice) {
  selection.value = { action, device }
  verification.value = verificationUrl.value = ''
  transfer.value = false
  actionError.value = ''
  newName.value = device.name
  await nextTick()
  dialog.value?.showModal()
  if (action === 'unbind' && access.value && !access.value.password) {
    const current = selection.value
    try {
      const result = await relayApi.verify(device.deviceId)
      if (selection.value === current) verificationUrl.value = result.url
    } catch (error) {
      if (selection.value === current)
        actionError.value = error instanceof Error ? error.message : '无法发起身份验证'
    }
  }
}

function confirmAction() {
  if (!selection.value || disabled.value) return
  // Keep the exact session and sequence shown before the confirmation opened.
  const { action, device } = selection.value
  if (action === 'rename' && !newName.value.trim()) return
  dialog.value?.close()
  selection.value = undefined
  switch (action) {
    case 'off':
      return send(device, false)
    case 'unbind': {
      const proof = access.value?.password
        ? { password: verification.value }
        : { proof: verification.value.trim() }
      return operate(() => relayApi.unbind(device.deviceId, transfer.value, proof))
    }
    case 'rename':
      return operate(() => relayApi.rename(device.deviceId, newName.value.trim()))
  }
}

function clearSelection() {
  selection.value = undefined
  verification.value = verificationUrl.value = ''
}

function dismiss() {
  generation++
  bindCode.value = ''
  dialog.value?.close()
  clearSelection()
  credentials.value = undefined
}
watch(
  () => props.view,
  async (view) => {
    dismiss()
    actionError.value = ''
    if (view !== 'manage') return
    try {
      access.value = await relayApi.access()
    } catch (error) {
      access.value = undefined
      actionError.value = error instanceof Error ? error.message : '无法读取设备权限'
    }
  },
  { immediate: true }
)
watch(devices, (rows) => {
  const target = selection.value?.device
  if (
    target &&
    !rows.some((row) => row.deviceId === target.deviceId && row.authVersion === target.authVersion)
  )
    dismiss()
})
onDeactivated(dismiss)
</script>

<template>
  <section v-if="view === 'debug'" class="relay-debug">
    <details>
      <summary>
        平台反馈 · {{ streaming ? '已订阅' : loadError || feed.error.value || '正在连接' }} ·
        {{ feed.received.value }} 条
      </summary>
      <MessageMonitor
        v-if="!loadError"
        :messages="feed.messages.value"
        :connected="feed.connected.value"
        :has-subscriptions="streaming"
        @clear="feed.clearMessages"
      />
    </details>
  </section>
  <section v-else class="relays">
    <header class="relay-header row">
      <h1>{{ view === 'manage' ? '设备管理' : '设备控制' }}</h1>
      <div class="row">
        <span role="status">
          {{ online }} / {{ devices.length }} 在线 ·
          <template v-if="refreshing">正在刷新列表…</template>
          <template v-else-if="loadError">同步中断</template>
          <strong v-else-if="refreshed" class="active">列表刷新成功</strong>
          <template v-else>{{ streaming ? '实时同步' : '定时同步' }}</template>
        </span>
        <button
          class="refresh-list"
          type="button"
          :disabled="loading || busy || refreshing"
          :aria-busy="refreshing"
          @click="refreshManually"
        >
          <Loading v-if="refreshing" aria-hidden="true" />
          <Refresh v-else aria-hidden="true" />
          {{ refreshing ? '刷新中…' : loadError ? '点击重试' : '刷新列表' }}
        </button>
      </div>
    </header>
    <p v-if="feed.error.value && !loadError" role="status">
      {{ feed.error.value }}，正通过 HTTPS 核对状态。
    </p>
    <p v-if="loadError && !refreshing" role="alert" class="danger">
      列表刷新失败：{{ loadError }}。设备信息可能已过期。
    </p>
    <p v-if="loading" role="status">正在读取设备…</p>
    <template v-if="view === 'manage'">
      <p>拍摄或选择包装卡、转让页上的二维码，也可手动填写。设备离线时仍可绑定。</p>
      <p v-if="actionError" id="relay-error" role="alert" class="danger">{{ actionError }}</p>
      <form v-if="!credentials" class="mqtt-panel add-device row" @submit.prevent="add">
        <label
          >扫描绑定二维码<input
            type="file"
            accept="image/*"
            :disabled="busy || scanning"
            @change="scan"
        /></label>
        <label
          >设备 ID
          <input
            v-model.trim="deviceId"
            autocapitalize="off"
            :spellcheck="false"
            required
            :pattern="esp01Id.source"
            maxlength="18"
            placeholder="esp01-112233aabbcc"
            title="esp01- 加 12 位小写十六进制字符"
            :disabled="busy"
            :aria-describedby="actionError ? 'relay-error' : undefined"
          />
        </label>
        <label
          >绑定码<input
            v-model.trim="bindCode"
            autocapitalize="characters"
            :spellcheck="false"
            required
            minlength="26"
            maxlength="26"
            autocomplete="off"
            placeholder="26 位一次性码"
            :disabled="busy || scanning"
        /></label>
        <label
          >设备名称（选填）
          <input v-model.trim="name" maxlength="64" placeholder="输入设备名称" :disabled="busy" />
        </label>
        <button class="primary" :disabled="disabled || scanning">
          {{ scanning ? '识别中…' : '绑定设备' }}
        </button>
      </form>
      <section v-if="credentials" class="mqtt-panel credential">
        <BindingCard :value="credentials">
          <button type="button" @click="dismiss">已保存，隐藏转让码</button>
        </BindingCard>
      </section>
      <FactoryPanel v-if="access?.factory && !loadError" />
    </template>
    <p v-else-if="!loading && !loadError && !devices.length" class="mqtt-panel empty" role="status">
      暂无设备
    </p>
    <div class="relay-grid">
      <article v-for="device in devices" :key="device.deviceId" class="mqtt-panel relay">
        <header class="row">
          <div>
            <h2>{{ device.name }}</h2>
            <code>{{ device.deviceId }}</code>
          </div>
          <strong role="status" :class="{ active: device.online && !loadError }">
            {{ loadError ? '连接未知' : device.online ? '在线' : '离线' }}
          </strong>
        </header>
        <p v-if="device.productionStatus !== 'ready'" role="status">
          {{ device.productionStatus === 'disabled' ? '设备已禁用' : '设备待验收' }}，暂不可控制。
        </p>
        <p
          v-if="
            view === 'control' && (device.model !== 'ESP-01S' || !esp01Id.test(device.deviceId))
          "
        >
          此设备尚未适配。
        </p>
        <template v-else-if="view === 'control' && device.productionStatus === 'ready'">
          <p>ESP-01S 继电器 · 输出状态由设备上报，不代表实际供电状态。</p>
          <div class="output row">
            <strong role="status"
              >{{ device.fresh && !loadError ? '输出' : '上次输出' }} ·
              {{ device.state ? (device.state.relay ? '已开启' : '已关闭') : '未知' }}</strong
            >
            <div class="row">
              <button
                type="button"
                :disabled="commandDisabled(device) || !device.online"
                @click="send(device)"
              >
                查询
              </button>
              <button
                v-if="device.state?.relay"
                class="danger"
                type="button"
                :disabled="commandDisabled(device) || !device.fresh"
                @click="ask('off', device)"
              >
                关闭
              </button>
              <button
                v-else
                class="primary"
                type="button"
                :disabled="commandDisabled(device) || !device.fresh"
                @click="send(device, true)"
              >
                开启
              </button>
            </div>
          </div>
          <p v-if="commandErrors.has(device.deviceId)" role="alert" class="danger">
            {{ commandErrors.get(device.deviceId) }}
          </p>
          <p v-if="sending.has(device.deviceId)" role="status" class="latest">正在提交并核对指令…</p>
          <p v-else role="status" class="latest" :class="device.commands[0]?.status">
            <span v-if="commandErrors.has(device.deviceId)">最近记录：</span>
            <span
              v-if="
                device.commands[0]?.action === 'get' &&
                device.commands[1]?.action === 'set' &&
                device.commands[1].status === 'unknown'
              "
              class="danger"
            >
              {{ receipt(device.commands[1]) }} ·
            </span>
            {{ device.commands.length ? receipt(device.commands[0]) : '暂无操作记录' }}
            <span v-if="device.commands[0]?.status === 'unknown'">，请查询最新状态，未自动重发。</span>
          </p>
          <p v-if="!loadError && !device.online">
            {{ device.state ? '等待设备重新连接。' : '已绑定，等待设备上线。' }}
          </p>
          <p v-else-if="!loadError && !device.fresh">状态待同步，请查询最新状态后再操作。</p>
          <dl v-if="device.state">
            <div>
              <dt>Wi-Fi 信号</dt>
              <dd>{{ device.state.rssi }} dBm</dd>
            </div>
            <div>
              <dt>运行时间</dt>
              <dd>{{ duration(device.state.uptime) }}</dd>
            </div>
            <div>
              <dt>输出来源</dt>
              <dd>{{ sources[device.state.source] }} · #{{ device.state.seq }}</dd>
            </div>
            <div>
              <dt>最后更新</dt>
              <dd>{{ device.reportedAt ? new Date(device.reportedAt).toLocaleString() : '—' }}</dd>
            </div>
          </dl>
          <details v-if="device.commands.length">
            <summary>操作记录（最近 {{ device.commands.length }} 条）</summary>
            <ol>
              <li v-for="command in device.commands" :key="command.requestId" class="row">
                <time>{{ new Date(command.createdAt).toLocaleString() }}</time>
                <span>{{ receipt(command) }}</span>
              </li>
            </ol>
          </details>
        </template>
        <template v-else-if="view === 'manage'">
          <p>固件版本：{{ device.firmware || '等待首次上报' }}</p>
          <div class="row manage-actions">
            <button
              type="button"
              :disabled="disabled || !!credentials"
              @click="ask('rename', device)"
            >
              重命名
            </button>
            <button
              type="button"
              class="danger"
              :disabled="disabled || !access || !!credentials"
              @click="ask('unbind', device)"
            >
              解绑与转让
            </button>
          </div>
        </template>
      </article>
    </div>
    <dialog ref="dialog" class="mqtt-panel" aria-labelledby="relay-title" @close="clearSelection">
      <form v-if="selection" @submit.prevent="confirmAction">
        <h2 id="relay-title">{{ titles[selection.action] }} · {{ selection.device.name }}</h2>
        <code>{{ selection.device.deviceId }}</code>
        <label v-if="selection.action === 'rename'"
          >新名称<input v-model.trim="newName" required maxlength="64"
        /></label>
        <p v-else-if="selection.action === 'off'">
          关闭继电器可能中断所连接设备的工作。请确认可以断电。
        </p>
        <template v-else>
          <p>
            解绑后将失去访问权限，设备输出保持不变。转交前请在设备端清除
            Wi-Fi。未生成转让码或过期后需联系生产人员核验补发。
          </p>
          <label v-if="selection.device.productionStatus === 'ready'" class="row"
            ><input v-model="transfer" type="checkbox" />生成 15 分钟转让码</label
          >
          <label v-if="access?.password"
            >当前账号密码<input
              v-model="verification"
              type="password"
              required
              autocomplete="current-password"
          /></label>
          <template v-else>
            <a
              v-if="verificationUrl"
              :href="verificationUrl"
              target="_blank"
              rel="noopener noreferrer"
              >打开 Pocket ID 验证当前账号</a
            >
            <label
              >重新验证后输入验证码<input v-model="verification" required autocomplete="off"
            /></label>
            <p v-if="actionError" role="alert">{{ actionError }}</p>
          </template>
        </template>
        <p v-if="loadError" role="alert">{{ loadError }}</p>
        <div class="row">
          <button type="button" autofocus @click="dialog?.close()">取消</button>
          <button
            :class="selection.action === 'rename' ? 'primary' : 'danger'"
            :disabled="disabled || (selection.action === 'rename' && !newName.trim())"
          >
            确认{{ titles[selection.action] }}
          </button>
        </div>
      </form>
    </dialog>
  </section>
</template>

<style scoped>
.relays,
.relay,
.credential,
.empty,
dialog form {
  display: grid;
  gap: 14px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.relays {
  grid-template-columns: minmax(0, 1fr);
}
.row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
.relay-header,
.relay header,
.output,
li {
  justify-content: space-between;
}
.relay-header {
  margin-bottom: 4px;
}
.relay-header h1 {
  font-size: 22px;
  margin: 4px 0;
}
.refresh-list {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.refresh-list svg {
  width: 1em;
  height: 1em;
}
@media (prefers-reduced-motion: no-preference) {
  .refresh-list[aria-busy='true'] svg {
    animation: refreshing 0.9s linear infinite;
  }
  @keyframes refreshing {
    to { transform: rotate(360deg); }
  }
}
.active {
  font-weight: 650;
  color: var(--color-accent);
}
code,
time,
dt {
  font-size: 12px;
}
p,
code,
dt,
time {
  color: var(--color-text-secondary);
}
.relay-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 410px), 1fr));
  align-items: start;
  gap: 16px;
}
.relay,
.credential,
.empty,
.add-device,
dialog {
  padding: 20px;
}
.relay header > div {
  min-width: 0;
}
.relay h2 {
  font-size: 17px;
  margin-bottom: 3px;
}
.output {
  background: var(--color-panel-header);
  padding: 14px;
  border-radius: 8px;
}
.output strong {
  font-size: 18px;
}
dl {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 160px), 1fr));
  gap: 12px;
}
dd {
  margin: 2px 0 0;
  font-variant-numeric: tabular-nums;
}
.latest {
  padding: 8px 10px;
  border-inline-start: 3px solid var(--color-border);
}
.latest.success, .latest.pending {
  border-color: var(--color-accent);
  background: var(--color-accent-soft);
}
.latest.failed, .latest.unknown {
  border-color: currentColor;
  color: var(--color-state-danger-fg);
  background: var(--color-state-danger-bg);
}
summary {
  cursor: pointer;
  color: var(--color-accent);
  padding-block: 6px;
}
.relay-debug {
  margin-bottom: 16px;
  overflow-wrap: anywhere;
}
ol {
  padding: 0;
}
li {
  padding-block: 5px;
}
.add-device {
  align-items: end;
}
label {
  display: grid;
  gap: 6px;
  min-width: 0;
}
.add-device label {
  flex: 1 1 215px;
  max-width: 360px;
}
input,
button,
:deep(.factory input),
:deep(.factory button) {
  background: var(--color-surface);
  color: var(--color-text);
  border: 1px solid var(--color-border);
  border-radius: 7px;
  font: inherit;
  padding: 8px 13px;
  min-height: 36px;
  min-width: 0;
}
button {
  cursor: pointer;
  justify-self: start;
  font-weight: 600;
}
button:hover:not(:disabled) {
  border-color: currentColor;
}
button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
button.primary {
  background: var(--color-highlight);
  color: var(--color-on-highlight);
}
.danger {
  color: var(--color-state-danger-fg);
  background: var(--color-state-danger-bg);
}
p.danger {
  padding: 10px;
  border-radius: 7px;
}
dialog {
  margin: auto;
  width: min(400px, 90%);
  max-height: calc(100dvh - 24px);
  overflow-y: auto;
  overscroll-behavior: contain;
  color: var(--color-text);
}
dialog::backdrop {
  background: rgb(0 0 0 / 50%);
}
dialog .row {
  justify-content: flex-end;
}
@media (pointer: coarse), (max-width: 1024px) {
  code, time, dt { font-size: 14px; }
  input, button, summary, dialog label.row, dialog a, :deep(.factory :is(button, input, summary)) {
    min-height: var(--touch-target);
  }
  input:not([type='checkbox']), :deep(.factory input) {
    font-size: 16px;
    scroll-margin-block: 12px;
  }
  summary, :deep(.factory summary) { padding-block: 12px; }
}
@container mqtt-workspace (max-width: 600px) {
  .relays, .relay, .relay-grid, .add-device { gap: 10px; }
  .relay,
  .add-device,
  .credential,
  dialog {
    padding: 12px;
  }
  .relay-header .row, .output .row { width: 100%; }
  .relay-header .row { justify-content: space-between; }
  .output { padding: 10px; }
  .output button, .manage-actions button, dialog button { flex: 1 1 6rem; }
  dl { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .add-device, dialog form {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
  }
  .add-device button { width: 100%; }
  .add-device label {
    max-width: none;
  }
  .add-device input { max-width: 100%; }
  :deep(.factory code) { user-select: all; }
}
</style>
