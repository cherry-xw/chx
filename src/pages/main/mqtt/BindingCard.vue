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
  <div role="status">
    <p>{{ value.expiresAt ? '转让码' : '首绑码' }}仅显示一次，请妥善保存。</p>
    <img :src="qr" width="200" height="200" alt="设备绑定二维码" />
    <p>
      设备 ID：<code>{{ value.deviceId }}</code>
    </p>
    <p>
      绑定码：<code>{{ value.bindCode }}</code>
    </p>
    <p v-if="value.expiresAt">有效至 {{ new Date(value.expiresAt).toLocaleString() }}</p>
  </div>
</template>
