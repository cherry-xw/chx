<script setup lang="ts">
defineProps<{ rows: ReadonlyArray<readonly [string, string | number | null | undefined]> }>()
</script>

<template>
  <dl class="network-values">
    <div v-for="[label, value] in rows" :key="label" class="network-field">
      <dt>{{ label }}</dt><dd>{{ value == null || value === '' ? '未取得' : value }}</dd>
    </div>
  </dl>
</template>

<style scoped>
.network-values { display:grid; grid-template-columns:repeat(auto-fit, minmax(min(100%, 180px), 1fr)); gap:8px; margin:12px 0; }
.network-field { min-width:0; padding:12px; border:1px solid var(--color-border); border-radius:4px; background:var(--color-item-surface); }
dt { margin-bottom:4px; color:var(--color-text-secondary); font-size:12px; }
dd { margin:0; color:var(--color-text); overflow-wrap:anywhere; white-space:pre-line; user-select:text; -webkit-user-select:text; }
</style>
