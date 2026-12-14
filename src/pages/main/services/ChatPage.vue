<script setup lang="ts">
import { computed, onActivated, onDeactivated, onMounted, onScopeDispose, ref, watch } from 'vue'
import { Clock, Plus } from '@element-plus/icons-vue'
import ChatWorkspace from '@/features/chat/ChatWorkspace.vue'
import ChatHistory from '@/features/chat/ChatHistory.vue'
import ChatColumnResize from '@/features/chat/ChatColumnResize.vue'
import { useChat } from '@/features/chat/useChat'

const {
  canOpen,
  sessionId,
  composer,
  history,
  historyError,
  loadingHistory,
  nextCursor,
  conversation,
  conversationId,
  loadingView,
  loadError,
  refreshing,
  selectedId,
  draft,
  pendingQuestion,
  notice,
  locked,
  thinkingId,
  setSearch,
  selectModel,
  selectTurn,
  editTurn,
  newConversation,
  openConversation,
  refreshChat,
  loadHistory,
  send,
  stop,
  updateHistory,
  addImages,
  removeImage,
  retryImage,
  pathHasImages
} = useChat()
const page = ref<HTMLElement>()
const workspace = ref<InstanceType<typeof ChatWorkspace>>()
const focusOnEntry = ref(false)
const toggle = ref<HTMLButtonElement>()
const drawer = ref<HTMLDialogElement>()
const drawerOpen = ref(false)
const narrow = ref(false)
const historyWidth = ref(15)
const viewportLimit = ref<number>()
const selectedTurn = computed(() =>
  conversation.value?.turns.find((turn) => turn.id === selectedId.value)
)
const retryable = computed(() =>
  ['failed', 'stopped', 'interrupted'].includes(selectedTurn.value?.state ?? '')
)
const actionLocked = computed(() => locked.value || loadingView.value)
const loadingLabel = computed(() => {
  if (refreshing.value) return '正在刷新聊天'
  if (loadingView.value) return '正在打开这段聊天'
  if (!conversationId.value && composer.value.capabilitiesState === 'loading')
    return '正在准备聊天模型'
  return undefined
})
const canRetry = computed(
  () =>
    !composer.value.sendBlocked && composer.value.capabilitiesState === 'ready' &&
    composer.value.models.some(
      (model) =>
        model.id === composer.value.modelId &&
        (model.image || !pathHasImages(selectedId.value, true)) &&
        (!model.thinking.length ||
          model.thinking.some((option) => option.id === composer.value.thinkingId))
    ) &&
    (!composer.value.search || composer.value.searchAvailable)
)

let resize: ResizeObserver | undefined
let viewport: VisualViewport | null
function size() {
  if (!page.value) return
  const rect = page.value.getBoundingClientRect()
  narrow.value = rect.width < 800
  viewportLimit.value =
    viewport && viewport.scale === 1 && window.innerHeight - viewport.height > 120
      ? Math.max(180, viewport.offsetTop + viewport.height - Math.max(rect.top, viewport.offsetTop))
      : undefined
}
onMounted(() => {
  focusOnEntry.value = true
  viewport = window.visualViewport
  viewport?.addEventListener('resize', size)
  viewport?.addEventListener('scroll', size)
  if (typeof ResizeObserver !== 'undefined') {
    resize = new ResizeObserver(size)
    if (page.value) resize.observe(page.value)
  }
  size()
})
onActivated(() => {
  focusOnEntry.value = true
  if (canOpen.value && !refreshing.value) void loadHistory()
  size()
})
onDeactivated(() => {
  focusOnEntry.value = false
})
watch(
  () => focusOnEntry.value && canOpen.value && !actionLocked.value && workspace.value,
  (ready) => {
    if (!ready) return
    focusOnEntry.value = false
    ready.focus()
  },
  { flush: 'post' }
)
onScopeDispose(() => {
  resize?.disconnect()
  viewport?.removeEventListener('resize', size)
  viewport?.removeEventListener('scroll', size)
})
watch(sessionId, () => {
  drawer.value?.close()
  drawerOpen.value = false
}, { flush: 'sync' })
watch(
  () => [locked.value, narrow.value, canOpen.value],
  () => {
    if (locked.value || !narrow.value || !canOpen.value) drawer.value?.close()
  }
)

function toggleHistory() {
  if (actionLocked.value) return
  drawer.value?.showModal()
  drawerOpen.value = Boolean(drawer.value?.open)
}

function closeHistory() {
  drawerOpen.value = false
  toggle.value?.focus()
}

function choose(id: string) {
  if (actionLocked.value) return
  drawer.value?.close()
  void openConversation(id)
}
</script>

<template>
  <main
    ref="page"
    class="chat-page"
    aria-label="聊天"
    :class="{ 'with-history': canOpen, 'chat-narrow': narrow }"
    :style="{
      '--history-width': `${historyWidth}%`,
      minBlockSize: viewportLimit === undefined ? undefined : '0',
      maxBlockSize: viewportLimit === undefined ? undefined : `${viewportLimit}px`
    }"
  >
    <template v-if="sessionId">
      <aside :key="`history-${sessionId}`" id="chat-history-panel" class="chat-history" aria-label="会话">
        <button
          class="chat-action new-chat"
          type="button"
          aria-label="新建会话"
          title="新建会话"
          @click="newConversation()"
        >
          <Plus aria-hidden="true" /><span v-if="!narrow">新建会话</span>
        </button>
        <button
          v-if="narrow"
          ref="toggle"
          class="chat-action"
          type="button"
          aria-label="聊天历史"
          title="聊天历史"
          :disabled="actionLocked"
          :aria-expanded="drawerOpen"
          aria-controls="chat-history"
          @click="toggleHistory"
        >
          <Clock aria-hidden="true" />
        </button>
        <ChatHistory
          v-else
          id="chat-history"
          class="history-scroll"
          :history="history"
          :selected="conversationId"
          :locked="actionLocked"
          :loading="loadingHistory"
          :error="historyError"
          :more="Boolean(nextCursor)"
          :update="updateHistory"
          @select="choose"
          @load="loadHistory"
        />
      </aside>
      <ChatColumnResize
        v-if="!narrow"
        v-model="historyWidth"
        side="left"
        label="调整历史栏宽度"
        controls="chat-history-panel"
        :min="14"
        :max="32"
      />
      <dialog
        v-if="narrow"
        :key="`drawer-${sessionId}`"
        id="chat-history"
        ref="drawer"
        class="history-drawer"
        aria-label="聊天历史"
        @close="closeHistory"
      >
        <header>
          <h2>聊天历史</h2>
          <button type="button" autofocus @click="drawer?.close()">关闭</button>
        </header>
        <ChatHistory
          class="history-scroll"
          :history="history"
          :selected="conversationId"
          :locked="actionLocked"
          :loading="loadingHistory"
          :error="historyError"
          :more="Boolean(nextCursor)"
          :update="updateHistory"
          @select="choose"
          @load="loadHistory"
        />
      </dialog>
      <ChatWorkspace
        :key="`workspace-${sessionId}`"
        ref="workspace"
        v-model="draft"
        :turns="conversation?.turns ?? []"
        :selected-id="selectedId"
        :pending-question="pendingQuestion"
        :conversation-id="conversationId"
        :narrow="narrow"
        :loading-label="loadingLabel"
        :load-error="loadError"
        :retry-disabled="actionLocked || refreshing"
        :notice="conversation?.cleared ? undefined : notice"
        :composer="loadingView ? { ...composer, capabilitiesState: 'loading' } : composer"
        :cleared="conversation?.cleared"
        @select="selectTurn"
        @edit="editTurn"
        @send="send()"
        @add-images="addImages"
        @remove-image="removeImage"
        @retry-image="retryImage"
        @stop="stop"
        @select-model="selectModel"
        @select-thinking="thinkingId = $event"
        @set-search="setSearch"
        @reload="refreshChat"
      >
        <template #retry-answer>
          <button
            v-if="!actionLocked && retryable && canRetry && selectedId"
            type="button"
            class="chat-action"
            @click="send(selectedId)"
          >
            重试此回答
          </button>
        </template>
      </ChatWorkspace>
    </template>
    <section v-else class="chat-locked">
      <h1>聊天</h1>
      <p>请登录后使用聊天。</p>
      <RouterLink :to="{ name: 'services' }">返回个人服务</RouterLink>
    </section>
  </main>
</template>

<style scoped>
.chat-page {
  height: 100%;
  min-width: 0;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
}
.with-history {
  min-inline-size: 18rem;
  min-block-size: 24rem;
  grid-template-columns: var(--history-width) 10px minmax(0, 1fr);
}
.with-history.chat-narrow {
  grid-template-columns: auto minmax(0, 1fr);
}
.chat-history {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
  min-height: 0;
  padding: 12px 8px;
  min-width: 0;
}
.chat-narrow .chat-history {
  padding-inline: 4px;
  border-inline-end: 1px solid var(--color-border);
}
.history-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.chat-history .chat-action {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 36px;
}
.chat-history .chat-action svg {
  width: 1rem;
  height: 1rem;
}
dialog {
  margin: 0 auto 0 0;
  width: min(90vw, 24rem);
  height: 100dvh;
  max-height: 100dvh;
  padding: 12px;
  overflow-y: auto;
  color: var(--color-text);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
}
dialog::backdrop {
  background: rgb(0 0 0 / 45%);
}
.history-drawer[open] {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
}
dialog header {
  display: flex;
  justify-content: space-between;
  margin-bottom: 8px;
}
h2 {
  margin: 0 0 8px;
  font-size: 1rem;
  font-weight: 600;
}
.chat-action,
header button {
  padding: 4px 8px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
}
.chat-action:enabled,
header button {
  cursor: pointer;
}
.chat-action:focus-visible,
header button:focus-visible {
  outline: 2px solid var(--color-accent);
}
.chat-locked {
  padding: 12px;
}
</style>
