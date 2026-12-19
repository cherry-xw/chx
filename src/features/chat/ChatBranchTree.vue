<script setup lang="ts">
import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { ElPopover } from 'element-plus'
import 'element-plus/es/components/popover/style/css'
import { sentTimeFormat, type ChatTurn } from './conversation'

const props = defineProps<{
  turns: readonly ChatTurn[]
  path: readonly ChatTurn[]
  locked: boolean
  inDrawer?: boolean
}>()
const emit = defineEmits<{ select: [leafId: string, anchorId: string] }>()
const selected = computed(() => props.path.at(-1)?.id)
const pathIds = computed(() => new Set(props.path.map((turn) => turn.id)))
const preview = shallowRef<{ id: string; anchor: HTMLElement }>()
let closeTimer: ReturnType<typeof setTimeout> | undefined

interface BranchNode {
  turn: ChatTurn
  x: number
  y: number
  junction: boolean
  leftmostLeafId: string
}

const graph = computed(() => {
  const columnWidth = props.inDrawer ? 48 : 34
  const rowHeight = props.inDrawer ? 48 : 38
  const children = new Map<string | null, ChatTurn[]>()
  for (const turn of props.turns) {
    const siblings = children.get(turn.parentId) ?? []
    siblings.push(turn)
    children.set(turn.parentId, siblings)
  }

  const pending = [...(children.get(null) ?? [])]
    .reverse()
    .map((turn) => ({ turn, depth: 0, afterChildren: false }))
  const nodes = new Map<string, BranchNode>()
  let leaves = 0
  let levels = 0

  while (pending.length) {
    const item = pending.pop()!
    const descendants = children.get(item.turn.id) ?? []
    const existing = nodes.get(item.turn.id)
    if (item.afterChildren && existing) {
      const first = nodes.get(descendants[0]?.id ?? '')
      const last = nodes.get(descendants.at(-1)?.id ?? '')
      existing.x = first && last ? (first.x + last.x) / 2 : (leaves++ + 0.5) * columnWidth
      existing.leftmostLeafId = first?.leftmostLeafId ?? item.turn.id
    } else if (!existing) {
      nodes.set(item.turn.id, {
        turn: item.turn,
        x: 0,
        y: (item.depth + 0.5) * rowHeight,
        junction: descendants.length > 1,
        leftmostLeafId: item.turn.id
      })
      levels = Math.max(levels, item.depth + 1)
      pending.push({ ...item, afterChildren: true })
      for (const turn of [...descendants].reverse())
        pending.push({ turn, depth: item.depth + 1, afterChildren: false })
    }
  }

  const edges = [...nodes.values()].flatMap((node) => {
    const parent = nodes.get(node.turn.parentId ?? '')
    if (!parent) return []
    const middle = (parent.y + node.y) / 2
    return [{ id: node.turn.id, line: `M${parent.x},${parent.y} V${middle} H${node.x} V${node.y}` }]
  })
  return {
    nodes,
    edges,
    width: leaves * columnWidth,
    height: levels * rowHeight
  }
})
const previewNode = computed(() => graph.value.nodes.get(preview.value?.id ?? ''))
const previewTurn = computed(() => previewNode.value?.turn)
const tokenFormat = new Intl.NumberFormat('zh-CN')
const percentFormat = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2 })
const previewEstimate = computed(() => {
  const turn = previewTurn.value
  const estimate = turn?.contextEstimate
  if (!estimate) return turn?.state === 'running' ? '待完成' : '未记录'
  const { tokens, limit } = estimate
  return `${tokenFormat.format(tokens)} / ${tokenFormat.format(limit)} tokens（${percentFormat.format(tokens / limit)}）`
})
const edges = computed(() => {
  const inactive = graph.value.edges.filter((edge) => !pathIds.value.has(edge.id))
  return inactive.concat(graph.value.edges.filter((edge) => pathIds.value.has(edge.id)))
})

function keepPreview() {
  clearTimeout(closeTimer)
}

function closePreview() {
  keepPreview()
  preview.value = undefined
}

function showPreview(event: PointerEvent | FocusEvent, id: string) {
  if (props.inDrawer || props.locked || ('pointerType' in event && event.pointerType === 'touch')) return
  keepPreview()
  preview.value = { id, anchor: event.currentTarget as HTMLElement }
}

function dismissPreview(event?: PointerEvent) {
  if (props.inDrawer) return
  if (event && (event.currentTarget as HTMLElement).matches(':focus-visible')) return
  keepPreview()
  closeTimer = setTimeout(closePreview, 200)
}

function dismissOnEscape(event: KeyboardEvent) {
  if (props.inDrawer || !preview.value) return
  event.preventDefault()
  event.stopPropagation()
  closePreview()
}

watch([() => props.turns[0]?.id, () => props.locked], closePreview)
onScopeDispose(keepPreview)

function activate(node: BranchNode, event: MouseEvent) {
  if (props.locked) return
  if (!props.inDrawer) return select(node)
  preview.value = { id: node.turn.id, anchor: event.currentTarget as HTMLElement }
}

function select(node: BranchNode) {
  closePreview()
  if (props.locked) return
  const current = graph.value.nodes.get(selected.value ?? '')
  const leafId =
    pathIds.value.has(node.turn.id) && current ? current.leftmostLeafId : node.leftmostLeafId
  emit('select', leafId, node.turn.id)
}
</script>

<template>
  <nav class="branch-panel" :class="{ 'drawer-tree': inDrawer }" aria-label="对话分支" @keydown.esc="dismissOnEscape">
    <div class="branch-scroll">
      <div
        class="branch-diagram"
        :style="{ width: `${graph.width}px`, height: `${graph.height}px` }"
      >
        <svg :width="graph.width" :height="graph.height" aria-hidden="true">
          <path
            v-for="edge in edges"
            :key="edge.id"
            :d="edge.line"
            :class="{ 'on-path': pathIds.has(edge.id) }"
          />
        </svg>
        <ol>
          <li
            v-for="node in graph.nodes.values()"
            :key="node.turn.id"
            :style="{ left: `${node.x}px`, top: `${node.y}px` }"
          >
            <button
              class="branch-node"
              type="button"
              :class="{ 'on-path': pathIds.has(node.turn.id), junction: node.junction }"
              :aria-label="node.turn.question || '图片消息'"
              :aria-current="selected === node.turn.id ? 'true' : undefined"
              :aria-disabled="locked ? 'true' : undefined"
              :aria-pressed="inDrawer ? previewTurn?.id === node.turn.id : undefined"
              @click="activate(node, $event)"
              @pointerenter="showPreview($event, node.turn.id)"
              @pointerleave="dismissPreview($event)"
              @focus="showPreview($event, node.turn.id)"
              @blur="dismissPreview()"
            >
              <span aria-hidden="true" />
            </button>
          </li>
        </ol>
      </div>
    </div>
    <component
      :is="inDrawer ? 'section' : ElPopover"
      v-bind="inDrawer ? { 'aria-live': 'polite' } : {
        virtualTriggering: true, virtualRef: preview?.anchor, visible: Boolean(previewTurn),
        placement: 'left', width: 'min(24rem, calc(100vw - 24px))', popperClass: 'chat-branch-popover'
      }"
    >
      <div
        v-if="previewTurn"
        :key="previewTurn.id"
        class="branch-preview"
        @pointerenter="keepPreview"
        @pointerleave="dismissPreview()"
      >
        <p class="branch-question">{{ previewTurn.question || '图片消息' }}</p>
        <div class="branch-metadata">
          <div>
            发送时间：<time v-if="previewTurn.sentAt != null" :datetime="new Date(previewTurn.sentAt).toISOString()">{{ sentTimeFormat.format(previewTurn.sentAt) }}</time><span v-else>未记录</span>
          </div>
          <div>上下文估算：{{ previewEstimate }}</div>
        </div>
      </div>
      <p v-else-if="inDrawer">点选节点预览消息</p>
      <button v-if="inDrawer && previewNode" class="locate" type="button" :disabled="locked" @click="select(previewNode)">
        定位消息
      </button>
    </component>
  </nav>
</template>

<style scoped>
.branch-panel {
  display: grid;
  grid-template-rows: minmax(0, 1fr);
  min-height: 0;
}
.branch-scroll {
  overflow: auto;
  overscroll-behavior: contain;
}
.drawer-tree {
  grid-template-rows: minmax(0, 1fr) auto;
  min-width: 0;
}
.drawer-tree .branch-node {
  width: var(--touch-target);
  height: var(--touch-target);
}
.drawer-tree .branch-node[aria-pressed='true'] {
  background: var(--color-accent-soft);
  outline: 2px solid var(--color-accent);
}
.drawer-tree section {
  border-top: 1px solid var(--color-border);
  padding-top: 8px;
  font-size: 14px;
}
.drawer-tree .branch-preview { max-height: min(14rem, 30dvh); }
.locate {
  margin-top: 8px;
  width: 100%;
  min-height: var(--touch-target);
  border-radius: 4px;
  background: var(--color-highlight);
  color: var(--color-on-highlight);
}
.branch-preview {
  max-height: min(16rem, 50dvh);
  overflow: auto;
  overscroll-behavior: contain;
  color: var(--color-text);
  font-size: 0.8125rem;
  overflow-wrap: anywhere;
}
.branch-question {
  margin: 0;
  white-space: pre-wrap;
}
.branch-metadata {
  margin-block-start: 8px;
  padding-block-start: 6px;
  border-block-start: 1px solid var(--color-border);
  color: var(--color-text-secondary);
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
}
@media (pointer: coarse), (max-width: 1024px) {
  .drawer-tree section, .branch-preview { font-size: 16px; }
  .branch-metadata { font-size: 14px; }
}
:global(.chat-branch-popover[data-popper-reference-hidden='true']) {
  visibility: hidden;
  pointer-events: none;
}
.branch-diagram {
  position: relative;
  margin-inline: auto;
}
svg,
ol {
  position: absolute;
  inset: 0;
}
svg {
  pointer-events: none;
}
path {
  fill: none;
  stroke: var(--color-text-muted);
  stroke-width: 1;
}
path.on-path {
  stroke: var(--color-accent);
  stroke-width: 2;
}
ol {
  margin: 0;
  padding: 0;
  list-style: none;
}
li {
  position: absolute;
  transform: translate(-50%, -50%);
}
.branch-node {
  display: grid;
  width: 30px;
  height: 30px;
  place-items: center;
  border-radius: 50%;
}
.branch-node:not([aria-disabled]) {
  cursor: pointer;
}
.branch-node span {
  width: 13px;
  height: 13px;
  border: 1px solid var(--color-text-muted);
  border-radius: 50%;
  background: var(--color-surface);
}
.branch-node.on-path span {
  border-color: var(--color-accent);
  background: var(--color-accent);
}
.branch-node.junction span {
  border-width: 2px;
}
.branch-node[aria-current] span {
  outline: 1px solid var(--color-accent);
  outline-offset: 2px;
}
@media (hover: hover) {
  .branch-node:hover span {
    outline: 1px solid var(--color-accent);
    outline-offset: 3px;
  }
}
.branch-node:focus-visible {
  outline: 2px solid var(--color-accent);
}
</style>
