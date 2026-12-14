<script setup lang="ts">
import type { Component } from 'vue'

defineProps<{ icon: Component; title: string; description?: string }>()
</script>

<template>
  <div class="chat-empty-state">
    <div class="empty-copy">
      <component :is="icon" class="empty-icon" aria-hidden="true" />
      <p class="empty-title">{{ title }}</p>
      <p v-if="description" class="empty-description">{{ description }}</p>
      <slot />
    </div>
  </div>
</template>

<style scoped>
.chat-empty-state {
  display: grid;
  place-items: center;
  min-block-size: 100%;
  padding: 12px 6px;
  text-align: center;
}
.empty-copy {
  display: grid;
  justify-items: center;
  gap: 8px;
  max-inline-size: 24rem;
  min-inline-size: 0;
}
.empty-icon {
  inline-size: 2rem;
  block-size: 2rem;
  color: var(--color-accent);
}
.empty-title,
.empty-description {
  margin: 0;
}
.empty-title {
  color: var(--color-text);
  font-weight: 600;
  text-wrap: balance;
}
.empty-description {
  color: var(--color-text-secondary);
  font-size: 0.875rem;
  text-wrap: pretty;
}
</style>
