<script setup lang="ts">
import type { ConnectionProfile } from '@/features/desktop/shell/localProfiles'
import DesktopIcon from '@/features/desktop/shell/DesktopIcon.vue'
defineProps<{ profile: ConnectionProfile; disabled?: boolean; loginDisabled?: boolean; browserLabel?: string; accountLabel?: string }>()
defineEmits<{ edit: []; remove: []; login: [] }>()
</script>
<template>
  <div class="entry-card">
    <div class="card-heading"><DesktopIcon name="monitor" :size="16" /><h3>{{ profile.label || profile.username + '@' + profile.host }}</h3><span>{{ profile.source === 'local' ? browserLabel || '本地' : accountLabel || '云端' }}</span></div>
    <dl><div><dt>地址</dt><dd>{{ profile.host }}:{{ profile.port }}</dd></div><div><dt>用户名</dt><dd>{{ profile.username }}</dd></div></dl>
    <div class="card-actions"><button type="button" :disabled="disabled" :aria-label="`编辑 ${profile.label || profile.host}`" @click="$emit('edit')">编辑</button><button type="button" :disabled="disabled" :aria-label="`删除 ${profile.label || profile.host}`" @click="$emit('remove')">删除</button><button class="primary" type="button" :disabled="disabled || loginDisabled" :data-login-id="profile.id" :aria-label="`去登录 ${profile.label || profile.host}`" @click="$emit('login')">去登录<DesktopIcon name="arrow" :size="12" /></button></div>
  </div>
</template>
<style scoped>
.entry-card { min-width:0; font-size:12px; line-height:1.6; }.card-heading,.card-actions { display:flex; align-items:center; gap:8px; }.card-heading { min-height:34px; padding:8px; background:var(--color-panel-header); border-bottom:1px solid var(--color-border); }.card-heading>svg,.card-heading>span { flex:none; }.card-heading h3 { flex:1; min-width:0; font-size:13px; color:var(--color-heading); overflow-wrap:anywhere; }.card-heading>span,dt { color:var(--color-text-muted); }dl { margin:8px; }dl>div { display:flex; gap:8px; margin:4px 0; }dt { flex:none; }dd { margin:0; overflow-wrap:anywhere; }.card-actions { padding:0 8px 8px; flex-wrap:wrap; }.card-actions>.primary { margin-left:auto; }
button { display:inline-flex; align-items:center; justify-content:center; gap:4px; min-height:28px; padding:4px 8px; border:1px solid var(--color-border); border-radius:4px; background:var(--color-surface); color:var(--color-text); font:inherit; cursor:pointer; }button.primary { background:var(--color-accent); color:var(--color-on-accent); border-color:var(--color-accent); }button:disabled { cursor:not-allowed; background:var(--color-background-soft); color:var(--color-text-muted); }button:focus-visible { outline:2px solid var(--color-accent); outline-offset:3px; }@media(pointer:coarse) { button { min-height:44px; } }
</style>
