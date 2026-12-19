import { computed, ref, watch } from 'vue'
import type { Workflow } from '../types/workflow'

type Graph = Pick<Workflow, 'nodes' | 'edges'>

export function useVueFlowHistory(read: () => Graph, restore: (graph: Graph) => void) {
  const snapshot = computed(() => JSON.stringify(read()))
  const history = ref([snapshot.value])
  const index = ref(0)
  const canUndo = computed(() => index.value > 0)
  const canRedo = computed(() => index.value + 1 < history.value.length)

  watch(snapshot, (value) => {
    if (value === history.value[index.value]) return
    history.value.splice(index.value + 1, Infinity, value)
    if (history.value.length > 50) history.value.shift()
    index.value = history.value.length - 1
  })

  function move(step: number) {
    const next = index.value + step
    if (next < 0 || next >= history.value.length) return
    index.value = next
    restore(JSON.parse(history.value[next]))
  }

  return { canUndo, canRedo, undo: () => move(-1), redo: () => move(1), snapshot }
}
