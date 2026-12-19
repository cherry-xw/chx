<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { ElDialog } from 'element-plus'
import 'element-plus/es/components/dialog/style/css'
import { Grid } from '@element-plus/icons-vue'
import { useNavStore } from '@/stores/nav'
import { navIcons } from './nav-icons'

const store = useNavStore()
const route = useRoute()
const open = ref(false)
const primaryNames = ['entrance', 'services', 'chat']
const primary = computed(() => store.nav.filter(item => primaryNames.includes(item.name)))
const more = computed(() => store.nav
  .filter(item => !primaryNames.includes(item.name))
  .flatMap(item => item.children ?? [item]))
const current = computed(() => route.meta.tabName || route.name)
watch(current, () => { open.value = false })
</script>

<template>
  <nav aria-label="应用导航" class="mobile-navigation">
    <RouterLink v-for="item in primary" :key="item.name" :to="{ name: item.name }">
      <component :is="navIcons[item.icon]" v-if="item.icon" aria-hidden="true" />
      {{ item.name === 'services' ? '服务' : item.label }}
    </RouterLink>
    <button type="button" aria-haspopup="dialog" :class="{ active: more.some(item => item.name === current) }" @click="open = true">
      <Grid aria-hidden="true" />更多
    </button>
  </nav>
  <ElDialog v-model="open" title="更多应用" width="min(420px, calc(100% - 24px))" append-to-body align-center>
    <div class="apps">
      <template v-for="item in more" :key="item.name">
        <a v-if="item.blank" :href="item.name" target="_blank" rel="noopener noreferrer" @click="open = false">
          {{ item.label }} ↗
        </a>
        <RouterLink v-else :to="{ name: item.name }" @click="open = false">
          <component :is="navIcons[item.icon]" v-if="item.icon" aria-hidden="true" />
          {{ item.label }}
        </RouterLink>
      </template>
    </div>
  </ElDialog>
</template>

<style scoped>
.mobile-navigation {
  display: flex;
  flex: none;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
}
.mobile-navigation > *, .apps a {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  font-size: 16px;
  color: var(--color-text-secondary);
  cursor: pointer;
  text-decoration: none;
}
.mobile-navigation > * {
  flex: 1;
  min-height: var(--touch-target);
  padding: 0;
  border: 0;
  background: transparent;
}
.mobile-navigation svg, .apps svg {
  width: 20px;
  height: 20px;
}
.apps {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 110px), 1fr));
  gap: 8px;
}
.apps a {
  min-height: var(--touch-target);
  border: 1px solid var(--color-border);
  border-radius: 3px;
}
.mobile-navigation .active, .mobile-navigation [aria-current], .apps [aria-current] {
  color: var(--color-accent);
  background: var(--color-accent-soft);
  font-weight: 600;
}
</style>
