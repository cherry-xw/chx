<script lang="ts">
import { computed, defineComponent, markRaw, reactive, type Component } from 'vue'
import type { RouteLocationNormalizedLoaded } from 'vue-router'

// Named wrappers let public KeepAlive.include evict by tab identity in production,
// without depending on Vue's development-only __v_cache or leaf component names.
const pages = reactive(new Map<string, Component & { name: string }>())
let generation = 0
export function removePageCahce(name: string) { pages.delete(name) }
function tabKey(route: RouteLocationNormalizedLoaded) { return String(route.meta.tabName || route.name || '') }
function pageWrapper(route: RouteLocationNormalizedLoaded) {
  const key = tabKey(route)
  let wrapper = pages.get(key)
  if (!wrapper) {
    wrapper = markRaw(defineComponent({
      name: `CachedPage_${++generation}`,
      setup(_props, { slots }) { return () => slots.default?.() }
    })) as Component & { name: string }
    pages.set(key, wrapper)
  }
  return wrapper
}
</script>

<script setup lang="ts">
defineOptions({ name: 'KeepAliveRouteViewView' })
const included = computed(() => [...pages].map(([, component]) => component.name))
</script>

<template>
  <RouterView v-slot="{ Component, route }">
    <KeepAlive :include="included">
      <component :is="pageWrapper(route)" v-if="Component" :key="tabKey(route)">
        <component :is="Component" />
      </component>
    </KeepAlive>
  </RouterView>
</template>
