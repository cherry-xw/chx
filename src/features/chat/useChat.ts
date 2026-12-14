import { computed, onScopeDispose, reactive, ref, shallowRef, watch } from 'vue'
import { ChatApiError, chatApi, subscribeChat, type ChatCapabilities, type ChatConversation,
  type ChatConversationSummary, type ChatImage, type ChatReceipt, type ChatRequestStatus, type ChatStreamEvent, type ChatSubmission } from '@/api/chat'
import { getAuthSessionId, onTokenCleared, onTokenSessionChanged } from '@/api/middleware/token'
import { useUserInfoStore } from '@/stores/counter'
import { getConversationPath, type ChatComposerOptions, type ChatDraftImage } from './conversation'

const storageKey = 'site-chat-tab'
const searchKey = (userId: string) => `site-chat-search:${userId}`
function clearStoredTab() {
  try { sessionStorage.removeItem(storageKey) } catch { /* No stored state is accessible. */ }
}
// The app tab can be closed before sign-out; storage still belongs to the logged-out session.
onTokenCleared(clearStoredTab)
onTokenSessionChanged(clearStoredTab)

interface Pending {
  key: string
  conversationId: string | null
  parentId: string | null
  text: string
  images?: ChatImage[]
  requestId: string
  accepted?: boolean
  stop: boolean
}

const messages: Record<string, string> = {
  capabilities_changed: '可用设置已变化，请重新选择。', unsupported_options: '当前模型不支持本次设置。',
  conflict: '这段会话已有其他回答正在生成。', not_found: '回复节点已不存在。',
  model_unavailable: '聊天服务暂不可用。', busy: '模型当前繁忙，请稍后重试。', stopped: '已停止本次请求。'
}

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    if (signal.aborted) return resolve()
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
    const timer = window.setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}

export function useChat() {
  const user = useUserInfoStore()
  const accountId = computed(() => user.isLoggedIn ? user.userInfo?.id : undefined)
  const signal = shallowRef(new AbortController())
  const sessionId = ref<string | null>(null)
  const canOpen = computed(() => Boolean(sessionId.value))
  const capabilities = ref<ChatCapabilities>()
  const capabilitiesState = ref<ChatComposerOptions['capabilitiesState']>('loading')
  const modelId = ref<string | null>(null)
  const thinkingId = ref<string | null>(null)
  const search = ref(false)
  const history = ref<ChatConversationSummary[]>([])
  const historyError = ref('')
  const nextCursor = ref<string | null>(null)
  const loadingHistory = ref(false)
  const refreshing = ref(false)
  let capabilitiesVersion = 0
  let historyVersion = 0
  let viewVersion = 0
  const conversations = reactive(new Map<string, ChatConversation>())
  const pending = reactive(new Map<string, Pending>())
  const stopIntents = reactive(new Map<string, string>())
  const drafts = reactive(new Map<string, string>())
  const imageDrafts = reactive(new Map<string, ChatDraftImage[]>())
  const imageFiles = new Map<string, File>()
  const uploads = new Map<string, AbortController>()
  const noticeByView = reactive(new Map<string, string>())
  const paths = reactive(new Map<string, string | null>())
  const streams = new Set<string>()
  const conversationId = ref<string | null>(null)
  const blankId = ref<string>(crypto.randomUUID())
  const selectedId = ref<string | null>(null)
  const loadingView = ref(false)
  const viewError = ref('')
  const loadError = computed(() => viewError.value ||
    (capabilitiesState.value === 'error' ? '无法加载聊天模型。' : historyError.value))
  const sendBlocked = computed(() => Boolean(loadError.value || loadingView.value || refreshing.value))
  const viewKey = computed(() => conversationId.value ?? blankId.value)
  const conversation = computed(() => conversationId.value ? conversations.get(conversationId.value) : undefined)
  const activeTurn = computed(() => conversation.value?.turns.find(turn => turn.state === 'running'))
  const localPending = computed(() => pending.get(viewKey.value))
  const pendingQuestion = computed(() => {
    const item = localPending.value
    return item && (item.text || item.images?.length) ? {
      id: item.requestId, parentId: item.parentId, text: item.text, accepted: item.accepted
    } : undefined
  })
  const locked = computed(() => Boolean(activeTurn.value || localPending.value))
  const stopping = computed(() => Boolean(localPending.value?.stop || (activeTurn.value && stopIntents.has(activeTurn.value.requestId))))
  const notice = computed(() => conversation.value?.cleared ? '历史数据已被清除' : (noticeByView.get(viewKey.value) ?? ''))
  const draftKey = computed(() => `${viewKey.value}:${selectedId.value ?? ''}`)
  const draft = computed({
    get: () => pendingQuestion.value ? '' : (drafts.get(draftKey.value) ?? ''),
    set: value => { drafts.set(draftKey.value, value) }
  })
  const model = computed(() => capabilities.value?.models.find(model => model.id === modelId.value))
  function pathHasImages(id: string | null, retry = false) {
    return getConversationPath(conversation.value?.turns ?? [], id).some(turn =>
      (turn.state === 'completed' || (retry && turn.id === id)) && Boolean(turn.images?.length))
  }
  const draftImages = computed(() => imageDrafts.get(draftKey.value) ?? [])
  const imageIssue = computed(() => {
    if ((draftImages.value.length || pathHasImages(selectedId.value)) && !model.value?.image)
      return '当前模型不支持图片，请切换模型。'
    if (draftImages.value.some(image => image.state === 'uploading')) return '图片上传中，完成后可发送。'
    if (draftImages.value.some(image => image.state === 'failed')) return '请重试或移除上传失败的图片。'
    return ''
  })
  const searchAvailable = computed(() => Boolean(model.value?.search && (!model.value.searchThinkingIds ||
    (thinkingId.value !== null && model.value.searchThinkingIds.includes(thinkingId.value)))))
  const composer = computed<ChatComposerOptions>(() => ({ capabilitiesState: capabilitiesState.value,
    sendBlocked: sendBlocked.value,
    models: capabilities.value?.models ?? [], modelId: modelId.value, thinkingId: thinkingId.value,
    searchAvailable: searchAvailable.value, search: search.value, maxLength: capabilities.value?.maxLength ?? 0,
    locked: locked.value, stopping: stopping.value, imageLimits: capabilities.value?.images,
    draftImages: draftImages.value, imageIssue: imageIssue.value }))

  function storeTab() {
    if (!sessionId.value) return
    try {
      sessionStorage.setItem(storageKey, JSON.stringify({ sid: sessionId.value, pending: [...pending.values()], paths: [...paths],
        stopIntents: [...stopIntents], current: conversationId.value, blank: blankId.value }))
    } catch { /* In-memory drafts and running tasks remain available. */ }
  }

  async function loadCapabilities(chooseDefault = false) {
    const version = ++capabilitiesVersion
    const current = signal.value.signal
    capabilitiesState.value = 'loading'
    try {
      const result = await chatApi.capabilities(current)
      if (current.aborted || version !== capabilitiesVersion) return
      capabilities.value = result
      if (chooseDefault || !model.value) selectModel(result.defaultModelId)
      else if (model.value.thinking.length && !model.value.thinking.some(option => option.id === thinkingId.value))
        thinkingId.value = model.value.defaultThinkingId ?? null
      capabilitiesState.value = 'ready'
    } catch { if (!current.aborted && version === capabilitiesVersion) capabilitiesState.value = 'error' }
  }

  function selectModel(id: string | null) {
    modelId.value = id
    thinkingId.value = model.value?.defaultThinkingId ?? null
  }

  function setSearch(enabled: boolean) {
    const owner = accountId.value
    if (!owner || !sessionId.value || locked.value || loadingView.value || (enabled && !searchAvailable.value)) return
    search.value = enabled
    try { localStorage.setItem(searchKey(owner), String(enabled)) } catch { /* Keep the preference in this tab. */ }
  }

  async function loadHistory(more = false) {
    if (more && (loadingHistory.value || !nextCursor.value)) return
    const version = ++historyVersion
    const current = signal.value.signal
    loadingHistory.value = true
    historyError.value = ''
    try {
      const page = await chatApi.list(current, more ? nextCursor.value ?? undefined : undefined)
      if (current.aborted || version !== historyVersion) return
      history.value = more ? [...history.value, ...page.items.filter(item => !history.value.some(old => old.id === item.id))] : page.items
      nextCursor.value = page.nextCursor
    } catch { if (!current.aborted && version === historyVersion) historyError.value = '无法加载聊天历史。' }
    finally { if (!current.aborted && version === historyVersion) loadingHistory.value = false }
  }

  async function readConversation(id: string, current: AbortSignal) {
    const result = await chatApi.conversation(id, current)
    current.throwIfAborted()
    const saved = conversations.get(id)
    if (saved) {
      for (const turn of result.turns) {
        const newer = saved.turns.find(item => item.attemptId === turn.attemptId && item.version > turn.version)
        if (newer) Object.assign(turn, newer)
      }
    }
    conversations.set(id, result)
    const active = result.turns.find(turn => turn.state === 'running')
    if (active) {
      if (conversationId.value === id) selectedId.value = active.id
      void receive({ conversationId: id, turnId: active.id, attemptId: active.attemptId, state: active.state }, current)
    }
    return result
  }

  async function openConversation(id: string, restore = false) {
    if (!restore && (locked.value || loadingView.value)) return
    const version = ++viewVersion
    const current = signal.value.signal
    const previousSelection = conversationId.value === id && conversation.value ? selectedId.value : undefined
    if (conversationId.value !== id) selectedId.value = null
    conversationId.value = id
    viewError.value = ''
    loadingView.value = true
    try {
      const result = await readConversation(id, current)
      if (current.aborted || version !== viewVersion) return
      const saved = previousSelection === undefined ? paths.get(id) : previousSelection
      selectedId.value = result.turns.find(turn => turn.state === 'running')?.id ??
        (saved === null || result.turns.some(turn => turn.id === saved) ? saved ?? null : result.turns.at(-1)?.id ?? null)
    } catch (error) {
      if (current.aborted || version !== viewVersion) return
      if (error instanceof ChatApiError && error.status === 404) {
        conversations.delete(id)
        newConversation('原会话已不存在。')
      } else viewError.value = '无法读取这段会话。'
    } finally {
      if (!current.aborted && version === viewVersion) { loadingView.value = false; storeTab() }
    }
  }

  async function refreshChat() {
    if (!canOpen.value || refreshing.value || locked.value || loadingView.value) return
    const current = signal.value.signal
    const id = conversationId.value
    refreshing.value = true
    try {
      await Promise.all([loadCapabilities(), loadHistory(), id ? openConversation(id) : undefined])
    } finally {
      if (!current.aborted) refreshing.value = false
    }
  }

  function selectTurn(id: string | null) {
    if (locked.value || loadingView.value || !conversationId.value) return
    selectedId.value = id
    paths.set(conversationId.value, id)
    storeTab()
  }

  function editTurn(id: string) {
    if (locked.value || loadingView.value) return
    const turn = conversation.value?.turns.find(turn => turn.id === id)
    if (!turn) return
    selectTurn(turn.parentId)
    draft.value = turn.question
    clearImages(draftKey.value, true)
    if (turn.images?.length && conversationId.value) {
      const id = conversationId.value
      imageDrafts.set(draftKey.value, turn.images.map(image => ({
        key: image.id, name: image.name, image, conversationId: id, state: 'ready'
      })))
    }
  }

  function releaseImage(item: ChatDraftImage, discard: boolean) {
    uploads.get(item.key)?.abort()
    uploads.delete(item.key)
    imageFiles.delete(item.key)
    if (item.url) URL.revokeObjectURL(item.url)
    if (discard && item.image && !item.conversationId) {
      const current = signal.value.signal
      const view = viewKey.value
      void chatApi.discardImage(item.image.id, current).catch(() => {
        if (!current.aborted) noticeByView.set(view, '图片已从草稿移除；未使用的上传将由服务自动清理。')
      })
    }
  }

  function clearImages(key: string, discard = false) {
    for (const item of imageDrafts.get(key) ?? []) releaseImage(item, discard)
    imageDrafts.delete(key)
  }

  function removeImage(key: string) {
    if (locked.value || loadingView.value) return
    const item = draftImages.value.find(item => item.key === key)
    if (!item) return
    releaseImage(item, true)
    imageDrafts.set(draftKey.value, draftImages.value.filter(row => row.key !== key))
  }

  async function uploadImage(item: ChatDraftImage, file: File) {
    const controller = new AbortController()
    uploads.set(item.key, controller)
    const current = AbortSignal.any([signal.value.signal, controller.signal, AbortSignal.timeout(120_000)])
    item.state = 'uploading'
    item.progress = 0
    item.error = undefined
    try {
      const result = await chatApi.uploadImage(file, current, (percent) => { item.progress = percent })
      current.throwIfAborted()
      item.image = result
      item.state = 'ready'
      imageFiles.delete(item.key)
    } catch (error) {
      if (!controller.signal.aborted && !signal.value.signal.aborted) {
        item.state = 'failed'
        item.error = error instanceof ChatApiError ? error.message : '上传失败，请重试。'
      }
    } finally {
      if (uploads.get(item.key) === controller) uploads.delete(item.key)
    }
  }

  function retryImage(key: string) {
    if (locked.value || loadingView.value) return
    const image = draftImages.value.find(item => item.key === key)
    const file = imageFiles.get(key)
    if (image?.state === 'failed' && file) void uploadImage(image, file)
  }

  function addImages(files: File[]) {
    const limits = capabilities.value?.images
    if (locked.value || loadingView.value || !limits) return
    noticeByView.delete(viewKey.value)
    const items = [...draftImages.value]
    for (const file of files) {
      if (items.length >= limits.maxCount) {
        noticeByView.set(viewKey.value, `每条消息最多添加 ${limits.maxCount} 张图。`)
        break
      }
      if (file.size > limits.maxBytes || !file.size || (file.type && !limits.types.includes(file.type))) {
        noticeByView.set(viewKey.value, `请选择 PNG 或 JPEG，单张不超过 ${limits.maxBytes / 1024 / 1024} MiB。`)
        continue
      }
      const item = reactive<ChatDraftImage>({ key: crypto.randomUUID(), name: file.name || '图片', url: URL.createObjectURL(file), state: 'uploading' })
      items.push(item)
      imageFiles.set(item.key, file)
      void uploadImage(item, file)
    }
    imageDrafts.set(draftKey.value, items)
  }

  function newConversation(message = '') {
    viewVersion++
    loadingView.value = false
    viewError.value = ''
    conversationId.value = null
    selectedId.value = null
    const oldBlank = blankId.value
    blankId.value = crypto.randomUUID()
    if (!pending.has(oldBlank)) { drafts.delete(`${oldBlank}:`); clearImages(`${oldBlank}:`, true) }
    if (message) noticeByView.set(blankId.value, message)
    storeTab()
  }

  function apply(receipt: ChatReceipt, event: ChatStreamEvent) {
    const turn = conversations.get(receipt.conversationId)?.turns.find(turn => turn.attemptId === receipt.attemptId)
    if (!turn) return false
    if (event.type === 'snapshot') {
      if (event.snapshot.version >= turn.version) Object.assign(turn, event.snapshot)
      return true
    }
    if (event.version <= turn.version) return true
    if (event.version !== turn.version + 1) return false
    switch (event.type) {
      case 'start': turn.omittedTurns = event.omittedTurns; break
      case 'text': turn.answer += event.text; break
      case 'thinking': turn.thinking = (turn.thinking ?? '') + event.text; break
      case 'step': {
        const index = turn.steps.findIndex(step => step.id === event.step.id)
        turn.steps[index < 0 ? turn.steps.length : index] = { ...event.step, live: true }
        break
      }
      case 'terminal': Object.assign(turn, { state: event.state, errorCode: event.errorCode, steps: event.steps, contextEstimate: event.contextEstimate }); break
    }
    turn.version = event.version
    return true
  }

  async function receive(receipt: ChatReceipt, current: AbortSignal) {
    const id = receipt.attemptId
    if (streams.has(id)) return
    streams.add(id)
    let backoff = 500
    try {
      while (!current.aborted) {
        try {
          for await (const event of subscribeChat(id, receipt.conversationId, current)) {
            if (current.aborted) return
            if (!apply(receipt, event)) break
            backoff = 500
            if (event.type === 'terminal' || (event.type === 'snapshot' && event.snapshot.state !== 'running')) {
              void loadHistory()
              return
            }
          }
        } catch (error) {
          if (current.aborted) return
          if (error instanceof ChatApiError && [403, 404, 410].includes(error.status)) {
            conversations.delete(receipt.conversationId)
            if (conversationId.value === receipt.conversationId) newConversation('原回答已无法访问。')
            void loadHistory()
            return
          }
        }
        if (!current.aborted) await delay(backoff, current)
        backoff = Math.min(backoff * 2, 15_000)
      }
    } finally { if (!current.aborted) streams.delete(id) }
  }

  async function settle(item: Pending, status: ChatRequestStatus, current: AbortSignal) {
    if (current.aborted || pending.get(item.key)?.requestId !== item.requestId) return
    if (!('attemptId' in status)) {
      pending.delete(item.key)
      noticeByView.set(item.key, messages[status.code] ?? '消息未受理，草稿已保留。')
      if (status.code === 'capabilities_changed') void loadCapabilities()
      if (status.code === 'conflict' && item.conversationId) await readConversation(item.conversationId, current).catch(() => undefined)
      storeTab()
      return
    }
    item.accepted = true
    try {
      await readConversation(status.conversationId, current)
    } catch (error) {
      if (current.aborted) return
      if (error instanceof ChatApiError && [403, 404, 410].includes(error.status)) {
        pending.delete(item.key)
        if (viewKey.value === item.key) newConversation('原会话已无法访问。')
        storeTab()
        return
      }
      throw error
    }
    if (current.aborted || pending.get(item.key)?.requestId !== item.requestId) return
    if (viewKey.value === item.key) {
      conversationId.value = status.conversationId
      selectedId.value = status.turnId
      paths.set(status.conversationId, status.turnId)
    }
    if (item.text) drafts.delete(`${item.key}:${item.parentId ?? ''}`)
    if (item.images?.length) clearImages(`${item.key}:${item.parentId ?? ''}`)
    pending.delete(item.key)
    storeTab()
    void loadHistory()
  }

  async function reconcile(item: Pending, current: AbortSignal) {
    let backoff = 500
    while (!current.aborted && pending.has(item.key)) {
      try {
        const res = item.stop ? await chatApi.stop(item.requestId, current) : await chatApi.status(item.requestId, current)
        await settle(item, res, current)
        return
      } catch (error) {
        if (current.aborted || !pending.has(item.key)) return
        if (error instanceof ChatApiError && [403, 410].includes(error.status)) {
          pending.delete(item.key)
          noticeByView.set(item.key, error.message)
          storeTab()
          return
        }
        noticeByView.set(item.key, item.stop ? '停止尚未确认，正在重新连接。' : '正在确认原请求，问题不会自动重发。')
      }
      await delay(backoff, current)
      backoff = Math.min(backoff * 2, 15_000)
    }
  }

  async function send(retryTurnId?: string) {
    if (locked.value || sendBlocked.value || !model.value || !capabilities.value || capabilitiesState.value !== 'ready') return
    if (conversation.value?.cleared || (retryTurnId && !conversationId.value)) return
    if ((model.value.thinking.length && !model.value.thinking.some(option => option.id === thinkingId.value)) ||
      (search.value && !searchAvailable.value)) return
    const text = draft.value.trim()
    if (retryTurnId ? (!model.value.image && pathHasImages(retryTurnId, true)) : imageIssue.value) return
    const images = retryTurnId ? undefined : draftImages.value.flatMap(item => item.image ? [item.image] : [])
    if (!retryTurnId && ((!text && images?.length !== 1) || text.length > capabilities.value.maxLength || (conversationId.value && !conversation.value))) return
    const key = viewKey.value
    const current = signal.value.signal
    const item = reactive<Pending>({ key, conversationId: conversationId.value, parentId: selectedId.value, text: retryTurnId ? '' : text, images,
      requestId: crypto.randomUUID(), stop: false })
    pending.set(key, item)
    noticeByView.delete(key)
    storeTab()
    const settings: ChatSubmission = { requestId: item.requestId, modelId: model.value.id, thinkingId: thinkingId.value,
      search: search.value, capabilityVersion: capabilities.value.version }
    try {
      const receipt = retryTurnId && item.conversationId ? await chatApi.retry(retryTurnId, { ...settings, conversationId: item.conversationId }, current) : await chatApi.send({ ...settings,
        conversationId: item.conversationId, parentId: item.parentId, text, ...(images?.length ? { imageIds: images.map(image => image.id) } : {}) }, current)
      await settle(item, receipt, current)
    } catch (error) {
      if (current.aborted || !pending.has(key)) return
      if (error instanceof ChatApiError && (error.code || [400, 403, 410, 413].includes(error.status))) {
        await settle(item, { state: 'rejected', code: error.code ?? 'invalid_request' }, current)
        if (pending.has(key)) return
        noticeByView.set(key, error.message)
      } else {
        void reconcile(item, current)
      }
    }
  }

  async function stop() {
    if (stopping.value) return
    const current = signal.value.signal
    const item = localPending.value
    if (item) {
      item.stop = true
      storeTab()
      void reconcile(item, current)
      return
    }
    const turn = activeTurn.value
    if (!turn) return
    const { requestId } = turn
    stopIntents.set(requestId, viewKey.value)
    storeTab()
    await confirmStop(requestId, viewKey.value, current)
  }

  async function confirmStop(requestId: string, key: string, current: AbortSignal) {
    let backoff = 500
    while (!current.aborted) {
      try {
        await chatApi.stop(requestId, current)
        noticeByView.delete(key)
        break
      } catch (error) {
        if (current.aborted) return
        if (error instanceof ChatApiError && [403, 410].includes(error.status)) {
          noticeByView.set(key, error.message)
          break
        }
        noticeByView.set(key, '停止尚未确认，正在重新连接。')
      }
      await delay(backoff, current)
      backoff = Math.min(backoff * 2, 15_000)
    }
    if (current.aborted) return
    stopIntents.delete(requestId)
    storeTab()
  }

  async function updateHistory(id: string, title: string | null) {
    if (locked.value || loadingView.value) return false
    const current = signal.value.signal
    try {
      if (title !== null) {
        const updated = await chatApi.rename(id, title, current)
        current.throwIfAborted()
        const saved = conversations.get(id)
        if (saved) saved.title = updated.title
      } else {
        await chatApi.remove(id, current)
        current.throwIfAborted()
        conversations.delete(id)
        paths.delete(id)
        for (const key of drafts.keys()) if (key.startsWith(`${id}:`)) drafts.delete(key)
        for (const key of imageDrafts.keys()) if (key.startsWith(`${id}:`)) clearImages(key, true)
        if (conversationId.value === id) newConversation()
        storeTab()
      }
      if (!current.aborted) void loadHistory()
      return true
    } catch {
      return false
    }
  }

  function clear(removeStored: boolean) {
    signal.value.abort()
    signal.value = new AbortController()
    sessionId.value = null
    pending.clear(); paths.clear(); streams.clear(); stopIntents.clear(); drafts.clear(); noticeByView.clear(); conversations.clear()
    for (const key of imageDrafts.keys()) clearImages(key)
    history.value = []; historyError.value = ''; nextCursor.value = null; loadingHistory.value = false
    refreshing.value = false
    capabilities.value = undefined; capabilitiesState.value = 'loading'; modelId.value = null; thinkingId.value = null; search.value = false
    newConversation()
    if (removeStored) clearStoredTab()
  }

  function initialize() {
    const owner = accountId.value
    const id = owner ? getAuthSessionId(owner) : null
    if (!id || !owner) return clear(true)
    if (sessionId.value === id) return
    clear(false)
    sessionId.value = id
    try { search.value = localStorage.getItem(searchKey(owner)) === 'true' } catch { /* Use the default preference. */ }
    const current = signal.value.signal
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null') as {
        sid: string; pending: Pending[]; paths: [string, string | null][]; stopIntents?: [string, string][];
        current: string | null; blank: string
      } | null
      if (saved?.sid === id) {
        blankId.value = saved.blank
        for (const [id, turn] of saved.paths) paths.set(id, turn)
        for (const [requestId, key] of saved.stopIntents ?? []) {
          stopIntents.set(requestId, key)
          void confirmStop(requestId, key, current)
        }
        for (const item of saved.pending) {
          const tracked = reactive(item)
          pending.set(item.key, tracked)
          if (item.text) drafts.set(`${item.key}:${item.parentId ?? ''}`, item.text)
          if (item.images?.length) imageDrafts.set(`${item.key}:${item.parentId ?? ''}`, item.images.map(image => ({
            key: image.id, name: image.name, image, state: 'ready'
          })))
          void reconcile(tracked, current)
        }
        if (saved.current) void openConversation(saved.current, true)
      } else sessionStorage.removeItem(storageKey)
    } catch { /* Session storage is optional. */ }
    void loadCapabilities(true)
    void loadHistory()
  }

  const cleared = onTokenCleared(() => clear(true))
  const replaced = onTokenSessionChanged(initialize)
  watch(accountId, initialize, { immediate: true, flush: 'sync' })
  onScopeDispose(() => { cleared(); replaced(); signal.value.abort(); for (const key of imageDrafts.keys()) clearImages(key) })

  return { canOpen, sessionId, capabilitiesState, composer, history, historyError, loadingHistory, nextCursor, conversationId, conversation,
    loadingView, loadError, refreshing, selectedId, draft, pendingQuestion, notice, locked, thinkingId, setSearch, selectModel, selectTurn, editTurn, newConversation,
    openConversation, refreshChat, loadHistory, send, stop, updateHistory, addImages, removeImage, retryImage, pathHasImages }
}
