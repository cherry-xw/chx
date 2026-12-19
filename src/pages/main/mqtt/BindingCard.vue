<script setup lang="ts">
import { computed } from 'vue'
import { renderSVG } from 'uqr'
import type { BindingCode } from '@/api/devices'

const props = defineProps<{ value: BindingCode }>()
const qr = computed(() => {
  const { deviceId, bindCode } = props.value
  const svg = renderSVG(JSON.stringify({ version: 1, deviceId, bindCode }))
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
})
</script>

<template>
  <div class="binding-card">
    <div class="binding-info">
      <strong role="status">{{ value.expiresAt ? '转让码' : '首绑码' }}仅显示一次，请妥善保存。</strong>
      <dl>
        <dt>设备 ID</dt>
        <dd><code>{{ value.deviceId }}</code></dd>
        <dt>绑定码</dt>
        <dd><code>{{ value.bindCode }}</code></dd>
        <template v-if="value.expiresAt">
          <dt>有效至</dt>
          <dd>{{ new Date(value.expiresAt).toLocaleString() }}</dd>
        </template>
      </dl>
    </div>
    <img :src="qr" width="220" height="220" alt="设备绑定二维码" />
    <slot />
  </div>
</template>

<style scoped>
.binding-card {
  display: grid;
  grid-template-columns: minmax(0, 3fr) minmax(220px, 2fr);
  gap: 16px 24px;
  place-items: start;
  margin-inline: auto;
  max-width: 960px;
  width: 100%;
}
.binding-info {
  align-self: end;
  min-width: 0;
}
dl {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 10px 16px;
  margin: 16px 0 0;
}
dt {
  color: var(--color-text-secondary);
}
dd {
  margin: 0;
  overflow-wrap: anywhere;
}
code {
  font-size: 1em;
  user-select: all;
}
img {
  grid-area: 1 / 2 / 3;
  place-self: center;
  max-width: 100%;
  height: auto;
  background: white;
  border-radius: 8px;
}
@container mqtt-workspace (max-width: 600px) {
  .binding-card {
    grid-template-columns: minmax(0, 1fr);
  }
  img {
    grid-area: auto;
  }
}
</style>
