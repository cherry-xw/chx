<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import { ChatDotRound, Connection, Document } from '@element-plus/icons-vue'
import ChatAnswer from './ChatAnswer.vue'
import ChatBranchTree from './ChatBranchTree.vue'
import ChatColumnResize from './ChatColumnResize.vue'
import ChatEmptyState from './ChatEmptyState.vue'
import ChatImageViewer from './ChatImageViewer.vue'
import ChatLoading from './ChatLoading.vue'
import ChatMessageCopy from './ChatMessageCopy.vue'
import ChatPrivateImage from './ChatPrivateImage.vue'
import ChatSteps from './ChatSteps.vue'
import { getConversationPath, sentTimeFormat, stateLabels, type ChatPendingQuestion, type ChatTurn } from './conversation'

const props = defineProps<{
  turns: readonly ChatTurn[]
  selectedId: string | null
  pendingQuestion?: ChatPendingQuestion
  conversationId?: string | null
  locked: boolean
  loadingLabel?: string
  loadError?: string
  retryDisabled?: boolean
  notice?: string
  cleared?: boolean
  liveStepId?: string
  narrow?: boolean
}>()
const emit = defineEmits<{ select: [turnId: string]; edit: [turnId: string]; reload: [] }>()
const path = computed(() => getConversationPath(
  props.turns, props.pendingQuestion ? props.pendingQuestion.parentId : props.selectedId
))
const errorDetails: Readonly<Record<string, string>> = {
  model_unavailable: '模型暂不可用',
  busy: '模型繁忙，请稍后重试',
  timeout: '等待模型超时',
  capabilities_changed: '可用设置已变化，请刷新可用能力后重试',
  unsupported_options: '当前选项已不可用',
  invalid_output: '模型未返回有效回复',
  unexpected_tool: '模型请求了未获准的工具',
  input_too_large: '本轮问题超过模型输入上限',
  interrupted: '连接中断，已保存收到的内容'
}
const branchesId = useId()
const desktopBranchesId = useId()
const branchWidth = ref(15)
const drawer = ref<HTMLDialogElement>()
const drawerOpen = ref(false)
const trigger = ref<HTMLButtonElement>()
const reading = ref<HTMLElement>()
const viewer = ref<InstanceType<typeof ChatImageViewer>>()
const nearBottom = ref(true)
const messageAnchorInset = 16
let locateIntent: symbol | undefined

function openImages(turn: ChatTurn, index: number, source: string) {
  if (!props.conversationId || !turn.images) return
  const conversationId = props.conversationId
  viewer.value?.open(turn.images.map(image => ({ image, name: image.name, conversationId })), index, source)
}
watch([() => props.conversationId, () => props.selectedId, () => props.cleared], () => viewer.value?.close())

function trackScroll() {
  const node = reading.value
  if (node && Number.isFinite(node.scrollHeight))
    nearBottom.value = node.scrollHeight - node.clientHeight - node.scrollTop < 80
}

function bottom() {
  const node = reading.value
  if (node && Number.isFinite(node.scrollHeight)) node.scrollTop = node.scrollHeight
  nearBottom.value = true
}

function followAnswer(id: string) {
  if (id === path.value.at(-1)?.id && !locateIntent && nearBottom.value) bottom()
}

function togglePaths() {
  if (props.locked) return
  drawer.value?.showModal()
  drawerOpen.value = Boolean(drawer.value?.open)
}
function closePaths() {
  drawerOpen.value = false
  trigger.value?.focus()
}
async function selectPath(leafId: string, anchorId: string) {
  if (props.locked) return
  const intent = Symbol()
  locateIntent = intent
  nearBottom.value = false
  drawer.value?.close()
  if (leafId !== props.selectedId) emit('select', leafId)
  await nextTick()
  if (intent !== locateIntent) return
  locateIntent = undefined
  const node = reading.value
  const target = node?.querySelector?.<HTMLElement>(`[data-turn-id="${CSS.escape(anchorId)}"]`)
  if (node && target) {
    node.scrollTop = Math.max(0, target.offsetTop - messageAnchorInset)
    trackScroll()
  }
}
watch(
  [() => props.locked, () => props.narrow, () => props.conversationId],
  ([locked, narrow, id], [, , previousId]) => {
    if (locked || !narrow || id !== previousId) {
      drawer.value?.close()
      drawerOpen.value = false
    }
  }
)
watch(
  () => [
    props.pendingQuestion?.id ?? props.selectedId,
    path.value
      .at(-1)
      ?.steps.map((step) => step.state)
      .join(',')
  ],
  async (value, old) => {
    if (value[0] !== old[0] && !locateIntent) nearBottom.value = true
    const intent = locateIntent
    await nextTick()
    if (intent === locateIntent && !intent && nearBottom.value) bottom()
  }
)
watch(
  () => [props.turns[0]?.id, props.locked],
  ([firstId, locked], [previousId]) => {
    if (firstId !== previousId || locked) {
      locateIntent = undefined
      if (firstId !== previousId) nearBottom.value = true
    }
  }
)
</script>

<template>
  <div class="chat-transcript">
    <div
      class="transcript-grid"
      :class="{ 'show-paths': turns.length && !narrow }"
      :style="{ '--branch-width': `${branchWidth}%` }"
    >
      <section ref="reading" class="chat-path" aria-label="当前对话" @scroll.passive="trackScroll">
        <div
          v-if="loadError"
          class="transcript-status"
          :class="{ 'transcript-status-filled': path.length || pendingQuestion }"
        >
          <p role="status">{{ loadError }}</p>
          <button type="button" :disabled="retryDisabled || locked" @click="emit('reload')">重试</button>
        </div>
        <ChatLoading v-else-if="loadingLabel && !pendingQuestion" :class="{ 'transcript-loading': !path.length }" :label="loadingLabel" />
        <ChatEmptyState
          v-else-if="cleared"
          :icon="Document"
          title="这段聊天记录已清空"
          description="点「新建会话」，就可以继续聊。"
        />
        <div v-else-if="notice && !path.length && !pendingQuestion" class="transcript-status">
          <p role="status">{{ notice }}</p>
        </div>
        <ChatEmptyState
          v-else-if="!turns.length && !pendingQuestion"
          :icon="ChatDotRound"
          title="今天想聊点什么？"
        />
        <ChatEmptyState
          v-else-if="!path.length && !pendingQuestion"
          :icon="Connection"
          title="换个方向聊"
          description="原对话会保留。"
        />
        <article v-for="turn in path" :key="turn.id" class="chat-turn" :data-turn-id="turn.id">
          <section class="chat-question chat-message" aria-label="用户消息">
            <div v-if="turn.sentAt != null || !locked" class="question-toolbar">
              <time v-if="turn.sentAt != null" :datetime="new Date(turn.sentAt).toISOString()">
                {{ sentTimeFormat.format(turn.sentAt) }}
              </time>
              <ChatMessageCopy
                v-if="!locked"
                :source="turn.question"
                editable
                @edit="emit('edit', turn.id)"
              />
            </div>
            <p v-if="turn.question" class="message-text">{{ turn.question }}</p>
            <ul v-if="conversationId && turn.images?.length" class="message-images" aria-label="消息图片">
              <li v-for="(image, index) in turn.images" :key="image.id">
                <ChatPrivateImage :conversation-id="conversationId" :image="image" interactive :disabled="locked"
                  @open="openImages(turn, index, $event)" />
              </li>
            </ul>
          </section>
          <ChatSteps
            :key="turn.attemptId ?? turn.id"
            :steps="turn.steps"
            :locked="locked"
            :thinking="turn.thinking"
            :streaming="turn.state === 'running'"
            @rendered="followAnswer(turn.id)"
            :live-step-id="
              turn.state === 'running'
                ? (liveStepId ??
                  turn.steps.find((step) => step.live && step.state === 'running')?.id)
                : undefined
            "
          />
          <section
            v-if="turn.answer || turn.omittedTurns || turn.state !== 'running'"
            class="chat-answer chat-message"
            aria-label="助手消息"
          >
            <p v-if="turn.omittedTurns" class="transcript-note">
              本轮未发送最早 {{ turn.omittedTurns }} 轮上下文，原历史仍可查看。
            </p>
            <ChatAnswer
              v-if="turn.answer"
              :answer="turn.answer"
              :locked="locked"
              :streaming="turn.state === 'running'"
              @rendered="followAnswer(turn.id)"
            />
            <p
              v-if="turn.state !== 'completed' && turn.state !== 'running'"
              class="transcript-note"
              role="status"
            >
              {{ stateLabels[turn.state] }}
              {{
                turn.errorCode && errorDetails[turn.errorCode]
                  ? ` · ${errorDetails[turn.errorCode]}`
                  : ''
              }}
            </p>
            <div v-if="turn.id === selectedId && $slots['retry-answer']" class="answer-retry">
              <slot name="retry-answer" />
            </div>
          </section>
          <ChatLoading
            v-else-if="!turn.thinking && !turn.steps.length && !pendingQuestion"
            label="等待模型回复"
          />
        </article>
        <article v-if="pendingQuestion" class="chat-turn">
          <section v-if="pendingQuestion.text" class="chat-question chat-message" aria-label="用户消息">
            <p class="message-text">{{ pendingQuestion.text }}</p>
          </section>
          <ChatLoading :label="pendingQuestion.accepted ? '等待模型回复' : '正在发送消息'" />
        </article>
        <p v-if="notice && (path.length || pendingQuestion)" class="transcript-notice" role="status">{{ notice }}</p>
      </section>
      <ChatImageViewer ref="viewer" :disabled="locked" />
      <ChatColumnResize
        v-if="turns.length && !narrow"
        v-model="branchWidth"
        class="branch-resize"
        side="right"
        label="调整分支树宽度"
        :controls="desktopBranchesId"
        :min="14"
        :max="49"
      />
      <ChatBranchTree
        v-if="turns.length && !narrow"
        :id="desktopBranchesId"
        class="chat-branches"
        :turns="turns"
        :path="path"
        :locked="locked"
        @select="selectPath"
      />
      <div v-if="$slots.composer" class="chat-input-area">
        <div v-if="!locked && ((turns.length && narrow) || !nearBottom)" class="transcript-actions">
          <button
            v-if="turns.length && narrow"
            ref="trigger"
            type="button"
            :aria-expanded="drawerOpen"
            :aria-controls="branchesId"
            @click="togglePaths"
          >
            对话路径
          </button>
          <button v-if="!nearBottom" type="button" @click="bottom">回到底部</button>
        </div>
        <slot name="composer" />
      </div>
      <dialog
        v-if="turns.length && narrow"
        :id="branchesId"
        ref="drawer"
        class="branch-drawer"
        aria-label="对话路径"
        @close="closePaths"
      >
        <header>
          <strong>对话路径</strong
          ><button type="button" autofocus @click="drawer?.close()">关闭</button>
        </header>
        <ChatBranchTree v-if="drawerOpen" in-drawer :turns="turns" :path="path" :locked="locked" @select="selectPath" />
      </dialog>
    </div>
  </div>
</template>

<style scoped>
.chat-transcript {
  container: transcript / size;
  min-width: 0;
  min-height: 0;
  height: 100%;
}
.transcript-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr) auto;
  min-width: 0;
  height: 100%;
}
button {
  min-height: 32px;
  padding: 4px 8px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
}
button:enabled {
  cursor: pointer;
}
button:focus-visible {
  outline: 2px solid var(--color-accent);
}
.chat-path {
  position: relative;
  container-type: inline-size;
  grid-column: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  padding: 16px 14px 8px;
}
.transcript-loading {
  justify-content: center;
  min-block-size: 100%;
}
.transcript-status {
  display: grid;
  place-content: center;
  justify-items: center;
  gap: 8px;
  min-block-size: 100%;
  padding: 12px 6px;
  text-align: center;
}
.transcript-status-filled {
  position: sticky;
  inset-block-start: 0;
  z-index: 1;
  min-block-size: 0;
  margin-block-end: 12px;
  background: var(--color-surface);
}
.transcript-status p {
  margin: 0;
}
.transcript-notice,
.answer-retry,
.chat-answer .transcript-note[role='status'] {
  text-align: center;
}
.chat-input-area {
  grid-column: 1;
  padding: 0 14px 12px;
  min-width: 0;
  max-height: max(56px, 75cqh);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.transcript-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
  margin-bottom: 4px;
}
.show-paths {
  grid-template-columns: minmax(0, 1fr) 10px var(--branch-width);
}
.branch-resize {
  grid-column: 2;
  grid-row: 1 / -1;
}
.chat-branches {
  grid-column: 3;
  grid-row: 1 / -1;
  min-width: 0;
  padding: 12px 8px;
}
.branch-drawer {
  margin: 0 0 0 auto;
  width: min(90vw, 24rem);
  max-height: 100dvh;
  height: 100dvh;
  padding: 12px;
  padding-block: max(12px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-bottom));
  color: var(--color-text);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
}
.branch-drawer header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}
.branch-drawer[open] {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
}
.branch-drawer::backdrop {
  background: rgb(0 0 0 / 45%);
}
.chat-turn {
  display: grid;
  gap: 10px;
  margin-block-end: 24px;
}
.chat-message {
  position: relative;
  justify-self: start;
  min-width: 0;
  max-inline-size: 92%;
  padding: 8px 12px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-item-surface);
}
.chat-answer:has(.message-copy) {
  min-inline-size: 4.25rem;
  padding-block-start: 30px;
}
.chat-question {
  justify-self: end;
  background: var(--color-accent-soft);
}
.message-images {
  display: grid;
  gap: 8px;
  margin: 8px 0 0;
  padding: 0;
  list-style: none;
}
.chat-answer {
  max-inline-size: min(92%, 76ch);
  background: var(--color-surface);
}
@container (inline-size >= 48rem) {
  .chat-question {
    max-inline-size: 96%;
  }
  .chat-answer {
    max-inline-size: min(96%, clamp(54rem, 84%, 72rem));
  }
}
.question-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  margin-block: -5px 2px;
  color: var(--color-text-secondary);
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
}
.question-toolbar .message-copy {
  position: static;
  margin-inline-start: auto;
}
.transcript-note {
  margin: 0;
  color: var(--color-text-secondary);
  font-size: 0.875rem;
}
.message-text {
  margin: 0;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
@container transcript (max-width: 700px) {
  .chat-path { padding: 8px 6px; }
  .chat-input-area { padding: 0 6px 4px; }
  .chat-message { max-inline-size: 100%; padding-inline: 8px; }
  .chat-turn { grid-template-columns: minmax(0, 1fr); }
}
@container transcript (max-height: 420px) {
  .chat-input-area {
    display: flex;
    flex-direction: column;
    max-height: max(56px, 65cqh);
  }
  .chat-input-area > :deep(.composer) { flex: none; }
  .transcript-actions { order: 1; margin-block: 4px 0; }
}
@media (pointer: coarse), (max-width: 1024px) {
  .question-toolbar, .chat-turn :deep(.message-copy) { font-size: 14px; }
  button, .chat-turn :deep(button) { min-height: var(--touch-target); }
  .chat-turn :deep(.message-copy button) { width: var(--touch-target); }
  .chat-answer:has(.message-copy) {
    min-inline-size: calc(2 * var(--touch-target) + 16px);
    padding-block-start: calc(var(--touch-target) + 6px);
  }
}
</style>
