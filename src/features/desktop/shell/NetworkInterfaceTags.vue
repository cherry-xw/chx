<script setup lang="ts">
import type { NetworkInterfaceItem, NetworkInventoryState } from '@/api/desktop'
import { networkInterfaceTags } from './networkPresentation'

defineProps<{ item: NetworkInterfaceItem; inventory?: NetworkInventoryState }>()
</script>

<template>
  <span class="network-tags">
    <span v-for="tag in networkInterfaceTags(item, inventory)" :key="tag.label" class="network-tag" :class="`is-${tag.tone}`">{{ tag.label }}</span>
  </span>
</template>

<style scoped>
.network-tags { display:inline-flex; align-items:center; flex-wrap:wrap; gap:4px; }
.network-tag { padding:2px 6px; border-radius:4px; background:var(--color-background-mute); color:var(--color-text-secondary); font-size:12px; font-weight:400; line-height:1.5; }
.is-success { background:var(--color-state-success-bg); color:var(--color-state-success-fg); }
.is-warning { background:var(--color-state-warning-bg); color:var(--color-state-warning-fg); }
.is-info { background:var(--color-state-info-bg); color:var(--color-state-info-fg); }
</style>
