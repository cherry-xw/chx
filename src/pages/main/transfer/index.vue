<script setup lang="ts">
import { computed, ref } from 'vue'
import { Connection, Link, Loading, Monitor, Switch, Warning } from '@element-plus/icons-vue'
import { useTransfer } from './useTransfer'

defineOptions({ name: 'DeviceTransfer' })

const {
  session, self, name, status, peers, busy, messages, more, loading, older, notice, draft,
  posting, sendText, remove, state, ready, target, connect, close, send, downloads, forget
} = useTransfer()
const picker = ref<HTMLInputElement>()
const modes = {
  idle: [Monitor, '等待设备'],
  connecting: [Loading, '正在建立直连'],
  direct: [Link, '已直连 · 内网未确认'],
  lan: [Connection, '疑似内网直连'],
  closed: [Warning, '直连已断开']
} as const
const mode = computed(() => state.value === 'idle' && peers.value.length ? [Monitor, '请选择设备'] as const : modes[state.value])
const label = (id: string, device: string) => `${device} · ${id.slice(0, 4)}`
function select(event: Event) {
  const id = (event.target as HTMLSelectElement).value
  if (id) void connect(id)
  else close()
}
function pick() {
  const file = picker.value?.files?.[0]
  if (picker.value) picker.value.value = ''
  if (file) send(file)
}
function paste(event: ClipboardEvent) {
  const file = event.clipboardData?.files[0]
  if (!file) return
  event.preventDefault()
  const peer = peers.value.find(item => item.id === target.value)
  if (!peer || !ready.value) return send(file)
  if (window.confirm(`直传 ${file.name} 到 ${label(peer.id, peer.name)}？`)) send(file)
}
async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    notice.value = '已复制'
  } catch { notice.value = '复制失败，请手动选择文本复制' }
}
</script>

<template>
  <main v-if="session" class="transfer">
    <header>
      <h1><Switch aria-hidden="true" />设备互传</h1>
      <small>{{ self ? label(self, name) : name }} · {{ status }}</small>
    </header>
    <section class="composer" aria-label="发送内容">
      <div class="row">
        <select :value="target" :disabled="busy || !peers.length" aria-label="直传目标设备" @change="select">
          <option value="">{{ peers.length ? '选择直传设备' : '请在另一台设备打开互传' }}</option>
          <option v-for="peer in peers" :key="peer.id" :value="peer.id">{{ label(peer.id, peer.name) }}</option>
        </select>
        <span role="status" class="mode" :class="{ ready }">
          <component :is="mode[0]" aria-hidden="true" />{{ mode[1] }}
        </span>
      </div>
      <textarea v-model="draft" rows="3" maxlength="16000" aria-label="同步文本" placeholder="输入或粘贴文本、链接、代码…" @paste="paste" @keydown.ctrl.enter.prevent="sendText" @keydown.meta.enter.prevent="sendText" />
      <div class="row">
        <input ref="picker" type="file" hidden @change="pick" />
        <button :disabled="!ready || busy" @click="picker?.click()">直传图片 / 文件</button>
        <button class="primary" :disabled="!self || posting || !draft.trim()" @click="sendText">{{ posting ? '发送中…' : '同步文本' }}</button>
      </div>
      <small>单文件 ≤ 100 MiB，仅设备间直传。历史只保留文件名。</small>
      <p v-if="notice" role="status">{{ notice }}</p>
      <div v-for="download in downloads" :key="download.url" class="row receipt">
        <img v-if="download.image" :src="download.url" alt="收到的图片预览" />
        <a :href="download.url" :download="download.name">下载 {{ download.name }}</a>
        <button @click="forget(download.url)">移除</button>
      </div>
    </section>
    <div class="row history">
      <h2>最近 7 天</h2>
      <button :disabled="!self || !messages.length" @click="remove()">清空记录</button>
    </div>
    <p v-if="!messages.length" class="empty">{{ self ? '暂无互传记录' : status }}</p>
    <article v-for="item in messages" :key="item.id">
      <div class="row">
        <small>{{ item.name }} · {{ new Date(item.created).toLocaleString() }}</small>
        <div>
          <button v-if="item.text" @click="copy(item.text)">复制</button>
          <button :disabled="!self" @click="remove(item.id)">删除</button>
        </div>
      </div>
      <p v-if="item.filename">{{ item.filename }} <small>· 已直传，无云端副本</small></p>
      <pre v-else>{{ item.text }}</pre>
    </article>
    <button v-if="more" :disabled="loading || !self" @click="older">加载更早记录</button>
  </main>
  <RouterLink v-else to="/login?from=/main/transfer">登录后使用设备互传</RouterLink>
</template>

<style scoped>
.transfer { width: min(100%, 800px); margin: auto; padding: 12px clamp(12px, 3vw, 28px) 48px; color: var(--color-text); overflow-wrap: anywhere; }
header, .row, h1, .mode { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
header, .row { justify-content: space-between; }
h1, h2 { font-size: 20px; font-weight: 650; margin: 0; }
h2 { font-size: 16px; }
svg { width: 1.2em; height: 1.2em; }
small, .mode { font-size: 13px; color: var(--color-text-muted); }
.mode { padding: 6px 10px; border-radius: 8px; }
.ready, .receipt { background: var(--color-accent-soft); color: var(--color-accent); }
.composer, article { margin: 12px 0; padding: 14px; border-radius: 14px; border: 1px solid var(--color-border); background: var(--color-surface); }
.composer { display: grid; gap: 12px; grid-template-columns: minmax(0, 1fr); }
button, select, textarea { min-height: 44px; max-width: 100%; color: inherit; background: var(--color-background-soft); border-radius: 8px; padding: 8px 12px; border: 1px solid var(--color-border); font: inherit; }
textarea { resize: vertical; font-size: 16px; }
button { cursor: pointer; }
button:disabled { opacity: .55; cursor: default; }
button.primary { background: var(--color-accent); color: var(--color-on-accent); }
article button, .history button { background: transparent; border: none; color: var(--color-accent); }
:is(button,select,textarea,a):focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }
button:enabled:hover { text-decoration: underline; }
p, pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
pre { max-height: 20rem; overflow: auto; }
.receipt { padding: 8px; }
.receipt a { color: inherit; text-decoration: underline; }
img { max-width: 100%; max-height: 160px; object-fit: contain; }
.empty { padding: 36px 0; text-align: center; }
</style>
