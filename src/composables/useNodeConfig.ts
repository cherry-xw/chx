import { defineAsyncComponent, type Component } from 'vue'

const components = {
  trigger: defineAsyncComponent(
    () => import('@/pages/main/workflow/components/StartNodeConfig.vue')
  ),
  branch: defineAsyncComponent(
    () => import('@/pages/main/workflow/components/DecisionNodeConfig.vue')
  ),
  task: defineAsyncComponent(() => import('@/pages/main/workflow/components/TaskNodeConfig.vue')),
  end: defineAsyncComponent(() => import('@/pages/main/workflow/components/EndNodeConfig.vue'))
}

export function useNodeConfig() {
  return {
    getConfigComponent(type: string): Component {
      if (type === 'trigger' || type === 'branch' || type === 'end') return components[type]
      return components.task
    }
  }
}
