<script setup lang="ts">
import { ref } from 'vue'
import ChatComposer from './ChatComposer.vue'
import ChatTranscript from './ChatTranscript.vue'
import type { ChatComposerOptions, ChatPendingQuestion, ChatTurn } from './conversation'

defineProps<{
  turns: readonly ChatTurn[]
  selectedId: string | null
  pendingQuestion?: ChatPendingQuestion
  conversationId?: string | null
  liveStepId?: string
  loadingLabel?: string
  loadError?: string
  retryDisabled?: boolean
  notice?: string
  composer: ChatComposerOptions
  cleared?: boolean
  narrow?: boolean
}>()
const draft = defineModel<string>({ required: true })
const emit = defineEmits<{
  select: [turnId: string]
  edit: [turnId: string]
  send: []
  stop: []
  selectModel: [id: string]
  selectThinking: [id: string]
  setSearch: [enabled: boolean]
  reload: []
  addImages: [files: File[]]
  removeImage: [key: string]
  retryImage: [key: string]
}>()
const input = ref<InstanceType<typeof ChatComposer>>()
defineExpose({ focus: () => input.value?.focus() })

function edit(id: string) {
  emit('edit', id)
  input.value?.focus()
}
</script>

<template>
  <ChatTranscript
    :turns="turns"
    :selected-id="selectedId"
    :pending-question="pendingQuestion"
    :conversation-id="conversationId"
    :live-step-id="liveStepId"
    :loading-label="loadingLabel"
    :load-error="loadError"
    :retry-disabled="retryDisabled"
    :notice="notice"
    :cleared="cleared"
    :locked="composer.locked"
    :narrow="narrow"
    @select="emit('select', $event)"
    @edit="edit"
    @reload="emit('reload')"
  >
    <template #retry-answer><slot name="retry-answer" /></template>
    <template #composer>
      <ChatComposer
        v-if="!cleared"
        ref="input"
        v-bind="composer"
        v-model="draft"
        @send="emit('send')"
        @stop="emit('stop')"
        @select-model="emit('selectModel', $event)"
        @select-thinking="emit('selectThinking', $event)"
        @set-search="emit('setSearch', $event)"
        @add-images="emit('addImages', $event)"
        @remove-image="emit('removeImage', $event)"
        @retry-image="emit('retryImage', $event)"
      />
    </template>
  </ChatTranscript>
</template>
