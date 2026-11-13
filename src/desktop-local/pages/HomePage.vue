<script setup lang="ts">
import { computed, nextTick, onActivated, onDeactivated, onMounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRouter } from 'vue-router'
import { useDesktopStore } from '@/stores/desktop'
import { validateConnectionTarget, type ConnectionProfile } from '@/features/desktop/shell/localProfiles'
import { desktopMessageBox } from '@/features/desktop/shell/desktopDialogs'
import ConnectionEntryCard from '@/features/desktop/shell/ConnectionEntryCard.vue'
import DesktopIcon from '@/features/desktop/shell/DesktopIcon.vue'
import LocalAccountPanel from '@/desktop-local/pages/LocalAccountPanel.vue'
import { localWebSession } from '@/desktop-local/session'

const store = useDesktopStore()
const router = useRouter()
const page = ref<HTMLElement | null>(null)
const active = ref(true)
const busy = ref(false)
const saving = ref(false)
const cancelling = ref(false)
const error = ref('')
const notice = ref('')
const query = ref('')
const submitted = ref(false)
const accountOpen = ref(false)
interface Draft { id?: string; name: string; host: string; port: string | number; username: string; rememberHostKey: boolean; destination: 'local' | 'account' }
const draft = ref<Draft | null>(null)
let version = 0
let loginRequested = false
let navigating = false
let pending: Promise<unknown> | null = null
const attempt = computed(() => store.activeAttempt)
const connecting = computed(() => Boolean(attempt.value && !['failed', 'cancelled', 'expired', 'connected'].includes(attempt.value.state)))
const unavailable = computed(() => busy.value || store.initializing || connecting.value || !localWebSession.login.value)
const cards = computed(() => {
  const items = store.profiles.filter(p => p.id === draft.value?.id || `${p.label} ${p.host} ${p.username}`.toLowerCase().includes(query.value.trim().toLowerCase()))
  return draft.value && !draft.value.id ? [null, ...items] : items
})
const missingHost = computed(() => submitted.value && !draft.value?.host.trim())
const missingUser = computed(() => submitted.value && !draft.value?.username.trim())
function focus(selector: string) { void nextTick(() => { if (active.value) page.value?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true }) }) }
async function run(action: () => Promise<unknown>) {
  if (busy.value) return
  const identity = store.configurationIdentity
  busy.value = true; error.value = ''; notice.value = ''
  try { pending = action(); await pending } catch (err) { if (identity === store.configurationIdentity) error.value = err instanceof Error ? err.message : '操作失败，请重试' }
  finally { pending = null; busy.value = false }
}
async function load() { await store.loadConnectionProfiles().catch(() => {}) }
onMounted(() => { void load(); focus('#connections-title') })
onActivated(() => { active.value = true; void load() })
onDeactivated(() => { active.value = false; loginRequested = false })
function edit(profile?: ConnectionProfile) {
  if (draft.value) return
  version++; submitted.value = false; error.value = ''; notice.value = ''
  draft.value = { id: profile?.id, name: profile?.label || '', host: profile?.host || '', port: profile?.port ?? 22, username: profile?.username || '',
    rememberHostKey: profile?.rememberHostKey ?? true, destination: profile?.source === 'local-account' ? 'account' : 'local' }
  focus('#entry-name')
}
function cancelEdit() { const id = draft.value?.id; version++; draft.value = null; submitted.value = false; focus(id ? `[data-login-id="${CSS.escape(id)}"]` : '#add-connection') }
async function save(destination: 'local' | 'account') {
  if (!draft.value || saving.value) return
  submitted.value = true
  if (missingHost.value || missingUser.value) { focus(missingHost.value ? '#entry-host' : '#entry-user'); return }
  const value = { ...draft.value }; const identity = store.configurationIdentity; const revision = version
  saving.value = true; error.value = ''
  try {
    const saved = await store.saveConnectionProfile({ ...value, profileId: value.id, destination })
    if (identity !== store.configurationIdentity || revision !== version) return
    draft.value = null; query.value = ''; submitted.value = false; version++
    notice.value = destination === 'local' && !store.browserProfilesPersistent ? '浏览器存储不可用，入口仅保留在当前页面；刷新或关闭后会丢失，不含密码。' : `已保存到${destination === 'local' ? '此浏览器' : '本地账号'}，不含密码。`
    if (saved) focus(`[data-login-id="${CSS.escape(saved.id)}"]`)
  } catch (err) { if (identity === store.configurationIdentity && revision === version) error.value = err instanceof Error ? err.message : '保存失败，输入仍保留' }
  finally { if (identity === store.configurationIdentity) saving.value = false }
}
async function remove(profile: ConnectionProfile) {
  const identity = store.configurationIdentity
  try { await desktopMessageBox.confirm(`删除“${profile.label}”？只删除此入口，不删除主机信任或关闭SSH。`, '删除连接入口', { closeOnClickModal: false }) } catch { return }
  if (identity === store.configurationIdentity) await run(() => store.removeProfile(profile.id))
}
async function login(profile: ConnectionProfile) {
  if (unavailable.value || draft.value) return
  const identity = store.configurationIdentity
  loginRequested = true
  await run(async () => {
    const target = validateConnectionTarget(profile)
    await store.ensureConnectionManagerInitialized()
    if (!loginRequested || identity !== store.configurationIdentity) return
    await store.beginConnectionAttempt({ ...target, profileId: profile.id, rememberHostKey: profile.rememberHostKey })
  })
  if (error.value) loginRequested = false
}
async function cancelLogin() {
  loginRequested = false
  await store.cancelPendingConnectionAttempt()
  await pending?.catch(() => {})
  await store.cancelPendingConnectionAttempt()
}
async function cancel() {
  if (cancelling.value) return
  cancelling.value = true
  try { await cancelLogin() } catch (err) { error.value = err instanceof Error ? err.message : '无法取消连接' }
  finally { cancelling.value = false }
}
async function enter() {
  if (navigating) return
  navigating = true
  try { if (await router.push({ name: 'desktop-session' })) error.value = '未能进入桌面，请重试或取消连接' }
  finally { navigating = false }
}
watch(() => [busy.value, attempt.value?.state], () => {
  if (active.value && !busy.value && loginRequested && attempt.value?.state === 'awaiting-password') void enter()
  if (active.value && attempt.value?.state === 'awaiting-host-confirmation') focus('#server-check-title')
})
async function resetTrust() {
  const target = attempt.value?.target
  if (!target) return
  await run(async () => {
    await store.refreshProfilesAndHostKeys()
    const records = store.hostKeys.filter(key => key.host === target.host && key.port === target.port).map(key => ({ ...key }))
    try { await desktopMessageBox.confirm('请先通过可信渠道核实指纹变化。清除将关闭此本地账号下相同地址和端口的全部连接，之后需重新核验，不会自动信任。', '清除旧服务器身份', { closeOnClickModal: false }) } catch { return }
    if (await store.resetHostTrust(records, target)) notice.value = '旧身份已清除，请重新去登录并核验。'
  })
}
onBeforeRouteLeave(async to => {
  if (to.name === 'desktop-session' && store.canEnterDesktopSession) { loginRequested = false; return true }
  try { await cancelLogin(); return true } catch (err) { error.value = err instanceof Error ? err.message : '无法取消连接'; return false }
})
watch(() => store.configurationIdentity, () => { version++; draft.value = null; submitted.value = false; saving.value = false; query.value = ''; loginRequested = false }, { flush: 'sync' })
</script>
<template>
  <main ref="page" class="local-home local-controls" :aria-busy="busy || store.initializing">
    <section class="security-summary" aria-labelledby="local-security-title">
      <h2 id="local-security-title"><DesktopIcon name="shield" :size="16" />安全说明</h2>
      <p>局域网 HTTP 未加密，账号密码、SSH 密码、会话及文件可能被窃听或篡改，请仅在你信任的网络使用。</p>
      <p>SSH 由运行本地程序的主机发起，不是当前访问网页的设备。SSH 密码不持久保存，本地账号密码与 SSH 密码相互独立。</p>
      <details><summary>保存与浏览器能力</summary><p>此浏览器仅保存非秘密连接参数，按本地实例和账号分区；本地账号保存的入口与主机信任可在同账号设备共享，不与网站或扩展身份共享。勾选“记住服务器身份”只在 SSH 登录成功后新增信任，关闭不会删除已有记录。</p><p>HTTP 下菜单剪贴板可能不可用，请使用原生复制/粘贴和键盘入口；上传、文件和系统操作仍保留。页面刷新、冻结或程序退出会结束旧 SSH，不自动重放密码、输入或写操作。下载“已交给浏览器”不代表已经保存到磁盘。</p></details>
    </section>
    <p v-if="error" id="home-error" class="feedback danger" role="alert">{{ error }}</p>
    <p v-if="notice" class="feedback" role="status">{{ notice }}</p>
    <p v-if="!store.browserProfilesPersistent" class="feedback" role="status">浏览器存储不可用，“此浏览器”入口仅在当前页面可用，刷新或关闭后会丢失。可显式保存到本地账号。</p>
    <div v-if="store.identityError || !localWebSession.login.value" class="feedback danger" role="alert"><p>{{ store.identityError || localWebSession.notice.value }}</p><RouterLink v-if="!localWebSession.login.value" :to="{ name: 'local-login' }">重新登录本地账号</RouterLink><button v-else type="button" @click="run(() => store.restartDesktopSession())">结束旧桌面并重新准备</button></div>
    <div class="section-heading"><h2 id="connections-title" tabindex="-1">连接入口 <span>{{ store.profiles.length }}</span></h2><div class="heading-actions"><RouterLink v-if="store.windows.length || store.isConnected" :to="{ name: 'desktop-session' }">返回当前桌面</RouterLink><button id="add-connection" class="primary" type="button" :disabled="!!draft || !localWebSession.login.value" @click="edit()"><DesktopIcon name="plus" :size="16" />添加连接</button><button type="button" :aria-expanded="accountOpen" aria-controls="local-account-panel" @click="accountOpen = !accountOpen">本地账号</button></div></div>
    <LocalAccountPanel v-if="accountOpen" id="local-account-panel" />
    <label v-if="store.profiles.length" class="search-field">查找连接<input v-model="query" type="search" placeholder="名称、地址或用户名" /></label>
    <p v-if="store.profilesLoading" role="status">正在载入本地账号连接…</p>
    <div v-if="store.profilesError" class="feedback danger" role="alert"><p>本地账号连接未载入：{{ store.profilesError }}。此浏览器入口仍可查看。</p><button type="button" @click="load">重试载入</button></div>
    <section v-if="connecting && attempt" class="server-check feedback" aria-labelledby="server-check-title">
      <h2 id="server-check-title" tabindex="-1">{{ attempt.state === 'awaiting-host-confirmation' ? '确认服务器身份' : '正在准备 SSH 登录' }}</h2><p>{{ attempt.target.username }}@{{ attempt.target.host }}:{{ attempt.target.port }}</p>
      <template v-if="attempt.state === 'awaiting-host-confirmation' && attempt.hostKey"><p>请通过可信渠道核对指纹后继续。</p><strong>{{ attempt.hostKey.algorithm }}</strong><code>{{ attempt.hostKey.fingerprint }}</code><button class="primary" type="button" :disabled="busy" @click="run(() => store.submitHostKeyDecision(true))">确认并去登录</button></template>
      <button v-else-if="attempt.state === 'awaiting-password'" type="button" @click="enter">进入桌面登录</button><p v-else role="status">正在核验，请稍候…</p><button type="button" :disabled="cancelling" @click="cancel">{{ cancelling ? '正在取消…' : '取消连接' }}</button>
    </section>
    <div v-if="attempt?.error" class="feedback danger" role="alert"><h2>无法进入 SSH 登录</h2><p>{{ attempt.error.message }}</p><template v-if="attempt.error.code === 'HOST_KEY_CHANGED'"><p>请先通过可信渠道核实变化。</p><code>{{ attempt.hostKey?.fingerprint }}</code><p>原指纹</p><code>{{ attempt.hostKey?.knownFingerprint }}</code><button type="button" :disabled="unavailable" @click="resetTrust">清除旧记录并重新核验</button></template></div>
    <p v-if="!cards.length && !store.profilesLoading" class="empty-state">{{ query ? '没有匹配的连接入口。' : '还没有连接入口，添加一个即可开始。' }}</p>
    <ul class="connection-grid">
      <li v-for="profile in cards" :key="profile?.id || 'new-entry'" class="connection-card">
        <form v-if="draft && (!profile || profile.id === draft.id)" class="profile-form" novalidate :aria-describedby="error ? 'home-error' : 'save-help'" @submit.prevent="save(draft.destination)">
          <h3>{{ draft.id ? '编辑连接' : '添加连接' }}</h3>
          <label>连接名称（选填）<input id="entry-name" v-model="draft.name" maxlength="80" placeholder="留空使用 用户名@主机地址" /></label>
          <label>主机地址（必填）<input id="entry-host" v-model="draft.host" required autocomplete="hostname" autocapitalize="none" :spellcheck="false" :aria-invalid="missingHost || undefined" :aria-describedby="missingHost ? 'entry-host-error' : undefined" /><span v-if="missingHost" id="entry-host-error" class="field-error">请填写主机地址</span></label>
          <div class="form-grid"><label>端口<input v-model="draft.port" type="number" inputmode="numeric" /></label><label>SSH 用户名（必填）<input id="entry-user" v-model="draft.username" required autocomplete="off" autocapitalize="none" :spellcheck="false" :aria-invalid="missingUser || undefined" :aria-describedby="missingUser ? 'entry-user-error' : undefined" /><span v-if="missingUser" id="entry-user-error" class="field-error">请填写 SSH 用户名</span></label></div>
          <label class="checkbox-label"><input v-model="draft.rememberHostKey" type="checkbox" />记住服务器身份</label><p>SSH 登录成功后才记到本地账号，与入口保存位置无关；已有记录始终核验。</p>
          <p id="save-help">保存不含密码、不会连接服务器。此浏览器仅存于当前浏览器；本地账号可在同账号设备读取，不会自动上传。</p><p v-if="draft.id">原位置更新，另一位置另存一份，不删除原入口。</p>
          <div class="form-actions"><button type="button" @click="cancelEdit">取消</button><button :class="{ primary: draft.destination === 'local' }" :type="draft.destination === 'local' ? 'submit' : 'button'" :disabled="saving" @click.prevent="save('local')"><DesktopIcon name="save" :size="14" />此浏览器</button><button :class="{ primary: draft.destination === 'account' }" :type="draft.destination === 'account' ? 'submit' : 'button'" :disabled="saving || !store.canSaveAccountProfiles" @click.prevent="save('account')"><DesktopIcon name="save" :size="14" />本地账号</button></div>
        </form>
        <ConnectionEntryCard v-else-if="profile" :profile="profile" :disabled="!!draft" :login-disabled="unavailable" browser-label="此浏览器" account-label="本地账号" @edit="edit(profile)" @remove="remove(profile)" @login="login(profile)" />
      </li>
    </ul>
  </main>
</template>
<style scoped>
.local-home { padding:12px; font-size:12px; line-height:1.6; }.security-summary,.connection-card { border:1px solid var(--color-border); border-radius:4px; background:var(--color-surface); min-width:0; }.security-summary { padding:8px; background:var(--color-background-soft); margin-bottom:12px; }.security-summary h2 { display:flex; gap:4px; align-items:center; }.security-summary p { margin:4px 0; }.section-heading,.heading-actions,.form-actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }.section-heading { margin:12px 0 8px; }.heading-actions { margin-left:auto; }.connection-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(100%,280px),1fr)); gap:8px; list-style:none; padding:0; margin:8px 0; align-items:start; }.profile-form { padding:8px; display:grid; gap:8px; }.profile-form p { color:var(--color-text-muted); }.form-grid { display:grid; grid-template-columns:minmax(64px,1fr) minmax(0,2fr); gap:8px; }.form-actions { justify-content:flex-end; }.search-field { max-width:360px; }.empty-state { border:1px dashed var(--color-border); text-align:center; padding:16px; }.server-check button { margin:8px 8px 0 0; }code { display:block; overflow-wrap:anywhere; margin:8px 0; }
</style>
