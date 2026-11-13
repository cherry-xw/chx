<script setup lang="ts">
import { onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import type { LocalWebUser } from '@/api/localWeb'
import { localWebSession } from '@/desktop-local/session'
import { useDesktopStore } from '@/stores/desktop'
import { desktopMessageBox } from '@/features/desktop/shell/desktopDialogs'

defineProps<{ id?: string }>()
const store = useDesktopStore()
const accounts = ref<LocalWebUser[]>([])
const busy = ref(false)
const error = ref('')
const notice = ref('')
const username = ref('')
const password = ref('')
const currentPassword = ref('')
const newPassword = ref('')
const resetId = ref('')
const resetPassword = ref('')
type AccountRequest = ReturnType<typeof localWebSession.captureAccountRequest>
let epoch = 0
function clearSecrets() { password.value = ''; currentPassword.value = ''; newPassword.value = ''; resetPassword.value = '' }
function clear() { epoch++; accounts.value = []; username.value = ''; resetId.value = ''; error.value = ''; notice.value = ''; busy.value = false; clearSecrets() }
watch(() => localWebSession.login.value?.csrfToken, clear, { flush: 'sync' })
onBeforeUnmount(clear)
onDeactivated(clear)
async function load(request: AccountRequest) {
  if (localWebSession.login.value?.user.isAdmin) accounts.value = (await request<{ items: LocalWebUser[] }>('/accounts', 'GET')).items
}
async function run(action: (request: AccountRequest) => Promise<unknown>) {
  if (busy.value) return
  const version = epoch
  busy.value = true; error.value = ''; notice.value = ''
  try {
    const captured = localWebSession.captureAccountRequest()
    const request: AccountRequest = async <T>(...args: Parameters<AccountRequest>): Promise<T> => {
      if (epoch !== version) throw new Error('原账号操作已取消')
      const result = await captured<T>(...args)
      if (epoch !== version) throw new Error('原账号操作已取消')
      return result
    }
    await action(request)
  } catch (err) { if (version === epoch) error.value = err instanceof Error ? err.message : '本地账号操作失败' }
  finally { if (version === epoch) { busy.value = false; clearSecrets() } }
}
onMounted(() => { void run(load) })
async function add() {
  const value = { username: username.value, password: password.value }
  await run(async request => { await request('/accounts', 'POST', value); username.value = ''; notice.value = '账号已创建，请通过可信方式交付密码。'; await load(request) })
}
async function changePassword() {
  const value = { currentPassword: currentPassword.value, newPassword: newPassword.value }
  await run(async request => {
    if (!await store.confirmBeforeDesktopLeave('route-leave')) return
    await request('/password', 'POST', value)
    localWebSession.invalidate('密码已修改，全部旧会话已撤销，请重新登录。'); localWebSession.broadcast()
    notice.value = '密码已修改，请重新登录本地账号。'
  })
}
async function confirm(message: string) {
  try { await desktopMessageBox.confirm(message, '本地账号操作', { closeOnClickModal: false }); return true } catch { return false }
}
async function toggle(user: LocalWebUser) {
  await run(async request => {
    if (!await confirm(`${user.enabled ? '禁用' : '启用'}“${user.username}”？禁用会立即关闭该账号所有设备的 SSH 与任务会话，档案和信任仍保留。`)) return
    await request(`/accounts/${encodeURIComponent(user.id)}`, 'PATCH', { enabled: !user.enabled }); await load(request)
  })
}
async function reset() {
  const value = { newPassword: resetPassword.value }; const id = resetId.value
  await run(async request => {
    if (id === localWebSession.login.value?.user.id && !await store.confirmBeforeDesktopLeave('route-leave')) return
    if (!await confirm('重置会撤销该账号所有登录并中断连接。不会删除档案或服务器身份记录。')) return
    await request(`/accounts/${encodeURIComponent(id)}/password`, 'POST', value)
    if (id === localWebSession.login.value?.user.id) localWebSession.invalidate('密码已重置，请重新登录。')
    localWebSession.broadcast(); notice.value = '密码已重置，旧会话已撤销。'; resetId.value = ''
  })
}
</script>
<template>
  <section :id="id" class="account-panel feedback" aria-labelledby="account-panel-title" :aria-busy="busy">
    <h2 id="account-panel-title">本地账号管理</h2><p>此账号只用于进入本地服务，不能代替 SSH 登录。密码为 12–128 个字符。修改密码、禁用或重置会中断受影响账号的全部连接。</p>
    <p v-if="error" role="alert" class="field-error">{{ error }}</p><p v-if="notice" role="status">{{ notice }}</p>
    <RouterLink v-if="!localWebSession.login.value" :to="{ name: 'local-login' }">重新登录</RouterLink>
    <template v-else>
      <form @submit.prevent="changePassword"><h3>修改我的密码</h3><label>当前密码<input v-model="currentPassword" type="password" required autocomplete="current-password" maxlength="128" /></label><label>新密码<input v-model="newPassword" type="password" required autocomplete="new-password" minlength="12" maxlength="128" /></label><button type="submit" :disabled="busy">修改密码并重新登录</button></form>
      <template v-if="localWebSession.login.value.user.isAdmin">
        <form @submit.prevent="add"><h3>创建普通账号</h3><label>用户名<input v-model="username" required autocomplete="off" pattern="[A-Za-z0-9_-]{3,40}" minlength="3" maxlength="40" aria-describedby="account-name-help" autocapitalize="none" :spellcheck="false" /></label><p id="account-name-help">3–40 个字母、数字、下划线或连字符，大小写不区分。</p><label>初始密码<input v-model="password" type="password" required autocomplete="new-password" minlength="12" maxlength="128" /></label><button type="submit" :disabled="busy">创建账号</button></form>
        <ul class="accounts"><li v-for="user in accounts" :key="user.id"><span>{{ user.username }} · {{ user.isAdmin ? '管理员' : '普通账号' }} · {{ user.enabled ? '已启用' : '已禁用' }}</span><button v-if="!user.isAdmin" type="button" :disabled="busy" @click="toggle(user)">{{ user.enabled ? '禁用' : '启用' }} {{ user.username }}</button><button type="button" :disabled="busy" @click="resetId = user.id">重置 {{ user.username }} 的密码</button></li></ul>
        <form v-if="resetId" @submit.prevent="reset"><h3>重置选定账号密码</h3><label>新密码<input v-model="resetPassword" type="password" required minlength="12" maxlength="128" autocomplete="new-password" /></label><div><button type="button" @click="resetId = ''; resetPassword = ''">取消</button><button type="submit" :disabled="busy">重置并撤销旧会话</button></div></form>
      </template>
    </template>
  </section>
</template>
<style scoped>
.account-panel { display:grid; gap:12px; }form { display:grid; gap:8px; max-width:420px; padding:8px; border:1px solid var(--color-border); border-radius:4px; }.accounts { padding-left:20px; }.accounts li { display:flex; align-items:center; flex-wrap:wrap; gap:8px; margin:8px 0; }
</style>
