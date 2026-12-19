<script setup lang="ts">
import { computed, nextTick, onActivated, onDeactivated, onMounted, ref, watch, type ComponentPublicInstance } from 'vue'
import { onBeforeRouteLeave, useRouter } from 'vue-router'
import { useDesktopStore } from '@/stores/desktop'
import { parseLocalDirectAddress } from '@/api/localDirect'
import type { ConnectionProfile } from '@/features/desktop/shell/localProfiles'
import DesktopIcon from '@/features/desktop/shell/DesktopIcon.vue'
import ConnectionEntryCard from '@/features/desktop/shell/ConnectionEntryCard.vue'
import { desktopMessageBox } from '@/features/desktop/shell/desktopDialogs'

defineOptions({ name: 'DesktopConnections' })
const store = useDesktopStore()
const router = useRouter()
const active = ref(true)
const busy = ref(false)
const cancelling = ref(false)
const error = ref('')
const notice = ref('')
const query = ref('')
const editing = ref(false)
const cloudSaving = ref(false)
const submitted = ref(false)
let editorVersion = 0
const profileId = ref('')
const name = ref('')
const host = ref('')
const port = ref<number | string>(22)
const username = ref('')
const rememberHostKey = ref(true)
const defaultDestination = ref<'local' | 'account'>('local')
const page = ref<HTMLElement | null>(null)
const addButton = ref<HTMLButtonElement | null>(null)
const nameInput = ref<HTMLInputElement | null>(null)
const hostInput = ref<HTMLInputElement | null>(null)
const usernameInput = ref<HTMLInputElement | null>(null)
const entryTitle = ref<HTMLHeadingElement | null>(null)
const directAddress = ref(store.directAddressPreference || 'http://127.0.0.1:17865')
const directAccessKey = ref('')
const directSubmitted = ref(false)
const directAddressInput = ref<HTMLInputElement | null>(null)
const directKeyInput = ref<HTMLInputElement | null>(null)
let confirmedLanOrigin = ''
const loginRequested = ref(false)
function bindNameInput(element: Element | ComponentPublicInstance | null) { nameInput.value = element as HTMLInputElement | null }
function bindHostInput(element: Element | ComponentPublicInstance | null) { hostInput.value = element as HTMLInputElement | null }
function bindUsernameInput(element: Element | ComponentPublicInstance | null) { usernameInput.value = element as HTMLInputElement | null }
function bindDirectAddressInput(element: Element | ComponentPublicInstance | null) { directAddressInput.value = element as HTMLInputElement | null }
function bindDirectKeyInput(element: Element | ComponentPublicInstance | null) { directKeyInput.value = element as HTMLInputElement | null }
let pendingAction: Promise<unknown> | null = null
let navigating = false

const attempt = computed(() => store.activeAttempt)
const connecting = computed(() => !!attempt.value && !['failed', 'expired', 'cancelled', 'connected'].includes(attempt.value.state))
const unavailable = computed(() => busy.value || cancelling.value || store.initializing || connecting.value)
const directAddressError = computed(() => {
  if (!directSubmitted.value) return ''
  try { parseLocalDirectAddress(directAddress.value); return '' }
  catch (err) { return err instanceof Error ? err.message : '本地服务地址无效' }
})
const directKeyError = computed(() => {
  if (!directSubmitted.value) return ''
  const key = directAccessKey.value
  return !key || key.length > 512 || /[\s\x00-\x1f]/.test(key) ? '请填写本机生成的映射访问密钥，不是 SSH 密码' : ''
})
const directAddressUnapplied = computed(() => {
  if (!store.directAccess?.origin) return false
  try { return parseLocalDirectAddress(directAddress.value).origin !== store.directAccess.origin }
  catch { return directAddress.value.trim() !== store.directAccess.origin }
})
const directLanDraft = computed(() => {
  try { return parseLocalDirectAddress(directAddress.value).lan }
  catch { return false }
})
const missingHost = computed(() => submitted.value && !host.value.trim())
const missingUsername = computed(() => submitted.value && !username.value.trim())
const profiles = computed(() => store.profiles.filter(p => (editing.value && p.id === profileId.value) || `${p.label} ${p.host} ${p.username}`.toLowerCase().includes(query.value.trim().toLowerCase())))
const cards = computed(() => editing.value && !profileId.value ? [null, ...profiles.value] : profiles.value)
const duplicate = computed(() => store.profiles.some(p => p.id !== profileId.value && p.host === host.value.trim().toLowerCase() && p.port === port.value && p.username === username.value.trim()))

async function run(action: () => Promise<unknown>) {
  if (busy.value) return
  busy.value = true; error.value = ''; notice.value = ''
  try { pendingAction = action(); await pendingAction }
  catch (err) { error.value = err instanceof Error ? err.message : '操作失败，请重试' }
  finally { pendingAction = null; busy.value = false }
}
async function initialize() { await store.loadConnectionProfiles().catch(() => {}) }
function changeConnectionMethod(event: Event) {
  const select = event.target as HTMLSelectElement
  const method = select.value
  select.value = store.connectionMethod // Keep the old choice visible until its resources are closed.
  if (method === 'cloud' || method === 'local-extension' || method === 'local-direct') {
    directAccessKey.value = ''
    void run(() => store.switchConnectionMethod(method))
  }
}
function toggleDirectConnection(event: Event) {
  const checkbox = event.target as HTMLInputElement
  const next = checkbox.checked ? 'local-direct' : 'cloud'
  checkbox.checked = store.connectionMethod === 'local-direct' // Keep the old choice visible until its resources are closed.
  directAccessKey.value = ''
  void run(() => store.switchConnectionMethod(next))
}
async function submitDirectAdmission() {
  if (unavailable.value || store.directAccess?.state === 'checking') return
  directSubmitted.value = true
  if (directAddressError.value || directKeyError.value) {
    await nextTick()
    if (active.value) (directAddressError.value ? directAddressInput.value : directKeyInput.value)?.focus({ preventScroll: true })
    return
  }
  const addressSnapshot = directAddress.value
  const parsed = parseLocalDirectAddress(addressSnapshot)
  const keySnapshot = directAccessKey.value
  const identity = store.configurationIdentity
  directAccessKey.value = ''
  directSubmitted.value = false
  if (parsed.lan && confirmedLanOrigin !== parsed.origin) {
    try {
      await desktopMessageBox.confirm(`服务地址 ${parsed.origin} 属于局域网明文 HTTP。映射访问密钥、SSH 密码、终端会话与文件内容可能被局域网内其他设备窃听或篡改；网页代码仍可接触输入，这不是零知识方案。确定继续连接？`, '确认局域网明文连接', { closeOnClickModal: false, confirmButtonText: '了解风险并继续', cancelButtonText: '取消' })
    } catch { return }
    if (identity !== store.configurationIdentity || directAddress.value !== addressSnapshot || store.connectionMethod !== 'local-direct') {
      error.value = '确认期间服务地址或身份已变化，请重新填写访问密钥后再连接'
      return
    }
    confirmedLanOrigin = parsed.origin
  }
  await run(() => store.connectDirectService(parsed.origin, keySnapshot, () => identity === store.configurationIdentity && directAddress.value === addressSnapshot && store.connectionMethod === 'local-direct'))
}
async function cancelDirect() {
  directAccessKey.value = ''
  await store.cancelDirectAdmission()
}
async function disconnectDirect() {
  directAccessKey.value = ''
  await run(() => store.disconnectDirectService())
}
onMounted(() => { void initialize(); focusTitle() })
onDeactivated(() => { active.value = false; loginRequested.value = false })
onActivated(() => { if (!active.value) { active.value = true; void initialize(); focusTitle() } })
function focusTitle() { void nextTick(() => { if (active.value) entryTitle.value?.focus({ preventScroll: true }) }) }

function edit(profile?: ConnectionProfile) {
  if (editing.value) return
  editorVersion++; submitted.value = false
  profileId.value = profile?.id || ''; name.value = profile?.label || ''; host.value = profile?.host || ''
  port.value = profile?.port ?? 22; username.value = profile?.username || ''; editing.value = true
  rememberHostKey.value = profile?.rememberHostKey ?? true
  defaultDestination.value = profile?.source === 'account' ? 'account' : 'local'
  error.value = ''; notice.value = ''
  void nextTick(() => nameInput.value?.focus())
}
async function save(destination: 'local' | 'account') {
  if (destination === 'account' && (!store.canSaveCloudProfiles || cloudSaving.value)) return
  submitted.value = true
  if (missingHost.value || missingUsername.value) {
    await nextTick()
    if (active.value) (missingHost.value ? hostInput.value : usernameInput.value)?.focus({ preventScroll: true })
    return
  }
  const payload = { profileId: profileId.value || undefined, name: name.value, host: host.value, port: port.value, username: username.value, rememberHostKey: rememberHostKey.value, destination }
  const version = editorVersion
  const identity = store.configurationIdentity
  error.value = ''; notice.value = ''
  if (destination === 'account') cloudSaving.value = true
  try {
    const saved = await store.saveConnectionProfile(payload)
    if (identity !== store.configurationIdentity || version !== editorVersion) return
    if (saved) query.value = ''
    editing.value = false; editorVersion++; submitted.value = false
    notice.value = `连接入口已保存到${destination === 'local' ? '本地' : '云端'}，不含密码。点击“去登录”继续。`
    focusCard(saved?.id)
  } catch (err) {
    if (identity === store.configurationIdentity && version === editorVersion) error.value = err instanceof Error ? err.message : '保存失败，请重试'
  } finally { if (destination === 'account' && identity === store.configurationIdentity) cloudSaving.value = false }
}
function focusCard(id?: string) {
  void nextTick(() => {
    if (!active.value) return
    const buttons = page.value?.querySelectorAll?.<HTMLButtonElement>('button[data-login-id]')
    Array.from(buttons || []).find(button => button.dataset.loginId === id)?.focus({ preventScroll: true })
  })
}
function cancelEdit() {
  editorVersion++; submitted.value = false
  editing.value = false; error.value = ''
  if (profileId.value) focusCard(profileId.value)
  else void nextTick(() => { if (active.value) addButton.value?.focus({ preventScroll: true }) })
}
async function remove(profile: ConnectionProfile) {
  if (editing.value) return
  const identity = store.configurationIdentity
  try { await desktopMessageBox.confirm(`删除“${profile.label || profile.host}”？只删除此入口，不影响当前SSH连接或服务器身份记录。`, '删除连接入口', { closeOnClickModal: false }) }
  catch { return }
  if (identity !== store.configurationIdentity) return
  try {
    await store.removeProfile(profile.id)
    if (identity !== store.configurationIdentity) return
    if (profileId.value === profile.id) editing.value = false
    notice.value = '连接入口已删除。'
  } catch (err) { if (identity === store.configurationIdentity) error.value = err instanceof Error ? err.message : '删除失败，请重试' }
}
async function login(profile: ConnectionProfile) {
  if (unavailable.value || editing.value) return
  const current = store.profiles.find(p => p.id === profile.id)
  if (!current) { error.value = '连接入口已变化，请重新选择'; return }
  try { store.selectLoginProfile(current) }
  catch (err) { error.value = err instanceof Error ? err.message : '无法选择连接入口'; return }
  await enterSession()
}
async function cancelLogin() {
  loginRequested.value = false
  // Record cancellation before waiting: ready may win while the request settles.
  await store.cancelPendingConnectionAttempt()
  await pendingAction?.catch(() => {})
  await store.cancelPendingConnectionAttempt()
}
async function enterSession() {
  if (navigating || busy.value) return
  navigating = true
  try {
    const failure = await router.push({ name: 'desktop-session' })
    if (failure) error.value = '未能进入桌面，请重试或取消连接。'
  } catch (err) { error.value = err instanceof Error ? err.message : '无法进入桌面，请重试' }
  finally { navigating = false }
}
onBeforeRouteLeave(async (to) => {
  if (to.name === 'desktop-session' && store.canEnterDesktopSession) { loginRequested.value = false; return true }
  try { await cancelLogin(); return true }
  catch (err) { error.value = err instanceof Error ? err.message : '无法取消连接，请重试'; return false }
})
watch(() => store.configurationIdentity, () => {
  editorVersion++; editing.value = false; submitted.value = false; cloudSaving.value = false; directSubmitted.value = false
  profileId.value = ''; name.value = ''; host.value = ''; username.value = ''; port.value = 22; directAccessKey.value = ''; confirmedLanOrigin = ''
  query.value = ''; error.value = ''; notice.value = ''; loginRequested.value = false
}, { flush: 'sync' })
</script>

<template>
  <main ref="page" class="connections-page" :aria-busy="busy || store.initializing">
    <div class="connections-content">
      <section class="connection-summary" aria-labelledby="security-title">
        <h2 id="security-title"><DesktopIcon name="shield" :size="16" />安全说明</h2>
        <p class="security-summary">
          <template v-if="store.connectionMethod === 'local-direct'">SSH 由你连接的本地程序发起，终端与文件数据不经本站服务器中转。映射访问密钥仅用于本页准入，SSH 密码不持久保存；网页代码仍可接触输入，非零知识。</template>
          <template v-else-if="store.connectionMethod === 'local-extension'">SSH 由本机程序连接，终端与文件数据不经本站中转。SSH 密码不持久保存；云端连接配置仍按你的保存选择同步。</template>
          <template v-else>本站不存密码、<strong>不留存任何连接数据</strong>，连接由本站服务中转，服务只中转不保存；连接配置仅在你选择保存时留存。</template>
        </p>
        <details><summary>更多安全细节</summary>
          <p v-if="store.connectionMethod === 'local-direct'">网页通过 HTTP/WebSocket 直接连接本地程序的映射端口，由本地程序发起 SSH。映射访问密钥只用于换取当前页面内存令牌，随后清空；SSH 密码仅在本次会话内存中使用。若连接局域网 HTTP 地址，此段未加密，密钥、密码和内容可能被窃听或篡改。主机信任按所连映射独立保存，不与网站账号或扩展信任同步。</p>
          <p v-else-if="store.connectionMethod === 'local-extension'">网页通过扩展连接本机程序，由本机程序发起 SSH。网页、扩展与本机程序运行时仍可接触密码和会话数据，网站仍提供网页代码；这不是浏览器原生 TCP 或零知识方案。密码仅在本次会话内存中使用，不持久保存。主机信任按配对浏览器独立保存，不与网站账号信任同步；首次直连可能需要重新核对指纹。</p>
          <p v-else>连接由本站服务端发起并中转；浏览器到本站使用 HTTPS/WSS、本站到目标使用 SSH 加密，两段分别加密，不是浏览器直连目标的端到端 SSH。服务端运行时可接触认证及会话数据。密码仅在本次会话内存中使用，不写入持久存储或日志。</p>
          <p>主动保存的入口包含名称、地址、端口、用户名及身份记住偏好：本地仅保存在当前浏览器的访客或账号分区；云端保存在当前网站账号下。共享浏览器的其他使用者可能看到本地配置，登录网站不会自动上传本地入口。</p>
          <p>“记住服务器身份”独立于入口保存位置：开启后，SSH 登录成功才记住服务器指纹；本机直连按配对浏览器保存，服务器中转的账号记到云端、访客仅会话记住。关闭不删除已有身份记录，已有记录仍用于核验。文件任务保留必要的状态和清理元数据，不在本站持久保存文件正文、终端输出或编辑草稿。</p>
          <p>请仅连接你拥有合法权限的目标。连接方式决定使用本机或云服务器的网络可达范围，不自动创建隧道。本机通道失败不会自动切回服务器中转。已打开网页可在网站暂不可达时继续使用已加载的本地功能，不保证完整离线打开网站。扩展重载、页面冻结或程序退出会结束旧 SSH，需重新登录，不自动重放密码或输入。切换网络前须准备独立救援通道。</p>
        </details>
      </section>
      <section class="transport-selection" aria-labelledby="transport-title">
        <div class="transport-row">
          <label id="transport-title" for="desktop-transport">连接方式</label>
          <select id="desktop-transport" :value="store.connectionMethod" :disabled="unavailable || store.closePending" aria-describedby="transport-help" @change="changeConnectionMethod">
            <option value="cloud">服务器中转</option><option value="local-direct">本地连接（无需插件）</option><option value="local-extension">本机直连（需扩展）</option>
          </select>
          <label class="remember-field direct-toggle" for="desktop-direct-toggle">
            <input id="desktop-direct-toggle" type="checkbox" :checked="store.connectionMethod === 'local-direct'" :disabled="unavailable || store.closePending" aria-describedby="transport-help" @change="toggleDirectConnection" />本地连接（无需插件）
          </label>
        </div>
        <p id="transport-help">连接方式决定谁发起 SSH，与入口的本地/云端保存位置无关。</p>
        <template v-if="store.connectionMethod === 'local-direct'">
          <form class="direct-admission-form" novalidate aria-describedby="direct-status-note" @submit.prevent="submitDirectAdmission">
            <div class="form-grid">
              <label for="direct-service-address">本地服务地址<input id="direct-service-address" :ref="bindDirectAddressInput" v-model="directAddress" autocomplete="off" autocapitalize="none" :spellcheck="false" placeholder="http://127.0.0.1:17865" :aria-invalid="Boolean(directAddressError) || undefined" :aria-describedby="directAddressError ? 'direct-address-error' : 'direct-address-help'" /><span v-if="directAddressError" id="direct-address-error" class="field-error" role="alert">{{ directAddressError }}</span></label>
              <label for="direct-access-key">访问密钥<input id="direct-access-key" :ref="bindDirectKeyInput" v-model="directAccessKey" type="password" autocomplete="off" autocapitalize="none" :spellcheck="false" placeholder="仅当前页面内存持有，非 SSH 密码" :aria-invalid="Boolean(directKeyError) || undefined" :aria-describedby="directKeyError ? 'direct-key-error' : 'direct-key-help'" /><span v-if="directKeyError" id="direct-key-error" class="field-error" role="alert">{{ directKeyError }}</span></label>
            </div>
            <p id="direct-address-help">仅支持 http://localhost:端口 或回环/RFC1918 局域网 IPv4:端口（1024–65535），不含路径。<span v-if="directAddressUnapplied">（地址已修改，尚未应用）</span></p>
            <p id="direct-key-help">从运行本地程序设备的映射设置复制访问密钥；此密钥仅用于本页准入，连接或取消后清空，不等于 SSH 密码。</p>
            <p v-if="directLanDraft" class="lan-warning" role="status">局域网 HTTP 未加密：映射访问密钥、SSH 密码、终端会话和文件内容可能被局域网内窃听或篡改；连接前需确认风险。</p>
            <p id="direct-status-note" role="status" aria-live="polite">{{ store.directAccess?.message }}</p>
            <p v-if="store.directAccess?.summary" class="direct-summary">已准入映射：{{ store.directAccess.summary.mapping.name }} · 固定 SSH 目标 {{ store.directAccess.summary.mapping.target.host }}:{{ store.directAccess.summary.mapping.target.port }} · 监听入口 {{ store.directAccess.origin }}</p>
            <div class="form-actions">
              <button class="primary" type="submit" :disabled="unavailable || store.directAccess?.state === 'checking'">连接本地服务</button>
              <button v-if="store.directAccess?.state === 'checking'" type="button" @click="cancelDirect">取消准入</button>
              <button v-if="store.directAccess?.state === 'ready'" type="button" :disabled="unavailable" @click="disconnectDirect">断开本地服务</button>
            </div>
          </form>
        </template>
        <template v-else-if="store.connectionMethod === 'local-extension'">
          <p role="status" aria-live="polite">{{ store.localAccess.message }}</p>
          <button type="button" :disabled="unavailable || store.localAccess.state === 'checking'" @click="run(() => store.detectLocalConnection())">重新检测本机直连</button>
          <details><summary>准备扩展与本地程序</summary><p>使用 Windows 11 x64 与 Chrome 148+。解压并启动本地程序，在通知区域确认运行；在 chrome://extensions 加载已解压的扩展。从托盘选择“配对浏览器”，在扩展选项中粘贴配对码并确认端口，再回本页检测。网页不接收配对码。</p><p v-if="store.localAccess.hello">扩展 {{ store.localAccess.hello.extensionVersion }} · 本地程序 {{ store.localAccess.hello.runtime.version || '未就绪' }}</p></details>
        </template>
      </section>
      <p v-if="error" id="configuration-error" class="feedback" role="alert">{{ error }}</p>
      <p v-if="notice" class="feedback" role="status">{{ notice }}</p>
      <p v-if="store.sessionNotice" class="feedback" role="status">{{ store.sessionNotice }}</p>
      <div v-if="store.identityError" class="feedback" role="alert"><p>{{ store.identityError }}</p><button type="button" :disabled="busy" @click="run(() => store.restartDesktopSession())">重新初始化</button></div>
      <p v-if="store.profilesLoading" role="status">正在载入云端连接，不影响本地保存…</p>
      <div v-if="store.profilesError" class="feedback" role="alert"><p>云端连接载入失败：{{ store.profilesError }}；本地保存仍可使用。</p><button type="button" :disabled="store.profilesLoading" @click="initialize">重试载入云端</button></div>

      <section class="entry-section" aria-labelledby="connections-title">
        <div class="section-heading"><h2 id="connections-title" ref="entryTitle" tabindex="-1">连接入口 <span>{{ store.profiles.length }}</span></h2><span class="save-mode">{{ store.canSaveCloudProfiles ? '账号 · 可选本地或云端' : '访客 · 本地保存' }}</span><div class="heading-actions"><RouterLink v-if="!connecting && (store.isConnected || store.windows.length)" :to="{ name: 'desktop-session' }">返回当前桌面</RouterLink><button ref="addButton" class="primary" type="button" :disabled="editing" @click="edit()"><DesktopIcon name="plus" :size="16" />添加连接</button></div></div>
        <label v-if="store.profiles.length" class="search-field">查找连接<input v-model="query" type="search" placeholder="名称、地址或用户名" /></label>
        <p v-if="!cards.length" class="empty-state">{{ store.profiles.length ? '没有匹配的连接入口。' : '还没有连接入口，添加一个即可开始。' }}</p>
        <ul v-else class="connection-grid">
          <li v-for="profile in cards" :key="profile?.id || 'new-entry'" class="connection-card">
        <form v-if="editing && (!profile || profile.id === profileId)" class="profile-form" novalidate :aria-describedby="error ? 'configuration-error' : 'save-destination'" @submit.prevent="save(defaultDestination)">
          <h3>{{ profileId ? '编辑连接' : '添加连接' }}</h3>
          <fieldset><legend class="sr-only">连接参数</legend><div class="form-grid">
            <label class="full-field">连接名称（选填）<input :ref="bindNameInput" v-model="name" maxlength="80" placeholder="留空使用 用户名@主机地址" /></label>
            <label class="host-field">主机地址（必填）<input :ref="bindHostInput" v-model="host" autocomplete="hostname" autocapitalize="none" :spellcheck="false" placeholder="IP 地址或域名" required :aria-invalid="missingHost || undefined" :aria-describedby="missingHost ? 'host-error' : undefined" /><span v-if="missingHost" id="host-error" class="field-error" role="alert">请填写主机地址</span></label>
            <label>端口<input v-model.number="port" type="number" inputmode="numeric" /></label>
            <label>SSH 用户名（必填）<input :ref="bindUsernameInput" v-model="username" autocomplete="username" autocapitalize="none" :spellcheck="false" required :aria-invalid="missingUsername || undefined" :aria-describedby="missingUsername ? 'username-error' : undefined" /><span v-if="missingUsername" id="username-error" class="field-error" role="alert">请填写 SSH 用户名</span></label>
          </div><label class="remember-field"><input v-model="rememberHostKey" type="checkbox" aria-describedby="remember-help" />记住服务器身份</label></fieldset>
          <p id="remember-help">{{ store.connectionMethod === 'local-direct' ? '本地连接登录成功后，按所连映射在本地程序记住指纹，与网站账号和入口保存位置无关。' : store.connectionMethod === 'local-extension' ? '本机直连登录成功后，按配对浏览器在本机记住指纹，与网站账号和入口保存位置无关。' : store.canSaveCloudProfiles ? '勾选后，登录成功才记到账号云端，与入口保存在本地或云端无关。' : '访客仅在当前访客会话内记住，不永久保存指纹。' }}关闭仅停止新增身份记录；已有记录仍校验，冲突时可清除。</p>
          <p id="save-destination">地址和用户名必填；名称留空使用“用户名@主机地址”。保存不含密码、不会连接服务器，保存后点击“去登录”。</p><p v-if="profileId">保存到原位置会更新此入口，选择另一位置则另存一份，保留原入口。</p><p id="cloud-save-help">{{ store.canSaveCloudProfiles ? '本地仅保存在此浏览器；云端保存在当前网站账号下。' : '登录网站账号后才能保存到云端，不会自动上传本地入口。' }}</p><p v-if="duplicate">已有相同目标和用户名的入口，可以用不同名称区分。</p>
          <div class="form-actions"><button type="button" @click="cancelEdit">取消</button><button :class="{ primary: defaultDestination === 'local' }" :type="defaultDestination === 'local' ? 'submit' : 'button'" aria-label="保存到本地" @click.prevent="save('local')"><DesktopIcon name="save" :size="14" />本地</button><button :class="{ primary: defaultDestination === 'account' }" :type="defaultDestination === 'account' ? 'submit' : 'button'" :disabled="!store.canSaveCloudProfiles || cloudSaving" aria-label="保存到云端" aria-describedby="cloud-save-help" @click.prevent="save('account')"><DesktopIcon name="save" :size="14" />云端</button></div>
        </form>
            <template v-else-if="profile">
             <ConnectionEntryCard :profile="profile" :disabled="editing" :login-disabled="unavailable" @edit="edit(profile)" @remove="remove(profile)" @login="login(profile)" />
            </template>
          </li>
        </ul>
      </section>
    </div>
  </main>
</template>

<style scoped>
.connections-page { padding:12px; background:var(--color-background); color:var(--color-text); font-size:12px; line-height:1.6; }
.connections-content { min-width:0; container-type:inline-size; overflow-wrap:anywhere; }
.transport-selection { margin:8px 0; padding:8px; border:1px solid var(--color-border); border-radius:4px; background:var(--color-surface); }
.transport-row { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
.transport-selection>label { display:inline-block; margin-right:8px; }.transport-selection p { margin:4px 0; }
.direct-toggle { margin-top:0; }
.direct-admission-form { margin-top:8px; padding-top:8px; border-top:1px solid var(--color-border); }
.direct-summary { color:var(--color-text); font-weight:600; }
.lan-warning { padding:4px 8px; border:1px solid var(--color-state-warning-fg); border-radius:4px; background:var(--color-state-warning-bg); color:var(--color-state-warning-fg); }
.transport-selection select { min-height:32px; max-width:100%; padding:4px 8px; border:1px solid var(--color-border); border-radius:4px; background:var(--color-background); color:var(--color-text); font:inherit; }
.section-heading,.heading-actions,.card-heading,.card-actions,.form-actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
.heading-actions { margin-left:auto; }
h2 { font-size:14px; color:var(--color-heading); }h3 { font-size:13px; color:var(--color-heading); }
a,summary { color:var(--color-accent); }.save-mode,.card-heading>span,.section-heading h2>span { font-size:12px; color:var(--color-text-muted); }
.connection-summary { min-width:0; padding:4px 8px; background:var(--color-background-soft); border:1px solid var(--color-border); border-radius:4px; color:var(--color-text-secondary); }
.connection-summary h2 { display:flex; align-items:center; gap:4px; margin:4px 0; }.security-summary { margin:4px 0; color:var(--color-text); }
.security-summary strong { color:var(--color-accent); font-weight:600; }
.connection-summary details { width:100%; min-width:0; overflow-wrap:anywhere; }summary { cursor:pointer; padding:4px 0; }details p { margin:8px 0; }
.entry-section { margin-top:12px; }.section-heading { margin-bottom:8px; }
button { display:inline-flex; align-items:center; justify-content:center; gap:4px; min-height:28px; padding:4px 8px; border:1px solid var(--color-border); border-radius:4px; background:var(--color-surface); color:var(--color-text); font:inherit; cursor:pointer; }
button.primary { background:var(--color-accent); color:var(--color-on-accent); border-color:var(--color-accent); }button:disabled { cursor:not-allowed; background:var(--color-background-soft); color:var(--color-text-muted); border-color:var(--color-border); }
input { width:100%; min-width:0; min-height:32px; padding:4px 8px; border:1px solid var(--color-border); border-radius:4px; background:var(--color-background); color:var(--color-text); font:inherit; }
input[aria-invalid="true"] { border-color:var(--color-state-danger-fg); outline:1px solid var(--color-state-danger-fg); }.field-error { color:var(--color-state-danger-fg); font-size:12px; }
input::placeholder { color:var(--color-text-muted); }label { display:grid; gap:4px; }fieldset { border:0; padding:0; margin:8px 0; min-width:0; }.form-grid { display:grid; grid-template-columns:minmax(64px,1fr) minmax(0,2fr); gap:8px; }.host-field,.full-field { grid-column:1 / -1; }
.remember-field { display:flex; align-items:center; gap:8px; min-height:28px; margin-top:8px; }.remember-field input { width:16px; min-height:16px; height:16px; accent-color:var(--color-accent); flex:none; }
.profile-form { padding:8px; }.profile-form p { color:var(--color-text-muted); margin:4px 0; }.form-actions { justify-content:flex-end; margin-top:8px; }
.server-check,.feedback { padding:12px; border:1px solid var(--color-border); border-radius:4px; background:var(--color-surface); margin:8px 0; }
.server-check { border-color:var(--color-border-hover); }.server-check button { margin:8px 8px 0 0; }.feedback { overflow-wrap:anywhere; }
.search-field { max-width:360px; margin:8px 0; }.empty-state { padding:16px; text-align:center; border:1px dashed var(--color-border); border-radius:4px; color:var(--color-text-muted); }
.connection-grid { list-style:none; padding:0; margin:0; display:grid; grid-template-columns:repeat(auto-fill,minmax(min(100%,280px),1fr)); gap:8px; align-items:start; }.connection-card { border:1px solid var(--color-border); border-radius:4px; background:var(--color-surface); min-width:0; }
.card-heading { min-height:34px; padding:8px; background:var(--color-panel-header); border-bottom:1px solid var(--color-border); flex-wrap:nowrap; }.card-heading>svg { flex:none; }.card-heading h3 { flex:1; min-width:0; overflow-wrap:anywhere; }.card-heading>span { flex:none; }
dl { margin:8px; }dl>div { display:flex; gap:8px; margin:4px 0; }dt { flex:none; color:var(--color-text-muted); }dd { margin:0; overflow-wrap:anywhere; }.card-actions { padding:0 8px 8px; }.card-actions>.primary { margin-left:auto; }code { display:block; overflow-wrap:anywhere; margin:8px 0; font-size:12px; }
:is(button,input,select,a,summary):focus-visible { outline:2px solid var(--color-accent); outline-offset:3px; }.sr-only { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); }
@media (max-width:1024px), (pointer:coarse) {
  .connections-page, h3, input:not([type=checkbox]) { font-size:16px; }
  h2 { font-size:18px; }
  .save-mode, .card-heading>span, .section-heading h2>span, .field-error { font-size:14px; }
  button, input:not([type=checkbox]), .remember-field, summary { min-height:44px; }
}
@media(pointer:coarse) {
  .transport-selection select { min-height:44px; font-size:16px; }
  .heading-actions a { display:inline-flex; align-items:center; min-height:44px; }
}
@container (max-width:560px) {
  .form-grid { grid-template-columns:minmax(0,1fr); }
  .form-grid label { min-width:0; }
  .form-actions button { flex:1 1 auto; }
  .heading-actions { width:100%; justify-content:space-between; }
  input:not([type=checkbox]),.transport-selection select { font-size:16px; scroll-margin-block:16px; }
}
</style>
