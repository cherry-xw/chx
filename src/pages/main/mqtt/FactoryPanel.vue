<script setup lang="ts">
import { onDeactivated, onMounted, ref } from 'vue'
import { relayApi, type FactoryAction, type FactoryDevice, type FactoryResult } from '@/api/devices'
import { esp01Id } from './useRelayControl'
import BindingCard from './BindingCard.vue'

const labels = {
  provision: '预注册',
  rotate: '维修换密',
  disable: '禁用',
  release: '验收放行',
  reissue: '补发绑定码'
}
const rows = ref<FactoryDevice[]>([])
const id = ref('')
const busy = ref(false)
const error = ref('')
const result = ref<FactoryResult>()
const notice = {
  provision: '确认已核对实物 STA MAC？',
  release: '确认出厂区回读通过、已清除测试网络并复验配网模式？',
  rotate: '旧凭据将失效，需重写出厂区并重新验收。',
  disable: '将断开设备并撤销绑定码，不改变设备输出。',
  reissue: '确认已核验申领人身份？旧码将立即失效。'
}

async function run(action?: FactoryAction, deviceId = id.value) {
  if (
    busy.value ||
    (action && !window.confirm(`${labels[action]} · ${deviceId}\n${notice[action]}`))
  )
    return
  busy.value = true
  error.value = ''
  try {
    if (action) {
      result.value = await relayApi.maintain(deviceId, action)
      id.value = ''
    }
    rows.value = await relayApi.factory()
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '生产管理请求失败'
  } finally {
    busy.value = false
  }
}
onMounted(() => run())
onDeactivated(() => {
  result.value = undefined
})
</script>

<template>
  <details
    class="mqtt-panel factory"
    @toggle="!($event.target as HTMLDetailsElement).open && (result = undefined)"
  >
    <summary>生产管理 · {{ rows.length }} 台</summary>
    <p v-if="error" role="alert">{{ error }}</p>
    <section v-if="result">
      <BindingCard v-if="'bindCode' in result" :value="result">
        <button type="button" @click="result = undefined">确认并隐藏</button>
      </BindingCard>
      <template v-else>
        <template v-if="result.password">
          <p>出厂参数仅显示一次。工位另生成独立热点密码，写入并回读后再验收。</p>
          <code>{{ JSON.stringify(result) }}</code>
        </template>
        <p v-else role="status">{{ result.deviceId }} 操作成功</p>
        <button type="button" @click="result = undefined">确认并隐藏</button>
      </template>
    </section>
    <fieldset :disabled="busy || !!result">
      <form @submit.prevent="run('provision')">
        <label
          >工位设备 ID
          <input
            v-model.trim="id"
            autocapitalize="off"
            :spellcheck="false"
            required
            :pattern="esp01Id.source"
            placeholder="esp01-112233aabbcc"
        /></label>
        <button>预注册</button>
        <button type="button" @click="run()">刷新工测结果</button>
      </form>
      <div v-for="row in rows" :key="row.deviceId">
        <span
          >{{ row.deviceId }} · 凭据 v{{ row.credentialVersion }} ·
          {{ row.bound ? '已绑定' : '未绑定' }} ·
          {{
            row.status === 'disabled'
              ? '已禁用'
              : row.status === 'ready'
                ? '已放行'
                : row.tested
                  ? '工测通过'
                  : '等待工测'
          }}</span
        >
        <button
          v-if="row.status === 'pending'"
          :disabled="!row.tested"
          @click="run('release', row.deviceId)"
        >
          验收放行
        </button>
        <button v-if="row.status === 'ready' && !row.bound" @click="run('reissue', row.deviceId)">
          补发绑定码
        </button>
        <button @click="run('rotate', row.deviceId)">维修换密</button>
        <button v-if="row.status !== 'disabled'" @click="run('disable', row.deviceId)">禁用</button>
      </div>
    </fieldset>
  </details>
</template>

<style scoped>
.factory {
  padding: 16px;
  overflow-wrap: anywhere;
}
summary {
  cursor: pointer;
}
section {
  margin-block: 16px;
  padding: 16px;
  background: var(--color-panel-header);
  border-radius: 8px;
}
fieldset div span {
  margin-inline-end: auto;
}
fieldset {
  border: 0;
  min-width: 0;
  padding: 0;
}
form,
fieldset div {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  align-items: center;
  margin-top: 12px;
}
@container mqtt-workspace (max-width: 600px) {
  .factory { padding: 12px; }
  form label, fieldset div span { flex: 1 0 100%; min-width: 0; }
  form label { display: grid; gap: 6px; }
  fieldset div { border-top: 1px solid var(--color-border); padding-top: 12px; }
  button { flex: 1 1 6rem; }
}
</style>
