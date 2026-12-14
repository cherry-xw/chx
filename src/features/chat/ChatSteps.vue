<script setup lang="ts">
import { computed, reactive, ref, useId, watch } from 'vue'
import {
  ArrowDown,
  ArrowRight,
  Check,
  Close,
  Loading,
  Minus,
  Search,
  VideoPause,
  Warning
} from '@element-plus/icons-vue'
import { publicSourceHref, stateLabels, type ChatStep, type ChatStepState } from './conversation'
import ChatStepText from './ChatStepText.vue'

const props = defineProps<{
  steps: readonly ChatStep[]
  locked: boolean
  thinking?: string
  streaming?: boolean
  liveStepId?: string
}>()
const emit = defineEmits<{ rendered: [] }>()
const stateIcons: Record<ChatStepState, typeof Check> = {
  running: Loading,
  completed: Check,
  empty: Minus,
  failed: Close,
  stopped: VideoPause,
  interrupted: Warning
}

const regionId = useId()
const expanded = ref(false)
const openSteps = reactive(new Set<string>())
const viewedSteps = new Set<string>()
const animatedStep = ref<string>()
const summaryLabel = computed(() =>
  ['过程', ...(props.thinking ? ['思考过程'] : []), ...props.steps.map(stepLabel)].join(' · ')
)

function stepLabel(step: ChatStep) {
  return `${step.title} · ${stateLabels[step.state]}`
}

function collapse() {
  expanded.value = false
  openSteps.clear()
  animatedStep.value = undefined
}

function toggleStep(id: string, event: MouseEvent) {
  if (props.locked) return
  if (openSteps.delete(id)) return
  animatedStep.value = event.detail > 0 && !viewedSteps.has(id) ? id : undefined
  viewedSteps.add(id)
  openSteps.add(id)
}

watch(
  () => props.locked,
  (locked) => {
    if (locked) {
      openSteps.clear()
      animatedStep.value = undefined
    }
  }
)
watch([expanded, () => props.steps.length, () => Boolean(props.thinking)], () => emit('rendered'), {
  flush: 'post'
})
</script>

<template>
  <section v-if="steps.length || thinking" class="steps" aria-label="本轮活动">
    <button
      type="button"
      class="steps-summary"
      :aria-label="summaryLabel"
      :title="summaryLabel"
      :aria-expanded="expanded"
      :aria-controls="regionId"
      @click="expanded ? collapse() : (expanded = true)"
    >
      <component :is="expanded ? ArrowDown : ArrowRight" class="step-icon" aria-hidden="true" />
      <span>过程</span>
      <span v-for="step in steps.slice(0, 3)" :key="step.id" class="step-chip" aria-hidden="true">
        <Search class="step-icon" />
        <component :is="stateIcons[step.state]" class="step-icon" />
      </span>
      <span v-if="steps.length > 3" aria-hidden="true">+{{ steps.length - 3 }}</span>
    </button>

    <div :id="regionId" class="steps-content" :hidden="!expanded">
      <template v-if="expanded">
        <section v-show="thinking" class="thinking" aria-label="思考过程">
          <ChatStepText
            :text="thinking ?? ''"
            :streaming="streaming"
            :animate="Boolean(streaming)"
            @rendered="emit('rendered')"
          />
        </section>
        <ol v-if="steps.length" class="step-list">
          <li v-for="(step, index) in steps" :key="step.id" class="step">
            <button
              v-if="step.detail || step.sources?.length"
              type="button"
              class="step-line"
              :aria-expanded="openSteps.has(step.id)"
              :aria-controls="`${regionId}-${index}`"
              :disabled="locked"
              @click="toggleStep(step.id, $event)"
            >
              <span class="step-status" :title="stepLabel(step)">
                <component
                  :is="stateIcons[step.state]"
                  class="step-icon"
                  role="img"
                  :aria-label="stepLabel(step)"
                />
              </span>
              <span class="step-first-line">{{
                (step.summary || step.title).split('\n', 1)[0]
              }}</span>
              <component
                :is="openSteps.has(step.id) ? ArrowDown : ArrowRight"
                class="step-icon"
                aria-hidden="true"
              />
            </button>
            <p v-else class="step-line">
              <span class="step-status" :title="stepLabel(step)">
                <component
                  :is="stateIcons[step.state]"
                  class="step-icon"
                  role="img"
                  :aria-label="stepLabel(step)"
                />
              </span>
              <ChatStepText
                v-if="step.state === 'running'"
                class="step-first-line"
                :text="(step.summary || step.title).split('\n', 1)[0]"
                :animate="step.id === liveStepId"
              />
              <span v-else class="step-first-line">{{
                (step.summary || step.title).split('\n', 1)[0]
              }}</span>
            </p>
            <div
              v-if="step.detail || step.sources?.length"
              :id="`${regionId}-${index}`"
              :hidden="!openSteps.has(step.id)"
              class="step-detail"
            >
              <template v-if="openSteps.has(step.id) && !locked">
                <ChatStepText
                  v-if="step.detail"
                  :text="step.detail"
                  :animate="animatedStep === step.id"
                />
                <ul v-if="step.sources?.length" class="sources">
                  <li v-for="(source, sourceIndex) in step.sources" :key="sourceIndex">
                    <a
                      v-if="publicSourceHref(source.url)"
                      :href="publicSourceHref(source.url)"
                      target="_blank"
                      rel="noopener noreferrer"
                      >{{ source.title }}</a
                    >
                    <span v-else>{{ source.title }}</span>
                  </li>
                </ul>
              </template>
            </div>
          </li>
        </ol>
      </template>
    </div>
  </section>
</template>

<style scoped>
.steps {
  min-width: 0;
  color: var(--color-text-secondary);
  font-size: 0.875rem;
}
.steps-summary,
.step-line {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
  text-align: start;
}
.steps-summary {
  min-height: 34px;
  overflow: hidden;
  padding: 4px 8px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-panel-header);
}
.steps-summary[aria-expanded='true'] {
  color: var(--color-accent);
  background: var(--color-accent-soft);
  font-weight: 600;
}
.steps-content {
  margin-block-start: 4px;
}
.step-status,
.step-icon {
  flex: none;
}
.step-icon {
  width: 1em;
  height: 1em;
}
.step-first-line {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.step-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding-inline-start: 6px;
  border-inline-start: 1px solid var(--color-border);
}
.step-first-line {
  flex: 1;
}
.step-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.step {
  border-bottom: 1px solid var(--color-border);
}
.step-line {
  margin: 0;
  min-height: 36px;
  padding: 6px 8px;
}
.step-detail,
.thinking {
  padding: 6px 8px;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.thinking {
  border-inline-start: 1px solid var(--color-border);
  line-height: 1.55;
}
.sources {
  margin-block: 4px 0;
  padding-inline-start: 20px;
}
.sources a {
  color: var(--color-accent);
  text-decoration: underline;
}
button:enabled {
  cursor: pointer;
}
button:enabled:hover {
  background: var(--color-accent-soft);
}
button:focus-visible,
a:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: -2px;
}
</style>
