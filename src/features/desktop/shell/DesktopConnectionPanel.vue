<script setup lang="ts">
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRouter } from 'vue-router'
import { useDesktopStore } from '@/stores/desktop'
import { validateConnectionTarget } from './localProfiles'
import { desktopMessageBox } from './desktopDialogs'
import DesktopIcon from './DesktopIcon.vue'

const store = useDesktopStore()
const router = useRouter()
const password = ref('')
const host = ref('')
const port = ref<number | string>(22)
const username = ref('')
const showPassword = ref(false)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const passwordInput = ref<HTMLInputElement | null>(null)
const attempt = computed(() => store.activeAttempt)
let pendingPassword = ''
let attemptId = ''
let confirmedAttemptId = ''
let submission = 0
let authenticating = false
const confirming = ref(false)
function clearSecrets() { password.value = ''; pendingPassword = ''; showPassword.value = false }
let active = true
function loadDraft() {
  const draft = store.loginDraft
  if (!draft) return
  host.value = draft.host; port.value = draft.port; username.value = draft.username
  error.value = ''; notice.value = ''; clearSecrets()
  void nextTick(() => { if (active) passwordInput.value?.focus() })
}
onMounted(loadDraft)
onActivated(() => { active = true; loadDraft() })
onDeactivated(() => { active = false; clearSecrets() })
onBeforeUnmount(clearSecrets)
onBeforeRouteLeave(() => { submission++; clearSecrets() })
watch(() => store.loginDraft, loadDraft)
watch(() => [attempt.value?.attemptId, attempt.value?.state, store.identityError] as const, async ([id, state, identityError]) => {
  if (id && id === attemptId && state === 'connected') { clearSecrets(); store.clearLoginDraft(); return }
  if (identityError || (id === attemptId && ['failed', 'expired', 'cancelled'].includes(state || ''))) { clearSecrets(); busy.value = false; return }
  if (active && id && id === attemptId && state === 'awaiting-host-confirmation' && attempt.value?.hostKey) {
    void confirmServer()
    return
  }
  if (!active || !id || id !== attemptId || state !== 'awaiting-password' || !pendingPassword || authenticating) return
  authenticating = true
  const secret = pendingPassword
  pendingPassword = ''
  try { await store.submitAttemptPassword(secret) }
  catch (err) { error.value = err instanceof Error ? err.message : '登录失败，请重试'; clearSecrets() }
  finally { authenticating = false; busy.value = false }
})
async function authenticate() {
  if (busy.value || !password.value || !store.loginDraft) return
  let target: ReturnType<typeof validateConnectionTarget>
  try { target = validateConnectionTarget({ host: host.value, port: port.value, username: username.value }) }
  catch (err) { error.value = err instanceof Error ? err.message : '连接参数无效'; return }
  const draft = store.loginDraft
  const matches = target.host === draft.host.trim().toLowerCase() && target.port === Number(draft.port) && target.username === draft.username.trim()
  pendingPassword = password.value; password.value = ''; showPassword.value = false
  busy.value = true; error.value = ''; notice.value = ''; attemptId = ''; confirmedAttemptId = ''
  const current = ++submission
  try {
    const result = await store.startLoginAttempt({ ...target, rememberHostKey: draft.rememberHostKey, ...(matches ? { profileId: draft.profileId } : {}) })
    if (current !== submission) return
    if (!result) { clearSecrets(); busy.value = false; return }
    attemptId = result.attemptId
    // The event may have arrived before the create response.
    const state = store.activeAttempt?.attemptId === result.attemptId ? store.activeAttempt.state : result.state
    if (state === 'awaiting-host-confirmation' && attempt.value?.hostKey) {
      await confirmServer()
    } else if (state === 'awaiting-password' && pendingPassword && !authenticating) {
      authenticating = true
      const secret = pendingPassword; pendingPassword = ''
      try { await store.submitAttemptPassword(secret) } finally { authenticating = false; busy.value = false }
    } else if (state === 'connected') { clearSecrets(); store.clearLoginDraft() }
    else if (['failed', 'expired', 'cancelled'].includes(state)) { clearSecrets(); busy.value = false }
  } catch (err) { if (current === submission) { error.value = err instanceof Error ? err.message : '登录失败，请重试'; clearSecrets(); busy.value = false } }
}
async function confirmServer() {
  const current = attempt.value
  if (!active || confirming.value || !current || current.attemptId !== attemptId || confirmedAttemptId === current.attemptId || current.state !== 'awaiting-host-confirmation' || !current.hostKey) return
  confirming.value = true
  confirmedAttemptId = current.attemptId
  const currentSubmission = submission
  const target = current.target
  const hostKey = current.hostKey
  try {
    try {
      await desktopMessageBox.confirm(
        `首次连接 ${target.username}@${target.host}:${target.port}，请通过可信渠道核对服务器密钥指纹：\n算法：${hostKey.algorithm}\n指纹：${hostKey.fingerprint}`,
        '确认服务器身份',
        { confirmButtonText: '信任并继续登录', cancelButtonText: '取消', closeOnClickModal: false }
      )
    } catch {
      if (currentSubmission === submission) {
        clearSecrets()
        try { await store.submitHostKeyDecision(false) }
        catch (err) { error.value = err instanceof Error ? err.message : '取消连接失败，请重试' }
        finally { busy.value = false }
      }
      return
    }
    if (!active || currentSubmission !== submission || attempt.value?.attemptId !== current.attemptId || attempt.value?.state !== 'awaiting-host-confirmation') return
    await store.submitHostKeyDecision(true)
  } catch (err) {
    if (currentSubmission === submission) { error.value = err instanceof Error ? err.message : '身份确认失败'; clearSecrets(); busy.value = false }
  } finally { confirming.value = false }
}
async function resetServerIdentity() {
  const target = attempt.value?.target
  if (!target || busy.value) return
  try {
    await store.refreshProfilesAndHostKeys()
    const records = store.hostKeys.filter(key => key.host === target.host && key.port === target.port).map(key => ({ ...key }))
    try { await desktopMessageBox.confirm(`请先通过可信渠道核实变化。清除将关闭本身份下 ${target.host}:${target.port} 的全部活动连接并取消在途尝试，之后需重新核验。`, '清除旧服务器身份', { closeOnClickModal: false }) } catch { return }
    if (await store.resetHostTrust(records, target)) { notice.value = '旧身份记录已清除，请重新输入密码并登录。'; error.value = '' }
  } catch (err) { error.value = err instanceof Error ? err.message : '清除身份失败' }
}
async function returnToConfiguration() {
  clearSecrets()
  try {
    const failure = await router.push({ name: 'desktop' })
    if (failure) error.value = '未能返回配置，请检查连接状态后重试。'
    else store.clearLoginDraft()
  }
  catch (err) { error.value = err instanceof Error ? err.message : '无法返回配置，请重试' }
}
</script>

<template>
  <section class="desktop-login" aria-labelledby="desktop-login-title" :aria-busy="busy">
    <DesktopIcon name="monitor" :size="48" />
    <h1 id="desktop-login-title">{{ store.loginDraft?.label || '登录服务器' }}</h1>
    <p v-if="error || store.identityError || (attempt?.error && !notice)" id="ssh-login-error" class="login-error" role="alert">{{ error || store.identityError || attempt?.error?.message }}</p>
    <p v-if="notice" role="status">{{ notice }}</p>
    <form class="password-form" autocapitalize="off" :spellcheck="false" @submit.prevent="authenticate">
      <label for="ssh-host">主机地址</label><input id="ssh-host" v-model="host" autocomplete="hostname" required :disabled="busy" />
      <label for="ssh-port">端口</label><input id="ssh-port" v-model.number="port" type="number" inputmode="numeric" min="1" max="65535" required :disabled="busy" />
      <label for="ssh-user">SSH 用户名</label><input id="ssh-user" v-model="username" autocomplete="username" required :disabled="busy" />
      <label for="ssh-password">SSH 密码</label>
      <div class="password-control"><input id="ssh-password" ref="passwordInput" v-model="password" :type="showPassword ? 'text' : 'password'" autocomplete="current-password" required :disabled="busy" :aria-describedby="error ? 'ssh-login-error' : undefined" /><button type="button" :aria-label="showPassword ? '隐藏密码' : '显示密码'" :aria-pressed="showPassword" :disabled="busy" @click="showPassword = !showPassword">{{ showPassword ? '隐藏' : '显示' }}</button></div>
      <button class="login-primary" type="submit" :disabled="busy || !password">登录</button>
    </form>
    <section v-if="attempt?.error?.code === 'HOST_KEY_CHANGED' && !notice" class="login-error"><p>请通过可信渠道核实服务器身份变化。</p><p v-if="attempt.hostKey">当前指纹：<code>{{ attempt.hostKey.fingerprint }}</code></p><p v-if="attempt.hostKey?.knownFingerprint">原指纹：<code>{{ attempt.hostKey.knownFingerprint }}</code></p><button type="button" :disabled="busy" @click="resetServerIdentity">清除旧记录并重新核验</button></section>
    <p v-if="busy" role="status">{{ attempt?.state === 'awaiting-host-confirmation' ? '请确认服务器密钥…' : '正在连接或登录…' }}</p>
    <button class="return-configuration" type="button" @click="returnToConfiguration">{{ busy ? '取消并返回配置' : '返回配置' }}</button>
  </section>
</template>

<style scoped>
.desktop-login { position:absolute; inset:var(--desktop-top,0) 0 var(--desktop-bottom,56px); display:flex; flex-direction:column; align-items:center; justify-content:center; gap:16px; overflow-y:auto; padding:32px 24px; color:var(--color-text); }
.desktop-login>svg { flex:none; color:var(--color-accent); }h1 { font-size:24px; line-height:1.4; color:var(--color-heading); text-align:center; overflow-wrap:anywhere; }
.login-target { margin:0; text-align:center; font-size:15px; max-width:100%; }.login-target>div { display:flex; flex-wrap:wrap; justify-content:center; gap:8px; }dt { color:var(--color-text-muted); }dd { margin:0; overflow-wrap:anywhere; }
.password-form { width:min(340px,100%); display:grid; gap:12px; }.password-form>label { font-size:14px; }.password-control { display:flex; min-height:44px; border:1px solid var(--color-border-hover); border-radius:4px; background:var(--color-surface); }.password-control input { flex:1; min-width:0; width:100%; padding:10px 12px; border:0; background:transparent; color:var(--color-text); font:inherit; }.password-control button { flex:none; border:0; background:transparent; color:var(--color-accent); }
.password-form > input { min-height:44px; min-width:0; padding:10px 12px; border:1px solid var(--color-border-hover); border-radius:4px; background:var(--color-surface); color:var(--color-text); font:inherit; } code { display:block; overflow-wrap:anywhere; }
button { min-height:44px; padding:8px 12px; border:1px solid var(--color-border); border-radius:4px; background:var(--color-surface); color:var(--color-text); font:inherit; cursor:pointer; }button.login-primary { background:var(--color-accent); color:var(--color-on-accent); border-color:var(--color-accent); }button:disabled { cursor:not-allowed; background:var(--color-background-soft); color:var(--color-text-muted); }button.return-configuration { border-color:transparent; background:transparent; color:var(--color-accent); }.login-error { max-width:400px; padding:12px; border:1px solid var(--color-border-hover); background:var(--color-surface); border-radius:4px; overflow-wrap:anywhere; }
:is(input,button):focus-visible { outline:2px solid var(--color-accent); outline-offset:3px; }
.desktop-login { bottom:0; justify-content:safe center; overscroll-behavior:contain; padding-bottom:calc(24px + env(safe-area-inset-bottom)); }
.desktop-login > * { flex:none; max-width:100%; overflow-wrap:anywhere; }
.password-form { grid-template-columns:minmax(0,1fr); font-size:16px; }
@media(max-height:560px), (max-width:600px) {
  .desktop-login { gap:12px; padding-inline:16px; padding-top:16px; }
  .desktop-login>svg { width:32px; height:32px; }
  .password-form { gap:8px; }
}
</style>
