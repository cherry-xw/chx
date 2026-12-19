import { computed, onActivated, onDeactivated, onMounted, onScopeDispose, ref, watch } from 'vue'
import { subscribeTransfer, transferApi, type TransferMessage, type Peer } from '@/api/transfer'
import { getAuthSessionId, onTokenSessionChanged } from '@/api/middleware/token'
import { useUserInfoStore } from '@/stores/counter'
import { useDirect } from './useDirect'

export function useTransfer() {
  const user = useUserInfoStore()
  const name = navigator.userAgent.match(/iPhone|iPad|Android|Windows|Macintosh|Linux/)?.[0] ?? '浏览器'
  const self = ref('')
  const session = ref<string | null>(null)
  const peers = ref<Peer[]>([])
  const messages = ref<TransferMessage[]>([])
  const more = ref(false)
  const loading = ref(false)
  const notice = ref('')
  const draft = ref('')
  const posting = ref(false)
  const status = ref('同步中')
  const direct = useDirect(() => self.value, text => { notice.value = text })
  const busy = computed(() => direct.sending.value || direct.receiving.value)
  let active = false
  let stream: AbortController | undefined
  let idle: ReturnType<typeof setTimeout> | undefined
  let retry: ReturnType<typeof setTimeout>
  let watchdog: ReturnType<typeof setTimeout>
  let delay = 1000
  let revision = 0
  let pending: { text: string; key: string } | undefined

  function disconnect() {
    clearTimeout(retry)
    clearTimeout(watchdog)
    stream?.abort()
    stream = undefined
    self.value = ''
    peers.value = []
    direct.close()
    revision++
    loading.value = false
  }

  function start() {
    if (stream || !session.value || !active || document.hidden) return
    const controller = new AbortController()
    stream = controller
    status.value = '同步中'
    const resetTimeout = () => {
      clearTimeout(watchdog)
      watchdog = setTimeout(() => controller.abort(), 45000)
    }
    resetTimeout()
    void subscribeTransfer(name, controller.signal, event => {
      resetTimeout()
      switch (event.type) {
        case 'ready':
          delay = 1000
          self.value = event.id
          status.value = '同步在线'
          messages.value = event.items
          more.value = event.items.length === 50
          break
        case 'peers':
          peers.value = event.items.filter(item => item.id !== self.value)
          if (direct.target.value && !peers.value.some(item => item.id === direct.target.value)) direct.close('对方已离线')
          break
        case 'message': messages.value.unshift(event.item); break
        case 'remove':
          revision++
          messages.value = event.id ? messages.value.filter(m => m.id !== event.id) : []
          if (!event.id) more.value = false
          break
        case 'tick': messages.value = messages.value.filter(m => m.created > event.cutoff); break
        case 'signal': void direct.signal(event); break
      }
    }).catch(() => {
      if (stream !== controller) return
      disconnect()
      status.value = '同步断开，正在重连'
      retry = setTimeout(start, delay)
      delay = Math.min(30000, delay * 2)
    })
  }

  function visibility() {
    clearTimeout(idle)
    if (active && !document.hidden) start()
    else if (!busy.value) idle = setTimeout(disconnect, 30000)
  }
  function updateSession() {
    const owner = user.userInfo?.id
    const id = owner ? getAuthSessionId(owner) : null
    if (id === session.value) return
    disconnect()
    direct.forget()
    session.value = id
    messages.value = []
    more.value = posting.value = false
    pending = undefined
    notice.value = draft.value = ''
    visibility()
  }
  const unsubscribe = onTokenSessionChanged(updateSession)
  watch(() => user.userInfo?.id, updateSession, { immediate: true, flush: 'sync' })
  watch(busy, visibility)
  onMounted(() => {
    document.addEventListener('visibilitychange', visibility)
    active = true
    visibility()
  })
  onActivated(() => { active = true; visibility() })
  onDeactivated(() => { active = false; visibility() })
  onScopeDispose(() => {
    unsubscribe()
    document.removeEventListener('visibilitychange', visibility)
    clearTimeout(idle)
    disconnect()
    direct.forget()
  })

  async function sendText() {
    if (posting.value || !self.value || !draft.value.trim()) return
    const current = session.value
    posting.value = true
    try {
      if (pending?.text !== draft.value) pending = { key: crypto.randomUUID(), text: draft.value }
      const { key, text } = pending
      await transferApi.save(self.value, key, { text })
      if (session.value !== current) return
      if (draft.value === text) draft.value = ''
      pending = undefined
      notice.value = ''
    } catch {
      if (current === session.value) notice.value = '未确认发送结果，请重试'
    } finally { if (current === session.value) posting.value = false }
  }
  async function older() {
    const last = messages.value.at(-1)
    if (!last || loading.value) return
    const version = revision
    const current = stream
    loading.value = true
    try {
      const items = await transferApi.older(last.id)
      if (revision !== version) return
      messages.value.push(...items)
      more.value = items.length === 50
    } catch { if (current === stream) notice.value = '历史加载失败，请重试' }
    finally { if (current === stream) loading.value = false }
  }
  async function remove(id?: number) {
    if (!window.confirm(id ? '从所有设备删除这条记录？' : '清空所有设备的互传记录？')) return
    const current = stream
    try { await transferApi.remove(id) }
    catch { if (current === stream) notice.value = '删除失败，请刷新确认' }
  }
  return { ...direct, session, self, name, status, peers, busy, messages, more, loading, older, notice, draft, posting, sendText, remove }
}
