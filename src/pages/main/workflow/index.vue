<script setup lang="ts">
import { computed, onDeactivated, ref, watch } from 'vue'
import { ElDrawer } from 'element-plus'
import 'element-plus/es/components/drawer/style/css'
import { VueFlow, useVueFlow, type Connection } from '@vue-flow/core'
import { Background } from '@vue-flow/background'
import { Controls } from '@vue-flow/controls'
import { MiniMap } from '@vue-flow/minimap'
import '@vue-flow/core/dist/style.css'
import '@vue-flow/core/dist/theme-default.css'
import '@vue-flow/controls/dist/style.css'
import '@vue-flow/minimap/dist/style.css'
import { useWorkflowStore } from '@/stores/workflow'
import { useNodeConfig } from '@/composables/useNodeConfig'
import { useVueFlowHistory } from '@/composables/useVueFlowHistory'
import { initDB } from '@/db'
import type { Workflow, WorkflowNode } from '@/types/workflow'

defineOptions({ name: 'WorkflowEditor' })
const types = {
  trigger: ['触发器', { triggerType: 'manual' }],
  branch: ['分支', { condition: '', outcomes: [] }],
  loop: ['循环', { collection: '', iterator: '' }],
  parallel: ['并行', { paths: [] }],
  end: ['结束', { status: 'completed' }]
} as const
type Kind = keyof typeof types
type Graph = Pick<Workflow, 'nodes' | 'edges'>
const store = useWorkflowStore()
const flow = useVueFlow()
const { nodes, edges } = flow
const { getConfigComponent } = useNodeConfig()
const canvas = ref<HTMLElement>()
const selection = ref('')
const selected = computed(() => nodes.value.find((node) => node.id === selection.value))
const target = ref('')
const saving = ref(false)
const message = ref('')
const dragging = ref(false)

function restore(graph: Graph) {
  selection.value = ''
  flow.setNodes(
    graph.nodes.map(({ id, position, data, type }) => ({
      id,
      position,
      label: data.label,
      data: { ...data, kind: type }
    }))
  )
  flow.setEdges(graph.edges)
}
restore(JSON.parse(JSON.stringify({ nodes: store.nodes, edges: store.edges })))
const fitSavedGraph = nodes.value.length > 0
let previousSize: { width: number; height: number } | undefined
watch(
  () => [flow.dimensions.value.width, flow.dimensions.value.height] as const,
  ([width, height]) => {
    if (!width || !height) return
    if (previousSize && nodes.value.length) {
      const { x, y, zoom } = flow.viewport.value
      void flow.setViewport({
        x: x + (width - previousSize.width) / 2,
        y: y + (height - previousSize.height) / 2,
        zoom
      })
    }
    previousSize = { width, height }
  },
  { immediate: true }
)

function readGraph(): Graph {
  return {
    nodes: nodes.value.map(({ id, position, data }) => {
      const { kind, ...payload } = data
      return { id, type: kind, position: { x: position.x, y: position.y }, data: payload }
    }),
    edges: edges.value.map(({ id, source, target }) => ({ id, source, target, type: 'default' }))
  }
}
let beforeDrag = readGraph()
const { canUndo, canRedo, undo, redo, snapshot } = useVueFlowHistory(
  () => (dragging.value ? beforeDrag : readGraph()),
  restore
)
function startDrag() {
  beforeDrag = JSON.parse(snapshot.value)
  dragging.value = true
}
watch(snapshot, () => {
  message.value = ''
})
watch(selection, () => {
  target.value = ''
})
onDeactivated(() => {
  selection.value = ''
  dragging.value = false
})

function add(kind: Kind, event?: DragEvent) {
  const bounds = canvas.value?.getBoundingClientRect()
  if (!bounds) return
  const position = flow.screenToFlowCoordinate({
    x: event?.clientX ?? bounds.left + bounds.width / 2,
    y: event?.clientY ?? bounds.top + bounds.height / 2
  })
  position.x -= 75
  position.y -= 22
  if (!event) {
    while (
      nodes.value.some(
        (n) => Math.abs(n.position.x - position.x) < 150 && Math.abs(n.position.y - position.y) < 65
      )
    )
      position.y += 90
  }
  const [name, config] = types[kind]
  const label = `${name} ${nodes.value.length + 1}`
  flow.addNodes({
    id: crypto.randomUUID(),
    position,
    label,
    data: { kind, label, config: structuredClone(config), inputs: [], outputs: [], extensions: [] }
  })
  if (!event)
    void flow.setCenter(position.x + 75, position.y + 22, { zoom: flow.viewport.value.zoom })
}
function drop(event: DragEvent) {
  const kind = event.dataTransfer?.getData('application/vueflow')
  if (kind && Object.hasOwn(types, kind)) add(kind as Kind, event)
}
function available(source: string, target: string) {
  return (
    source !== target &&
    nodes.value.some((n) => n.id === target) &&
    !edges.value.some((e) => e.source === source && e.target === target)
  )
}
function connect({ source, target }: Pick<Connection, 'source' | 'target'>) {
  if (!source || !target || !available(source, target)) return
  flow.addEdges({ id: crypto.randomUUID(), source, target })
  selection.value = ''
}
function rename(node: WorkflowNode['data'], event: Event) {
  node.label = (event.target as HTMLInputElement).value
  if (selected.value) selected.value.label = node.label
}
function removeSelected() {
  if (selected.value) flow.removeNodes(selected.value.id)
  selection.value = ''
}
async function save() {
  if (saving.value) return
  saving.value = true
  const saved = snapshot.value
  try {
    await initDB()
    await store.saveWorkflow(JSON.parse(saved))
    message.value = saved === snapshot.value ? '已保存到本机' : '仍有新改动未保存'
  } catch (error) {
    message.value = `保存失败，请重试：${error instanceof Error ? error.message : String(error)}`
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="workflow-editor">
    <div class="toolbar">
      <button :disabled="saving || dragging" @click="save">{{ saving ? '保存中' : '保存' }}</button>
      <button :disabled="!canUndo" @click="undo">撤销</button>
      <button :disabled="!canRedo" @click="redo">重做</button>
      <button :disabled="!nodes.length" @click="restore({ nodes: [], edges: [] })">清空</button>
    </div>
    <span v-if="message" role="status">{{ message }}</span>
    <div class="editor-container">
      <div class="node-panel">
        <button
          v-for="(info, kind) in types"
          :key="kind"
          draggable="true"
          @dragstart="$event.dataTransfer?.setData('application/vueflow', kind)"
          @click="add(kind)"
        >
          ＋{{ info[0] }}
        </button>
      </div>
      <div ref="canvas" class="canvas" @dragover.prevent @drop.prevent="drop">
        <VueFlow
          :fit-view-on-init="fitSavedGraph"
          connect-on-click
          @connect="connect"
          @node-click="selection = $event.node.id"
          @node-drag-start="startDrag"
          @node-drag-stop="dragging = false"
        >
          <Background />
          <Controls />
          <MiniMap />
        </VueFlow>
      </div>
    </div>
    <el-drawer
      :model-value="!!selected"
      title="节点配置"
      size="min(360px, 100%)"
      append-to-body
      @update:model-value="selection = ''"
    >
      <div v-if="selected" :key="selected.id" class="config">
        <label
          >节点名称<input :value="selected.data.label" @input="rename(selected.data, $event)"
        /></label>
        <template v-if="selected.data.kind === 'loop'">
          <label>集合<input v-model="selected.data.config.collection" /></label>
          <label>迭代变量<input v-model="selected.data.config.iterator" /></label>
        </template>
        <component
          :is="getConfigComponent(selected.data.kind)"
          :node="{ id: selected.id, position: selected.position, data: selected.data.config }"
        />
        <label
          >连接到<select v-model="target">
            <option value="">选择目标节点</option>
            <option
              v-for="n in nodes.filter((n) => available(selection, n.id))"
              :key="n.id"
              :value="n.id"
            >
              {{ n.data.label || n.id }}
            </option>
          </select></label
        >
        <button :disabled="!target" @click="connect({ source: selection, target })">
          添加连线
        </button>
        <button
          v-for="edge in edges.filter((e) => e.source === selection)"
          :key="edge.id"
          @click="flow.removeEdges(edge.id)"
        >
          断开 → {{ flow.findNode(edge.target)?.data.label || edge.target }}
        </button>
        <button @click="removeSelected">删除节点</button>
        <button @click="selection = ''">完成</button>
      </div>
    </el-drawer>
  </div>
</template>

<style scoped>
.workflow-editor {
  height: 100%;
  min-height: 280px;
  display: flex;
  flex-direction: column;
  container-type: inline-size;
}
.toolbar,
.node-panel,
.config {
  display: flex;
  gap: 6px;
  padding: 4px;
  overflow: auto;
}
.config,
.node-panel {
  flex-direction: column;
}
.editor-container,
.canvas {
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
}
.canvas {
  position: relative;
}
button,
input,
select {
  color: var(--color-text);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: 4px;
  min-height: var(--touch-target);
  padding: 6px 10px;
  flex: none;
}
button {
  cursor: pointer;
  overflow-wrap: anywhere;
}
button:disabled {
  opacity: 0.5;
  cursor: default;
}
.toolbar button {
  flex: 1;
}
.config label {
  display: grid;
  gap: 4px;
}
.config :is(input, select),
.config :deep(input) {
  min-width: 0;
  width: 100%;
  font-size: 16px;
}
.config :deep(:is(.el-input__wrapper, .el-select__wrapper, .el-button)) {
  min-height: var(--touch-target);
}
.canvas :deep(.vue-flow__node-default) {
  min-height: 44px;
  overflow-wrap: anywhere;
}
.canvas :deep(.vue-flow__controls-button) {
  width: 36px;
  height: 36px;
  box-sizing: content-box;
}
@container (max-width:760px) {
  .editor-container {
    flex-direction: column;
  }
  .node-panel {
    flex-direction: row;
    flex: none;
  }
  .canvas :deep(.vue-flow__minimap) {
    display: none;
  }
  .canvas :deep(.vue-flow__controls) {
    display: flex;
    margin: 4px;
  }
}
</style>
