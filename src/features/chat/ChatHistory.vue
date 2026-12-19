<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import { Clock, Delete, EditPen } from '@element-plus/icons-vue'
import type { ChatConversationSummary } from '@/api/chat'
import ChatEmptyState from './ChatEmptyState.vue'
import ChatLoading from './ChatLoading.vue'

const props = defineProps<{
  history: readonly ChatConversationSummary[]
  selected: string | null
  locked: boolean
  loading: boolean
  error: string
  more: boolean
  update: (id: string, title: string | null) => Promise<boolean>
}>()
const emit = defineEmits<{ select: [id: string]; load: [more: boolean] }>()
const dialog = ref<HTMLDialogElement>()
const nameInput = ref<HTMLInputElement>()
const titleId = useId()
const descriptionId = useId()
const target = ref<ChatConversationSummary>()
const mode = ref<'rename' | 'remove'>('rename')
const name = ref('')
const waiting = ref(false)
const dialogError = ref('')
let trigger: HTMLButtonElement | undefined

const dayFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: 'long',
  day: 'numeric'
})
const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23'
})
const groups = computed(() => {
  const byDay = new Map<string, ChatConversationSummary[]>()
  for (const item of props.history) {
    const day = item.cleared ? '已清除' : dayFormat.format(item.updatedAt)
    const group = byDay.get(day) ?? []
    group.push(item)
    byDay.set(day, group)
  }
  return byDay
})

async function ask(event: MouseEvent, item: ChatConversationSummary, action: 'rename' | 'remove') {
  if (props.locked || item.active) return
  target.value = item
  mode.value = action
  name.value = action === 'rename' ? item.title : ''
  dialogError.value = ''
  trigger = event.currentTarget as HTMLButtonElement
  await nextTick()
  if (props.locked) return
  dialog.value?.showModal()
  if (action === 'rename') nameInput.value?.select()
}

async function submit() {
  if (
    waiting.value ||
    props.locked ||
    !target.value ||
    (mode.value === 'rename' && !name.value.trim())
  )
    return
  waiting.value = true
  dialogError.value = ''
  try {
    if (await props.update(target.value.id, mode.value === 'rename' ? name.value.trim() : null))
      dialog.value?.close()
    else
      dialogError.value =
        mode.value === 'rename' ? '名称未能保存，请重试。' : '会话未能移除，请重试。'
  } finally {
    waiting.value = false
  }
}

watch(
  () => props.locked,
  (locked) => {
    if (locked) dialog.value?.close()
  }
)
</script>

<template>
  <section class="history-panel" aria-label="聊天历史" :aria-busy="loading && history.length > 0">
    <div
      v-if="error"
      class="history-error"
      :class="{ 'history-loading': !history.length }"
      role="status"
    >
      {{ error }}
    </div>
    <template v-if="!history.length && !error">
      <ChatLoading v-if="loading" class="history-loading" label="正在加载聊天记录" />
      <ChatEmptyState v-else :icon="Clock" title="还没有聊天记录" />
    </template>
    <div v-for="[day, items] in groups" :key="day" class="history-group">
      <h2>{{ day }}</h2>
      <ul>
        <li v-for="item in items" :key="item.id">
          <button
            type="button"
            class="history-item"
            :disabled="locked"
            :aria-current="selected === item.id ? 'true' : undefined"
            @click="emit('select', item.id)"
          >
            <span :title="item.title">{{ item.title }}</span>
            <time v-if="!item.cleared" :datetime="new Date(item.updatedAt).toISOString()">{{
              timeFormat.format(item.updatedAt)
            }}</time>
          </button>
          <div class="history-actions">
            <button
              type="button"
              :disabled="locked || Boolean(item.active) || item.cleared"
              :aria-label="`重命名：${item.title}`"
              title="重命名"
              @click="ask($event, item, 'rename')"
            >
              <EditPen aria-hidden="true" />
            </button>
            <button
              type="button"
              :disabled="locked || Boolean(item.active)"
              :aria-label="`删除：${item.title}`"
              title="删除"
              class="danger"
              @click="ask($event, item, 'remove')"
            >
              <Delete aria-hidden="true" />
            </button>
          </div>
        </li>
      </ul>
    </div>
    <button
      v-if="more && !error"
      type="button"
      :disabled="locked || loading"
      @click="emit('load', true)"
    >
      加载更多历史
    </button>
    <dialog
      ref="dialog"
      class="history-dialog"
      :aria-labelledby="titleId"
      :aria-describedby="mode === 'remove' ? descriptionId : undefined"
      @close="trigger?.focus()"
      @cancel="waiting && $event.preventDefault()"
    >
      <form :aria-busy="waiting" @submit.prevent="submit">
        <header class="dialog-header">
          <span class="dialog-icon" :class="{ danger: mode === 'remove' }" aria-hidden="true">
            <EditPen v-if="mode === 'rename'" />
            <Delete v-else />
          </span>
          <h2 :id="titleId">{{ mode === 'rename' ? '重命名会话' : '删除会话' }}</h2>
        </header>
        <div class="dialog-body">
          <label v-if="mode === 'rename'">
            会话名称
            <input
              ref="nameInput"
              v-model="name"
              maxlength="100"
              required
              autofocus
              :readonly="waiting"
            />
          </label>
          <template v-else>
            <p :id="descriptionId">会话将从本站聊天历史中移除，工作台记录会保留。</p>
            <p class="dialog-target">{{ target?.title }}</p>
          </template>
          <p v-if="dialogError" class="dialog-error danger" role="alert">{{ dialogError }}</p>
        </div>
        <div class="dialog-actions">
          <button
            type="button"
            :disabled="waiting"
            :autofocus="mode === 'remove'"
            @click="dialog?.close()"
          >
            取消
          </button>
          <button
            type="submit"
            class="dialog-primary"
            :class="{ danger: mode === 'remove' }"
            :disabled="waiting || locked || (mode === 'rename' && !name.trim())"
          >
            {{
              mode === 'rename'
                ? waiting
                  ? '保存中…'
                  : '保存名称'
                : waiting
                  ? '删除中…'
                  : '确认删除'
            }}
          </button>
        </div>
      </form>
    </dialog>
  </section>
</template>

<style scoped>
.history-loading {
  justify-content: center;
  min-block-size: 100%;
}
.history-error {
  display: grid;
  align-content: center;
  text-align: center;
  color: var(--color-text-secondary);
}
ul {
  list-style: none;
  padding: 0;
  margin: 0 0 8px;
  display: grid;
  gap: 6px;
}
li {
  position: relative;
  min-width: 0;
}
button {
  padding: 4px 6px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  transition:
    color 150ms ease,
    background-color 150ms ease,
    border-color 150ms ease,
    opacity 150ms ease;
}
button:enabled {
  cursor: pointer;
}
.history-item {
  display: grid;
  align-content: start;
  gap: 4px;
  min-width: 0;
  width: 100%;
  min-block-size: calc(1.25rem + var(--history-action-size) + 0.875rem);
  padding: 6px 8px;
  text-align: start;
}
.history-item span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: 1.25rem;
}
.history-item time {
  color: var(--color-text-secondary);
  font-size: 0.75rem;
}
.history-group h2 {
  margin: 12px 0 6px;
  font-size: 0.75rem;
  color: var(--color-text-secondary);
}
.history-actions {
  position: absolute;
  inset-inline-end: 4px;
  inset-block-end: 4px;
  display: flex;
  gap: 2px;
}
.history-panel {
  --history-action-size: var(--touch-target);
  container-type: inline-size;
}
.history-actions button {
  display: grid;
  place-items: center;
  inline-size: var(--history-action-size);
  block-size: var(--history-action-size);
  padding: 0;
  border-color: transparent;
  color: var(--color-text-secondary);
}
.history-actions svg,
.dialog-icon svg {
  width: 1rem;
  height: 1rem;
}
.history-panel button:disabled {
  opacity: 0.5;
}
@media (hover: hover) and (pointer: fine) {
  .history-panel {
    --history-action-size: 1.75rem;
  }
  .history-actions {
    transition: opacity 150ms ease;
  }
  li:not(:hover):not(:has(:focus-visible)) .history-actions {
    opacity: 0;
    pointer-events: none;
  }
  li:has(:focus-visible) .history-actions {
    transition: none;
  }
  @container (width < 7rem) {
    .history-item time {
      transition: opacity 150ms ease;
    }
    li:hover time,
    li:has(:focus-visible) time {
      opacity: 0;
    }
  }
  .history-actions button:enabled:hover,
  .dialog-actions button:not(.dialog-primary):enabled:hover {
    background: var(--color-accent-soft);
    border-color: var(--color-border-hover);
    color: var(--color-accent);
  }
  .history-actions .danger:enabled:hover,
  .dialog-actions .dialog-primary.danger:enabled:hover {
    color: var(--color-state-danger-fg);
    background: var(--color-state-danger-bg);
    border-color: var(--color-state-danger-fg);
  }
  .dialog-actions .dialog-primary:not(.danger):enabled:hover {
    background: color-mix(in srgb, var(--color-highlight) 88%, var(--color-surface));
  }
  .dialog-actions .dialog-primary.danger:enabled:hover {
    background: color-mix(in srgb, var(--color-state-danger-bg) 92%, var(--color-state-danger-fg));
  }
}
.history-panel button:focus-visible,
.history-dialog input:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: -2px;
}
.history-item[aria-current] {
  border-color: var(--color-accent);
  background: var(--color-accent-soft);
}
.history-dialog {
  margin: auto;
  padding: 0;
  inline-size: min(26rem, calc(100% - 2rem));
  max-block-size: calc(100dvh - 2rem);
  overflow: auto;
  overscroll-behavior: contain;
  color: var(--color-text);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: 12px;
  box-shadow: var(--color-card-shadow);
  opacity: 0;
  transition:
    opacity 200ms var(--ease-out),
    display 200ms allow-discrete,
    overlay 200ms allow-discrete;
}
.history-dialog[open] {
  opacity: 1;
}
.history-dialog::backdrop {
  background: rgb(0 0 0 / 45%);
  opacity: 0;
  transition:
    opacity 200ms var(--ease-out),
    display 200ms allow-discrete,
    overlay 200ms allow-discrete;
}
.history-dialog[open]::backdrop {
  opacity: 1;
}
@starting-style {
  .history-dialog[open],
  .history-dialog[open]::backdrop {
    opacity: 0;
  }
}
.dialog-header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 20px 20px 12px;
}
.dialog-icon {
  display: grid;
  place-items: center;
  inline-size: 2rem;
  block-size: 2rem;
  border-radius: 8px;
  color: var(--color-accent);
  background: var(--color-accent-soft);
}
.dialog-header h2 {
  margin: 0;
  font-size: 1.125rem;
  font-weight: 650;
  line-height: 1.4;
  color: var(--color-heading);
}
.dialog-body {
  display: grid;
  gap: 12px;
  padding: 0 20px 20px;
  font-size: 0.875rem;
  line-height: 1.6;
  color: var(--color-text-secondary);
}
.dialog-body p {
  margin: 0;
  overflow-wrap: anywhere;
}
.dialog-body label {
  display: grid;
  gap: 6px;
  color: var(--color-text);
  font-weight: 600;
}
.dialog-body input,
.dialog-target,
.dialog-error {
  min-inline-size: 0;
  padding: 8px 12px;
  border-radius: 6px;
  color: var(--color-text);
  background: var(--color-background-soft);
}
.dialog-body input {
  min-block-size: 2.75rem;
  font-size: 1rem;
  font-weight: 400;
  border: 1px solid var(--color-border);
  transition: border-color 150ms ease;
}
.dialog-body input:focus {
  border-color: var(--color-accent);
}
.dialog-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: end;
  gap: 8px;
  padding: 12px 20px;
  border-block-start: 1px solid var(--color-border);
  background: var(--color-background-soft);
}
.dialog-actions button {
  min-block-size: 2.5rem;
  padding: 6px 14px;
  border-radius: 6px;
  color: var(--color-text);
  background: var(--color-surface);
  font-size: 0.875rem;
  font-weight: 600;
}
.dialog-actions .dialog-primary {
  background: var(--color-highlight);
  color: var(--color-on-highlight);
  border-color: var(--color-accent);
}
.dialog-icon.danger,
.dialog-error.danger,
.dialog-actions .dialog-primary.danger {
  color: var(--color-state-danger-fg);
  background: var(--color-state-danger-bg);
}
.dialog-actions .dialog-primary.danger {
  border-color: var(--color-state-danger-fg);
}
@media (pointer: coarse), (max-width: 1024px) {
  .history-item time, .history-group h2 { font-size: 14px; }
  .dialog-actions button { font-size: 16px; }
  .history-item time { padding-inline-end: calc(2 * var(--history-action-size)); }
  .history-panel button, .dialog-body input { min-block-size: var(--touch-target); }
  .dialog-body input { font-size: 16px; }
}
@media (prefers-reduced-motion: reduce) {
  .history-panel button,
  .history-panel .history-actions,
  .history-item time,
  .history-dialog,
  .history-dialog::backdrop,
  .dialog-body input {
    transition-duration: 0s;
  }
}
</style>
