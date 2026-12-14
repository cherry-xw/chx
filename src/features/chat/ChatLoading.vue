<script setup lang="ts">
import { ref } from 'vue'
import { Loading } from '@element-plus/icons-vue'
import { useMotionPresence } from '@/composables/useMotionPresence'

defineProps<{ label: string }>()
const indicator = ref<HTMLElement>()
const { running } = useMotionPresence(indicator)
</script>

<template>
  <p ref="indicator" class="chat-loading" role="status">
    <Loading class="loading-icon" :class="{ spinning: running }" aria-hidden="true" />
    {{ label }}
  </p>
</template>

<style scoped>
.chat-loading {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  color: var(--color-text-secondary);
  font-size: 0.875rem;
}
.loading-icon {
  flex: none;
  inline-size: 1.125em;
  block-size: 1.125em;
  color: var(--color-accent);
}
@media (prefers-reduced-motion: no-preference) {
  .spinning {
    animation: chat-loading-spin 1s linear infinite;
  }
}
@keyframes chat-loading-spin {
  to {
    transform: rotate(1turn);
  }
}
</style>
