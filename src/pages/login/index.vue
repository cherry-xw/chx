<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElButton, ElInput, ElMessage } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/input/style/css'
import 'element-plus/es/components/message/style/css'
import { aesEncrypt } from '@/utils/hashers'
import { useRoute, useRouter } from 'vue-router'
import { resetToken } from '@/api/middleware/token'
import { decode } from '@/utils/common'
import { useUserInfoStore } from '@/stores/counter'
import {
  buildPocketIdLoginUrl,
  requestCompletePocketIdRegistration,
  requestPasswordLogin,
  requestPasswordRegister,
  requestPocketIdConfig,
  requestPocketIdExchange,
  requestVerifyCode
} from '@/api/auth'

defineOptions({ name: 'loginView' })

const route = useRoute()
const router = useRouter()
const userStore = useUserInfoStore()

const isRegister = ref(false)
const username = ref('')
const displayName = ref('')
const password = ref('')
const inviteCode = ref('')
const loading = ref(false)
const oidcLoading = ref(false)
const submitting = computed(() => loading.value || oidcLoading.value)
const formError = ref('')
const bootstrapRequired = ref(false)

// 陌生 Pocket ID 首次登录待输入邀请码状态
const oidcPendingToken = ref('')
const oidcPendingName = ref('')

const isBootstrapChery = computed(
  () =>
    isRegister.value &&
    bootstrapRequired.value &&
    username.value.trim().toLowerCase() === 'chery'
)

function resolveReturnTo(rawFrom?: unknown): string {
  if (!rawFrom || typeof rawFrom !== 'string') return '/'
  const trimmed = rawFrom.trim()
  if (trimmed.startsWith('/')) {
    return trimmed
  }
  try {
    const decoded = decode(trimmed)
    return decoded.startsWith('/') ? decoded : '/'
  } catch {
    return '/'
  }
}

async function handleSubmit() {
  if (submitting.value) return
  formError.value = ''
  if (!username.value.trim() || !password.value) {
    formError.value = '用户名或密码不能为空'
    return
  }
  if (isRegister.value && !isBootstrapChery.value && !inviteCode.value.trim()) {
    formError.value = '请输入管理员（chery）生成的邀请码'
    return
  }
  loading.value = true
  try {
    const codeRes = await requestVerifyCode().sync
    const uname = aesEncrypt(username.value.trim(), codeRes.data.value)
    const pwd = aesEncrypt(password.value, codeRes.data.value)

    const res = isRegister.value
      ? await requestPasswordRegister({
          username: uname,
          password: pwd,
          verifyCodeKey: codeRes.data.key,
          name: displayName.value.trim() || undefined,
          inviteCode: inviteCode.value.trim() || undefined
        }).sync
      : await requestPasswordLogin({
          username: uname,
          password: pwd,
          verifyCodeKey: codeRes.data.key
        }).sync

    if (res.status && res.data) {
      resetToken(res.data)
      userStore.updateUserInfo(res.data.user)
      ElMessage.success(isRegister.value ? '注册并登录成功' : '登录成功')
      const from = resolveReturnTo(route.query.from)
      await router.replace({ path: from })
    } else {
      formError.value = res.msg || res.which || (isRegister.value ? '注册失败' : '登录失败')
    }
  } catch {
    formError.value = isRegister.value ? '注册失败，请稍后重试' : '登录失败，请稍后重试'
  } finally {
    loading.value = false
  }
}

async function handleOidcPendingActivate() {
  if (submitting.value) return
  formError.value = ''
  if (!inviteCode.value.trim()) {
    formError.value = '请输入管理员（chery）生成的邀请码'
    return
  }
  oidcLoading.value = true
  try {
    const res = await requestCompletePocketIdRegistration({
      pendingToken: oidcPendingToken.value,
      inviteCode: inviteCode.value.trim()
    }).sync
    if (res.status && res.data) {
      resetToken(res.data)
      userStore.updateUserInfo(res.data.user)
      ElMessage.success('Pocket ID 账号激活并登录成功')
      const target = res.data.returnTo || resolveReturnTo(route.query.from)
      await router.replace({ path: target })
    } else {
      formError.value = res.msg || '邀请码校验失败'
    }
  } catch {
    formError.value = '激活失败，请稍后重试'
  } finally {
    oidcLoading.value = false
  }
}

function cancelOidcPending() {
  formError.value = ''
  oidcPendingToken.value = ''
  oidcPendingName.value = ''
  inviteCode.value = ''
  const restQuery = { ...route.query }
  delete restQuery.oidcPending
  delete restQuery.oidcName
  void router.replace({ path: '/login', query: restQuery })
}

function toPocketIdLogin() {
  if (submitting.value) return
  oidcLoading.value = true
  const from = resolveReturnTo(route.query.from)
  window.location.href = buildPocketIdLoginUrl(from)
}

function restoreLogin(event: PageTransitionEvent) {
  if (event.persisted) oidcLoading.value = false
}
onBeforeUnmount(() => window.removeEventListener('pageshow', restoreLogin))

function toggleMode() {
  formError.value = ''
  isRegister.value = !isRegister.value
  if (isRegister.value && bootstrapRequired.value && !username.value) {
    username.value = 'chery'
  }
}

onMounted(async () => {
  window.addEventListener('pageshow', restoreLogin)
  try {
    const cfgRes = await requestPocketIdConfig().sync
    if (cfgRes.status && cfgRes.data) {
      bootstrapRequired.value = Boolean(cfgRes.data.bootstrapRequired)
    }
  } catch {
    // 忽略配置探测异常
  }

  const oidcError = route.query.oidcError
  if (oidcError && typeof oidcError === 'string') {
    ElMessage.error(oidcError)
    const restQuery = { ...route.query }
    delete restQuery.oidcError
    await router.replace({ path: '/login', query: restQuery })
    return
  }

  const pending = route.query.oidcPending
  if (pending && typeof pending === 'string') {
    oidcPendingToken.value = pending
    oidcPendingName.value = typeof route.query.oidcName === 'string' ? route.query.oidcName : ''
    return
  }

  const oidcCode = route.query.oidcCode
  if (oidcCode && typeof oidcCode === 'string') {
    oidcLoading.value = true
    try {
      const res = await requestPocketIdExchange(oidcCode).sync
      if (res.status && res.data) {
        resetToken(res.data)
        userStore.updateUserInfo(res.data.user)
        ElMessage.success('Pocket ID 登录成功')
        const target = res.data.returnTo || resolveReturnTo(route.query.from)
        await router.replace({ path: target })
      } else {
        ElMessage.error(res.msg || 'Pocket ID 登录失败')
      }
    } catch {
      ElMessage.error('Pocket ID 登录验证失败，请重试')
    } finally {
      oidcLoading.value = false
    }
  }
})
</script>

<template>
  <div class="login-container">
    <div v-if="oidcPendingToken" class="login-card">
      <div class="login-header">
        <h1 class="login-title">激活 Pocket ID 账号</h1>
        <p class="login-subtitle">
          欢迎 {{ oidcPendingName || '新用户' }}，首次登录本系统需验证管理员（chery）生成的邀请码
        </p>
      </div>

      <form class="login-form" @submit.prevent="handleOidcPendingActivate">
        <label for="activation-code">管理员邀请码</label>
        <el-input
          id="activation-code"
          v-model="inviteCode"
          placeholder="例如 CHX-XXXXXXXX"
          autocapitalize="off"
          :spellcheck="false"
          :readonly="submitting"
          enterkeyhint="go"
        />
        <p v-if="formError" class="form-error" role="alert">{{ formError }}</p>
        <el-button
          type="primary"
          class="submit-btn"
          :loading="oidcLoading"
          native-type="submit"
        >
          验证邀请码并完成登录
        </el-button>
      </form>

      <div class="login-footer">
        <button type="button" class="mode-switch" :disabled="submitting" @click="cancelOidcPending">
          返回登录页
        </button>
      </div>
    </div>

    <div v-else class="login-card">
      <div class="login-header">
        <h1 class="login-title">{{ isRegister ? '凭邀请码注册账号' : '登录系统' }}</h1>
        <p class="login-subtitle">
          {{
            isRegister
              ? '需使用管理员 chery 生成的邀请码注册（同名自动关联 Pocket ID）'
              : '支持本地账号密码与 Pocket ID 统一认证'
          }}
        </p>
      </div>

      <div v-if="bootstrapRequired" class="bootstrap-banner">
        系统尚未创建管理员账号：可先切换到注册创建 <strong>chery</strong> 管理员（免邀请码），登录后在顶栏「管理后台」配置 Pocket ID 与生成邀请码。
      </div>

      <form class="login-form" @submit.prevent="handleSubmit">
        <label for="login-username">用户名</label>
        <el-input
          id="login-username"
          v-model="username"
          autocomplete="username"
          autocapitalize="off"
          :spellcheck="false"
          :readonly="submitting"
        />
        <label v-if="isRegister" for="login-name">显示名称（选填）</label>
        <el-input
          v-if="isRegister"
          id="login-name"
          v-model="displayName"
          autocomplete="name"
          :readonly="submitting"
        />
        <label for="login-password">密码</label>
        <el-input
          id="login-password"
          v-model="password"
          type="password"
          show-password
          :autocomplete="isRegister ? 'new-password' : 'current-password'"
          :readonly="submitting"
        />
        <label v-if="isRegister && !isBootstrapChery" for="registration-code">管理员邀请码</label>
        <el-input
          v-if="isRegister && !isBootstrapChery"
          id="registration-code"
          v-model="inviteCode"
          placeholder="例如 CHX-XXXXXXXX"
          autocapitalize="off"
          :spellcheck="false"
          :readonly="submitting"
          enterkeyhint="go"
        />
        <p v-if="formError" class="form-error" role="alert">{{ formError }}</p>
        <el-button type="primary" class="submit-btn" :loading="loading" :disabled="oidcLoading" native-type="submit">
          {{ isRegister ? (isBootstrapChery ? '初始化 chery 管理员' : '凭邀请码注册并登录') : '账号密码登录' }}
        </el-button>
      </form>

      <div class="divider">
        <span>或</span>
      </div>

      <el-button class="pocket-id-btn" :loading="oidcLoading" :disabled="loading" @click="toPocketIdLogin">
        使用 Pocket ID 登录
      </el-button>

      <div class="login-footer">
        <button type="button" class="mode-switch" :disabled="submitting" @click="toggleMode">
          {{ isRegister ? '已有账号？去登录' : '有邀请码？凭邀请码注册账号' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.login-container {
  display: flex;
  justify-content: center;
  align-items: center;
  min-height: 82vh;
  padding: 24px;
}

.login-card {
  min-width: 0;
  overflow-wrap: anywhere;
  width: 100%;
  max-width: 360px;
  padding: 28px 24px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-surface);
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.login-header {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.login-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: var(--color-text);
}

.login-subtitle {
  margin: 0;
  font-size: 12px;
  color: var(--color-text-secondary);
  line-height: 1.5;
}

.bootstrap-banner {
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-background);
  color: var(--color-text-secondary);
  font-size: 12px;
  line-height: 1.5;
}

.login-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.submit-btn,
.pocket-id-btn {
  width: 100%;
  margin-left: 0 !important;
}

.divider {
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--color-text-muted);
  font-size: 12px;
}

.divider::before,
.divider::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--color-border);
}

.login-footer {
  display: flex;
  justify-content: center;
}

.mode-switch {
  border: none;
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 12px;
  cursor: pointer;
  padding: 4px 8px;
}

.login-form label {
  font-size: 13px;
  margin-bottom: -8px;
}
.form-error {
  padding: 8px;
  border-radius: 4px;
  color: var(--color-state-danger-fg);
  background: var(--color-state-danger-bg);
  font-size: 13px;
}
@media (hover: hover) and (pointer: fine) {
  .mode-switch:hover { color: var(--color-accent); }
}
@media (max-width: 600px), (max-height: 500px) {
  .login-container {
    min-height: var(--viewport-height);
    padding: max(12px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right))
      max(12px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
  }
  .login-card {
    padding: 18px 16px;
    gap: 12px;
  }
}
@media (pointer: coarse), (max-width: 1024px) {
  .login-subtitle, .bootstrap-banner, .divider, .mode-switch, .form-error { font-size: 14px; }
  .login-form label, .login-card { font-size: 16px; }
  .login-form :deep(.el-input__inner) {
    font-size: 16px;
    scroll-margin-block: 16px;
  }
  .login-form :deep(.el-input__wrapper), .login-card button {
    min-height: var(--touch-target);
  }
  .login-card button {
    height: auto;
    white-space: normal;
    line-height: 1.4;
    font-size: 16px;
  }
}
</style>
