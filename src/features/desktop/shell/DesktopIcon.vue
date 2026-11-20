<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(defineProps<{ name: string; size?: number }>(), { size: 24 })
const paths: Record<string, string> = {
  terminal: 'M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM7 9l3 3-3 3m6 0h4',
  files: 'M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7Zm0 3h18',
  editor: 'M14 3H5v18h14V8Zm0 0v5h5M8 12h8m-8 4h6',
  viewer: 'M3 4h18v16H3Zm0 12 5-6 4 4 3-3 6 7M15 7h.01',
  settings: 'm10 3-.7 2.2-2 .8-2.1-.9-2 3.5L5 10v2l-1.8 1.4 2 3.5 2.1-.9 2 .8.7 2.2h4l.7-2.2 2-.8 2.1.9 2-3.5L19 12v-2l1.8-1.4-2-3.5-2.1.9-2-.8L14 3Zm5 8a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  tasks: 'M4 3h16v18H4ZM8 8h.01M11 8h5M8 12h.01M11 12h5M8 16h.01M11 16h5',
  monitor: 'M3 4h18v13H3Zm5 17h8m-4-4v4',
  profiles: 'M3 4h18v6H3Zm0 10h18v6H3ZM6 7h.01M6 17h.01M16 7h2m-2 10h2',
  start: 'M3 3h7v7H3Zm11 0h7v7h-7ZM3 14h7v7H3Zm11 0h7v7h-7Z',
  wifi: 'M2 8a16 16 0 0 1 20 0M5 12a11 11 0 0 1 14 0m-11 4a6 6 0 0 1 8 0m-4 4h.01',
  ethernet: 'M5 3h14v13h-4v5H9v-5H5V3Zm3 4v4m4-4v4m4-4v4',
  network: 'M8 3h8v6H8ZM3 17h6v4H3Zm12 0h6v4h-6ZM12 9v4m-6 4v-4h12v4',
  bluetooth: 'm7 6 10 12-5 4V2l5 4L7 18',
  audio: 'M4 9h4l5-5v16l-5-5H4Zm13-1a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14',
  muted: 'M4 9h4l5-5v16l-5-5H4Zm13 0 5 6m0-6-5 6',
  resources: 'M8 8h8v8H8Zm-3-3h14v14H5ZM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
  shield: 'm12 2 8 3v6c0 5-8 11-8 11S4 16 4 11V5Zm-4 9 3 3 5-6',
  save: 'M4 3h13l4 4v14H3V3Zm3 0v6h10V3M7 21v-8h10v8',
  'save-as': 'M4 3h11l5 5v6H3V3h1Zm3 0v5h8V3M3 14v7h10v-7m3 4h6m-3-3v6',
  encoding: 'm4 7 4-3 4 3M8 4v16m8-3 4 3 4-3m-4 3V4',
  connect: 'm8 8 2-2a5 5 0 0 1 7 7l-2 2M9 9l-2 2a5 5 0 0 0 7 7l2-2M8 16l8-8',
  disconnect: 'm8 8-1 1a5 5 0 0 0 7 7l1-1M9 5l1-1a5 5 0 0 1 7 7l-1 1M3 3l18 18',
  chevron: 'm6 9 6 6 6-6',
  close: 'm6 6 12 12M6 18 18 6',
  minimize: 'M5 16h14',
  maximize: 'M5 5h14v14H5Z',
  restore: 'M8 8V4h12v12h-4M4 8h12v12H4Z',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  plus: 'M12 4v16M4 12h16',
  undo: 'M9 5 3 11l6 6m-6-6h11a6 6 0 0 1 6 6v2',
  collapse: 'm6 7 6-4 6 4m-12 10 6 4 6-4M5 12h14',
  eye: 'M2 12s4-6 10-6 10 6 10 6-4 6-10 6-10-6-10-6Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  tree: 'M4 4h4v4H4Zm0 4v11h7m-7-6h7m0-2h9v4h-9Zm0 6h9v4h-9Z',
  list: 'M4 6h.01M4 12h.01M4 18h.01M8 6h12M8 12h12M8 18h12',
  arrow: 'm10 5-7 7 7 7M3 12h18',
  'arrow-up': 'M12 19V5m0 0-6 6m6-6 6 6',
  check: 'm5 12 4 4L19 6',
  folder: 'M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7Z',
  file: 'M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8Zm0 0v5h5',
  home: 'm3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1Z',
  refresh: 'M20 11a8 8 0 1 0-2 5.3M20 4v7h-7',
  upload: 'M12 16V4m0 0-4 4m4-4 4 4M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2',
  download: 'M12 4v12m0 0-4-4m4 4 4-4M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2',
  copy: 'M8 8H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-2M10 4h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z',
  cut: 'M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm0 12a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM20 4 8.12 15.88M14.47 14.48 20 20M8.12 8.12 12 12',
  paste: 'M9 3h6v3H9ZM7 4H6a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-1',
  rename: 'M8 4h2l2 2 2-2h2m-4 2v12m-4 2h2l2-2 2 2h2M8 8H3v8h5m8-8h5v8h-5',
  trash: 'M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m3 0v13a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6h14ZM10 11v6m4-6v6',
  calendar: 'M4 5h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Zm4-2v4m8-4v4M3 10h18',
  loader: 'M12 3a9 9 0 1 0 9 9'
}
const path = computed(() => paths[props.name] || paths.monitor)
</script>

<template>
  <svg :width="size" :height="size" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path :d="path" /></svg>
</template>

<style scoped>
svg { display:inline-block; flex-shrink:0; vertical-align:middle; }
</style>
