<script setup lang="ts">
import { ElIcon } from 'element-plus'
import 'element-plus/es/components/icon/style/css'
import { computed, onActivated, onDeactivated, onMounted, onUnmounted, ref, watch } from 'vue'
import { Connection, Share, Download, Timer } from '@element-plus/icons-vue'
import Connect from './connect.vue'
import Subscribe from './subscribe.vue'
import MessageMonitor from './MessageMonitor.vue'
import { useMqttSession } from './useMqttSession'
import { useUserInfoStore } from '@/stores/counter'
import { onTokenCleared, onTokenSessionChanged } from '@/api/middleware/token'
import { encode } from '@/utils/common'
import DevicePanel from './DevicePanel.vue'

defineOptions({ name: 'MQTTView' })
const {
  state,
  error,
  activeConfig,
  subscriptions,
  pendingTopics,
  messages,
  received,
  receivedBytes,
  connectedAt,
  connected,
  busy,
  connect,
  disconnect,
  subscribe,
  unsubscribe,
  clearMessages
} = useMqttSession()
const account = useUserInfoStore()
const views = { control: '设备控制', manage: '设备管理', debug: 'MQTT 调试' }
const view = ref<keyof typeof views>('control')
const debugOpened = ref(false)
const debugSections = { connection: '连接', subscriptions: '订阅', messages: '消息' }
const debugSection = ref<keyof typeof debugSections>('connection')
const sessionKey = ref(0)
function selectView(key: keyof typeof views) {
  view.value = key
  if (key === 'debug') debugOpened.value = true
}
function resetSession() {
  sessionKey.value++
  debugOpened.value = false
  debugSection.value = 'connection'
  view.value = 'control'
  disconnect()
  clearMessages()
  subscriptions.value = []
  activeConfig.value = undefined
  error.value = ''
}
const offCleared = onTokenCleared(resetSession)
const offChanged = onTokenSessionChanged(resetSession)
watch(() => account.userInfo?.id, resetSession, { flush: 'sync' })
onUnmounted(() => {
  offCleared()
  offChanged()
})
const labels = {
  idle: '未连接',
  connecting: '正在连接',
  connected: '已连接',
  reconnecting: '正在重连',
  error: '连接失败'
}
const activeCount = computed(() => subscriptions.value.filter((item) => item.active).length)
const now = ref(Date.now())
const keyboardInteraction = ref(false)
let clock: ReturnType<typeof setInterval> | undefined
const duration = computed(() => {
  if (!connectedAt.value) return '—'
  const seconds = Math.max(0, Math.floor((now.value - connectedAt.value) / 1000))
  return `${String(Math.floor(seconds / 3600)).padStart(2, '0')}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
})
const traffic = computed(() =>
  receivedBytes.value < 1024
    ? `${receivedBytes.value} B`
    : `${(receivedBytes.value / 1024).toFixed(1)} KB`
)
function startClock() {
  now.value = Date.now()
  clearInterval(clock)
  clock = setInterval(() => {
    now.value = Date.now()
  }, 1000)
}
function stopClock() {
  clearInterval(clock)
}
onMounted(startClock)
onActivated(startClock)
onDeactivated(stopClock)
onUnmounted(stopClock)
const motion = new WeakMap<Element, Animation>()
function wiggle(event: PointerEvent, leaving = false) {
  if (
    event.pointerType !== 'mouse' ||
    !window.matchMedia('(hover: hover) and (pointer: fine)').matches ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
    return
  const glyph = (event.currentTarget as HTMLElement).querySelector('.metric-icon')
  if (!glyph) return
  const initial = getComputedStyle(glyph).transform
  motion.get(glyph)?.cancel()
  const direction = leaving ? -1 : 1
  motion.set(
    glyph,
    glyph.animate(
      [
        { transform: initial === 'none' ? 'rotate(0deg)' : initial },
        { transform: `rotate(${direction * 9}deg) translateY(-2px)` },
        { transform: `rotate(${-direction * 4}deg)` },
        { transform: 'rotate(0deg)' }
      ],
      { duration: 250, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' }
    )
  )
}
</script>

<template>
  <main
    class="mqtt-workspace"
    :class="{
      'is-busy': busy,
      'is-online': connected,
      'keyboard-interaction': keyboardInteraction
    }"
    @keydown.capture="keyboardInteraction = true"
    @pointerdown.capture="keyboardInteraction = false"
  >
    <nav v-if="account.isLoggedIn" class="workspace-views" aria-label="MQTT 工作台">
      <button
        v-for="(label, key) in views"
        :key="key"
        type="button"
        :aria-pressed="view === key"
        @click="selectView(key)"
      >
        {{ label }}
      </button>
    </nav>
    <section v-if="!account.isLoggedIn" class="mqtt-panel panel-heading">
      <h2>登录后管理和控制设备</h2>
      <RouterLink :to="{ path: '/login', query: { from: encode('/main/mqtt') } }">登录</RouterLink>
    </section>
    <DevicePanel v-else :key="sessionKey" :view="view" />
    <div v-if="account.isLoggedIn && debugOpened" v-show="view === 'debug'">
      <header class="workspace-header mqtt-enter">
        <div>
          <div class="workspace-kicker">
            <span class="brand-mark" aria-hidden="true"><i></i><i></i><i></i></span>IOT
            WORKSPACE<span class="version-label">MQTT 3.1.1</span>
          </div>
          <h1>外部 MQTT 调试</h1>
          <p>连接独立的 WebSocket Broker，订阅主题并检查报文。请使用外部服务的凭据。</p>
        </div>
        <div class="connection-status" :class="state" role="status">
          <span class="status-orbit"><i></i></span>
          <div>
            <Transition name="mqtt-status" mode="out-in"
              ><strong :key="state">{{ labels[state] }}</strong></Transition
            ><span>{{
              connected
                ? activeConfig?.friendName
                : busy
                  ? '正在与服务端建立会话'
                  : '选择设备，开启调试'
            }}</span>
          </div>
          <span class="status-protocol">{{
            activeConfig?.protocol === 'ws://' ? 'WS' : 'WSS'
          }}</span>
        </div>
      </header>
      <div class="workspace-metrics mqtt-enter">
        <div class="metric" @pointerenter="wiggle($event)" @pointerleave="wiggle($event, true)">
          <span class="metric-icon"
            ><el-icon><Connection /></el-icon
          ></span>
          <div>
            <span class="metric-label">连接状态</span
            ><strong :class="{ 'text-online': connected }">{{ labels[state] }}</strong>
          </div>
          <span class="metric-index">01</span>
        </div>
        <div class="metric" @pointerenter="wiggle($event)" @pointerleave="wiggle($event, true)">
          <span class="metric-icon"
            ><el-icon><Share /></el-icon
          ></span>
          <div>
            <span class="metric-label">活跃订阅</span
            ><strong>{{ String(activeCount).padStart(2, '0') }}<small>个主题</small></strong>
          </div>
          <span class="metric-index">02</span>
        </div>
        <div class="metric" @pointerenter="wiggle($event)" @pointerleave="wiggle($event, true)">
          <span class="metric-icon"
            ><el-icon><Download /></el-icon
          ></span>
          <div>
            <span class="metric-label">接收消息</span
            ><strong
              >{{ received.toLocaleString() }}<small>{{ traffic }}</small></strong
            >
          </div>
          <span class="metric-index">03</span>
        </div>
        <div class="metric" @pointerenter="wiggle($event)" @pointerleave="wiggle($event, true)">
          <span class="metric-icon"
            ><el-icon><Timer /></el-icon
          ></span>
          <div>
            <span class="metric-label">在线时长</span
            ><strong class="duration-value">{{ duration }}</strong>
          </div>
          <span class="metric-index">04</span>
        </div>
      </div>
      <Transition name="mqtt-feedback"
        ><div v-if="error" class="session-error" role="alert">
          <span><strong>操作提示</strong>{{ error }}</span
          ><button type="button" class="text-action" aria-label="关闭错误提示" @click="error = ''">
            关闭
          </button>
        </div></Transition
      >
      <nav class="debug-sections" aria-label="外部 MQTT 调试分区">
        <button
          v-for="(label, key) in debugSections"
          :key="key"
          type="button"
          :aria-pressed="debugSection === key"
          @click="debugSection = key"
        >{{ label }}</button>
      </nav>
      <div class="workspace-grid" :data-section="debugSection">
        <div class="connection-column mqtt-enter">
          <Connect :state="state" @connect="connect" @disconnect="disconnect" />
        </div>
        <div class="data-column mqtt-enter">
          <Subscribe
            :connected="connected"
            :subscriptions="subscriptions"
            :pending="pendingTopics"
            :subscribe="subscribe"
            @unsubscribe="unsubscribe"
          /><MessageMonitor
            :key="`${activeConfig?.protocol}/${activeConfig?.url}/${activeConfig?.clientId}`"
            :messages="messages"
            :connected="connected"
            :has-subscriptions="activeCount > 0"
            @clear="clearMessages"
          />
        </div>
      </div>
      <footer class="workspace-footer">
        <span
          ><i class="mini-dot" :class="{ online: connected }"></i
          >{{ connected ? '会话进行中 · 切换标签页会保持连接' : '准备就绪，等待建立连接' }}</span
        ><span>WEBSOCKET / MQTT</span>
      </footer>
    </div>
  </main>
</template>

<style src="./workspace.css"></style>

<style scoped>
.workspace-views {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-bottom: 12px;
  margin-bottom: 18px;
  border-bottom: 1px solid var(--color-border);
}
.debug-sections { display: none; }
:is(.workspace-views, .debug-sections) button {
  color: var(--color-text);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 7px;
  padding: 8px 12px;
  cursor: pointer;
}
:is(.workspace-views, .debug-sections) button[aria-pressed='true'] {
  color: var(--color-accent);
  background: var(--color-accent-soft);
  border-color: var(--color-accent);
}
@media (hover: hover) and (pointer: fine) {
  :is(.workspace-views, .debug-sections) button:hover { border-color: var(--color-accent); }
}
@container mqtt-workspace (max-width: 1000px) {
  .workspace-views, .debug-sections {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 4px;
    margin-bottom: 10px;
    padding-bottom: 6px;
  }
  .debug-sections {
    padding: 3px;
    border-radius: 8px;
    background: var(--color-panel-header);
  }
  :is(.workspace-views, .debug-sections) button {
    padding: 4px 2px;
    min-height: var(--touch-target);
  }
}
</style>
