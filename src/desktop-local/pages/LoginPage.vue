<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { requestLocalWeb } from '@/api/localWeb'
import { localWebSession } from '@/desktop-local/session'
import { desktopRandomId } from '@/features/desktop/randomId'

const props = defineProps<{ purpose: 'login' | 'initialize' | 'recover' }>()
const router = useRouter()
const username = ref('')
const password = ref('')
const code = ref('')
const busy = ref(false)
const error = ref('')
const notice = ref('')
let requestId = desktopRandomId()
let epoch = 0
let pending: AbortController | null = null
function reset() {
  epoch++; pending?.abort(); pending = null
  busy.value = false; username.value = ''; password.value = ''; code.value = ''; error.value = ''; notice.value = ''
  requestId = desktopRandomId()
}
watch(() => props.purpose, reset, { flush: 'sync' })
onBeforeUnmount(reset)
const loopback = computed(() => window.location.hostname === 'localhost' || /^127\./.test(window.location.hostname))
const title = computed(() => props.purpose === 'initialize' ? '初始化本地管理员' : props.purpose === 'recover' ? '恢复本地账号密码' : '登录本地 Desktop')
const showForm = computed(() => props.purpose === 'login' ? !localWebSession.info.value?.bootstrapRequired : loopback.value)
async function submit() {
  if (busy.value || !showForm.value) return
  const version = epoch
  const purpose = props.purpose
  const controller = new AbortController()
  pending = controller
  const isCurrent = () => version === epoch && !controller.signal.aborted
  busy.value = true; error.value = ''; notice.value = ''
  try {
    if (purpose === 'login') {
      await localWebSession.authenticate(username.value, password.value, controller.signal)
      if (!isCurrent()) return
      await router.replace({ name: 'desktop' })
    } else {
      const body = purpose === 'initialize' ? { code: code.value.trim(), username: username.value, password: password.value, requestId } : { code: code.value.trim(), newPassword: password.value, requestId }
      await requestLocalWeb(purpose === 'initialize' ? '/bootstrap' : '/recover', { method: 'POST', body, signal: controller.signal })
      if (!isCurrent()) return
      localWebSession.broadcast()
      notice.value = purpose === 'initialize' ? '管理员已创建，请用新账号登录。' : '密码已重置，旧会话已撤销。请重新登录。'
      await localWebSession.check()
    }
  } catch (err) { if (isCurrent()) error.value = err instanceof Error ? err.message : '本地认证失败，请重试' }
  finally { if (isCurrent()) { pending = null; busy.value = false; password.value = ''; code.value = '' } }
}
</script>
<template>
  <main class="auth-page local-controls">
    <section class="auth-card" :aria-busy="busy" aria-labelledby="local-auth-title">
      <h1 id="local-auth-title">{{ title }}</h1>
      <p class="http-warning">局域网 HTTP 未加密，账号密码、SSH 密码、会话及文件可能被窃听或篡改，请仅在你信任的网络使用。</p>
      <p>此处是本地服务账号，不是原网站账号，也不是 SSH 服务器密码。</p>
      <p v-if="localWebSession.notice.value" role="status">{{ localWebSession.notice.value }}</p>
      <p v-if="error" id="auth-error" class="field-error" role="alert">{{ error }}</p><p v-if="notice" role="status">{{ notice }} <RouterLink :to="{ name: 'local-login' }">去登录</RouterLink></p>
      <template v-if="purpose !== 'login'"><p>请先从服务主机托盘选择“初始化/恢复本地账号”，取得一次性授权码。授权码不放入地址栏，只能在服务主机的回环网页使用。</p><p v-if="!loopback" role="status">当前是局域网地址，不能在此初始化或恢复。请到运行本地程序的主机，使用托盘打开回环网页。</p></template>
      <p v-else-if="localWebSession.info.value?.bootstrapRequired">尚未初始化。须先在运行本地程序的主机通过托盘授权创建管理员；局域网访问者不能抢先注册。</p>
      <form v-if="showForm" :key="purpose" :aria-describedby="error ? 'auth-error' : undefined" @submit.prevent="submit">
        <label v-if="purpose !== 'login'">一次性授权码<input v-model="code" required autocomplete="off" autocapitalize="none" :spellcheck="false" maxlength="128" /></label>
        <label v-if="purpose !== 'recover'">{{ purpose === 'initialize' ? '管理员用户名' : '用户名' }}<input v-model="username" required autocomplete="username" autocapitalize="none" :spellcheck="false" pattern="[A-Za-z0-9_-]{3,40}" minlength="3" maxlength="40" /></label>
        <label>{{ purpose === 'login' ? '本地账号密码' : '新密码（12–128 个字符）' }}<input v-model="password" type="password" required :autocomplete="purpose === 'login' ? 'current-password' : 'new-password'" minlength="12" maxlength="128" /></label>
        <button class="primary" type="submit" :disabled="busy">{{ busy ? '正在处理…' : purpose === 'login' ? '登录' : purpose === 'initialize' ? '创建管理员' : '重置密码' }}</button>
      </form>
      <nav aria-label="本地账号入口"><RouterLink v-if="purpose !== 'login'" :to="{ name: 'local-login' }">返回登录</RouterLink><RouterLink v-if="purpose !== 'initialize' && localWebSession.info.value?.bootstrapRequired" :to="{ name: 'local-initialize' }">首次初始化</RouterLink><RouterLink v-if="purpose !== 'recover'" :to="{ name: 'local-recover' }">忘记密码</RouterLink></nav>
    </section>
  </main>
</template>
<style scoped>
.auth-page { padding:24px 12px; }.auth-card { width:min(100%,480px); margin:0 auto; padding:16px; background:var(--color-surface); border:1px solid var(--color-border); border-radius:8px; display:grid; gap:12px; }.auth-card h1 { font-size:20px; }.http-warning { padding:8px; background:var(--color-state-warning-bg); color:var(--color-state-warning-fg); border-radius:4px; }form { display:grid; gap:12px; }nav { display:flex; flex-wrap:wrap; gap:16px; }
</style>
