import { computed, onScopeDispose, reactive, ref, watch } from 'vue'
import { nanoid } from 'nanoid'
import { cloudSocketHost } from '@/api/cloudOrigin'
import { relayApi, type BindingCode, type RelayDevice } from '@/api/devices'
import { useMqttSession } from './useMqttSession'

export const esp01Id = /^esp01-[0-9a-f]{12}$/

function message(reason: unknown) {
  return reason instanceof Error ? reason.message : '设备服务连接中断，请重试'
}

export function useRelayControl() {
  const devices = ref<RelayDevice[]>([])
  const credentials = ref<BindingCode>()
  const loading = ref(true)
  const refreshing = ref(false)
  const refreshed = ref(false)
  let feedbackTimer: ReturnType<typeof setTimeout>
  const busy = ref(false)
  const loadError = ref('')
  const actionError = ref('')
  const sending = reactive(new Set<string>())
  const commandErrors = reactive(new Map<string, string>())
  const feed = useMqttSession()
  const streaming = computed(
    () => feed.connected.value && feed.subscriptions.value.some((item) => item.active)
  )
  let disposed = false
  let renewing = false
  let refreshAgain = false
  let current: Promise<void> | undefined
  let topic = ''
  let timer: ReturnType<typeof setTimeout>

  function scheduleRefresh(delay: number) {
    clearTimeout(timer)
    if (!disposed) timer = setTimeout(refresh, delay)
  }

  async function connect() {
    if (renewing || feed.connected.value || feed.busy.value) return
    renewing = true
    try {
      const ticket = await relayApi.ticket()
      if (disposed || loadError.value) return
      topic = ticket.topic
      feed.connect({
        protocol: 'wss://',
        url: `${cloudSocketHost(location.host)}/api/iot/mqtt`,
        friendName: '设备反馈',
        clientId: ticket.clientId,
        username: 'web',
        password: ticket.password,
        singleUse: true
      })
    } catch (error) {
      feed.error.value = message(error)
    } finally {
      renewing = false
    }
  }

  async function load() {
    do {
      refreshAgain = false
      try {
        const rows = await relayApi.list()
        if (disposed) return
        const removed = devices.value.filter(
          (old) =>
            !rows.some(
              (row) => row.deviceId === old.deviceId && row.authVersion === old.authVersion
            )
        )
        if (removed.length) {
          const ids = new Set(removed.map((row) => row.deviceId))
          feed.messages.value = feed.messages.value.filter(
            (item) => !ids.has(JSON.parse(item.payload).deviceId)
          )
          for (const id of ids) commandErrors.delete(id)
        }
        devices.value = rows
        loadError.value = ''
        void connect()
      } catch (error) {
        if (disposed) return
        loadError.value = message(error)
        refreshed.value = false
        if (
          error instanceof Error &&
          'status' in error &&
          [401, 403].includes(Number(error.status))
        ) {
          devices.value = []
          commandErrors.clear()
          credentials.value = undefined
          feed.disconnect()
          feed.clearMessages()
          return
        }
      } finally {
        loading.value = false
      }
    } while (refreshAgain && !disposed)
    if (!disposed) {
      const pending = devices.value.some(
        (row) => esp01Id.test(row.deviceId) && row.commands[0]?.status === 'pending'
      )
      scheduleRefresh(pending ? 1500 : streaming.value || loadError.value ? 30000 : 5000)
    }
  }

  // Coalesce bursty ACK + state notifications, including events arriving during a list request.
  function refresh() {
    if (disposed) return
    clearTimeout(timer)
    if (current) refreshAgain = true
    else
      current = load().finally(() => {
        current = undefined
      })
    return current
  }

  async function refreshManually() {
    if (disposed || loading.value || busy.value || refreshing.value) return
    clearTimeout(feedbackTimer)
    refreshed.value = false
    refreshing.value = true
    try {
      await refresh()
      if (disposed || loadError.value) return
      refreshed.value = true
      feedbackTimer = setTimeout(() => {
        refreshed.value = false
      }, 3000)
    } finally {
      refreshing.value = false
    }
  }

  watch(feed.state, async (state) => {
    if (state === 'connected') {
      if (await feed.subscribe(topic, 1)) void refresh()
      else {
        feed.disconnect()
        scheduleRefresh(5000)
      }
    } else if (state === 'error') {
      scheduleRefresh(3000)
    }
  })
  watch(
    () => feed.received.value,
    (count) => {
      if (count) void refresh()
    }
  )

  async function operate(task: () => Promise<BindingCode | null>) {
    if (busy.value || disposed || loadError.value || loading.value) return false
    busy.value = true
    actionError.value = ''
    try {
      const result = await task()
      if (disposed) return false
      credentials.value = result ?? undefined
      return true
    } catch (error) {
      actionError.value = message(error)
      return false
    } finally {
      await refresh()
      busy.value = false
    }
  }

  async function send(device: RelayDevice, relay?: boolean) {
    const { deviceId, state } = device
    if (disposed || busy.value || loadError.value || loading.value) return
    if (
      device.model !== 'ESP-01S' ||
      device.productionStatus !== 'ready' ||
      !esp01Id.test(deviceId) ||
      sending.has(deviceId)
    )
      return
    if (!device.online || device.commands[0]?.status === 'pending') return
    if (relay !== undefined && (!device.fresh || !state)) return
    const requestId = nanoid()
    sending.add(deviceId)
    commandErrors.delete(deviceId)
    try {
      await relayApi.send(
        deviceId,
        relay !== undefined && state
          ? { action: 'set', requestId, relay, sessionId: state.sessionId, expectedSeq: state.seq }
          : { action: 'get', requestId }
      )
    } catch (error) {
      const rejected = error instanceof Error && 'status' in error && Number(error.status) < 500
      if (
        !devices.value.some(
          (row) => row.deviceId === deviceId && row.authVersion === device.authVersion
        )
      )
        return
      commandErrors.set(
        deviceId,
        rejected ? message(error) : '指令结果未知，请刷新状态后核对，未自动重发。'
      )
    } finally {
      await refresh()
      sending.delete(deviceId)
    }
  }

  void refresh()
  onScopeDispose(() => {
    disposed = true
    clearTimeout(timer)
    clearTimeout(feedbackTimer)
  })
  return {
    devices,
    credentials,
    busy,
    loading,
    loadError,
    actionError,
    commandErrors,
    sending,
    feed,
    streaming,
    refresh,
    refreshManually,
    refreshing,
    refreshed,
    send,
    operate
  }
}
