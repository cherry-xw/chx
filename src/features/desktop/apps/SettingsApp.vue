<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useDesktopStore } from '@/stores/desktop'
import { useModeStore, colorPalettes, type ThemePreference, type ColorPalette } from '@/stores/counter'
import {
  AVAILABLE_TRAY_PINS,
  DEFAULT_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  MAX_TERMINAL_FONT_SIZE,
  type TrayPin
} from '@/features/desktop/shell/desktopPreferences'
import DesktopSystemControls from '@/features/desktop/shell/DesktopSystemControls.vue'
import DesktopIcon from '@/features/desktop/shell/DesktopIcon.vue'
import { desktopMessageBox as ElMessageBox } from '@/features/desktop/shell/desktopDialogs'

const props = defineProps<{ windowId?: string }>()
const store = useDesktopStore()
const router = useRouter()
const modeStore = useModeStore()

type SettingsTab = 'appearance' | 'terminal' | 'files' | 'network' | 'bluetooth' | 'audio'

const win = computed(() =>
  props.windowId ? store.windows.find((w) => w.windowId === props.windowId) : null
)

const activeCategory = ref<SettingsTab>('appearance')
const notice = ref('')
const error = ref('')

watch(
  () => win.value?.payload?.initialTab,
  (tab) => {
    if (
      tab &&
      ['appearance', 'terminal', 'files', 'network', 'bluetooth', 'audio'].includes(tab)
    ) {
      activeCategory.value = tab as SettingsTab
    }
  },
  { immediate: true }
)

const categories: { id: SettingsTab; label: string; scope: '本机浏览器' | '当前 SSH 目标'; icon: string }[] = [
  { id: 'appearance', label: '外观与桌面', scope: '本机浏览器', icon: 'monitor' },
  { id: 'terminal', label: '终端偏好', scope: '本机浏览器', icon: 'terminal' },
  { id: 'files', label: '文件管理', scope: '本机浏览器', icon: 'files' },
  { id: 'network', label: '网络', scope: '当前 SSH 目标', icon: 'wifi' },
  { id: 'bluetooth', label: '蓝牙设备', scope: '当前 SSH 目标', icon: 'bluetooth' },
  { id: 'audio', label: '声音输出', scope: '当前 SSH 目标', icon: 'audio' }
]

const pinLabels: Record<TrayPin, string> = {
  tasks: '任务中心入口',
  audio: '目标静音开关',
  wifi: '网络与 Wi-Fi 连接'
}

const themeOptions: { value: ThemePreference; label: string }[] = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色模式' },
  { value: 'dark', label: '深色模式' }
]

function notifySetting(message: string) {
  notice.value = message
  void ElMessageBox.alert(message, '设置提示', { closeOnClickModal: false }).catch(() => {})
}

function changeTheme(pref: ThemePreference) {
  modeStore.setPreference(pref)
  notifySetting('明暗模式已生效并保存到本机浏览器。')
}

function changePalette(pal: ColorPalette) {
  modeStore.setPalette(pal)
  notifySetting('主题配色已生效并保存到本机浏览器。')
}

function togglePin(pin: TrayPin, event: Event) {
  error.value = ''
  notice.value = ''
  const input = event.target as HTMLInputElement
  if (!store.setTrayPin(pin, input.checked)) {
    input.checked = false
    error.value = '任务栏常驻快捷项已达上限。'
    void ElMessageBox.alert(error.value, '设置提示', { closeOnClickModal: false }).catch(() => {})
    return
  }
  notifySetting('任务栏常驻项已更新并保存到本机。')
}

function resetTiles() {
  store.resetTileLayout()
  store.resetDesktopShortcuts?.()
  notifySetting('桌面快捷方式与开始菜单磁贴已恢复默认布局。')
}

function updateFontSize(size: number) {
  store.setTerminalFontSize(size)
  notifySetting(`终端字号已设为 ${store.terminalFontSize}px，所有打开的终端窗口已同步调整。`)
}

function toggleFilesHidden(event: Event) {
  const checked = (event.target as HTMLInputElement).checked
  store.setFilesShowHidden(checked)
  notifySetting(`默认${checked ? '显示' : '隐藏'}以点开头的隐藏文件，新打开的文件窗口将采用此设置。`)
}

const remoteCapability = computed(() => {
  if (activeCategory.value === 'network') return store.getCapability('network')
  if (activeCategory.value === 'bluetooth') return store.getCapability('bluetooth')
  if (activeCategory.value === 'audio') return store.getCapability('audio')
  return null
})
</script>

<template>
  <div class="settings-app">
    <aside class="settings-sidebar" aria-label="设置分类">
      <div class="sidebar-group">
        <span class="group-title">本机浏览器偏好</span>
        <button
          v-for="cat in categories.filter((c) => c.scope === '本机浏览器')"
          :key="cat.id"
          type="button"
          class="category-btn"
          :class="{ 'is-active': activeCategory === cat.id }"
          @click="activeCategory = cat.id; notice = ''; error = ''"
        >
          <DesktopIcon :name="cat.icon" :size="18" />
          <span>{{ cat.label }}</span>
        </button>
      </div>
      <div class="sidebar-group">
        <span class="group-title">远端 Ubuntu 24 目标</span>
        <button
          v-for="cat in categories.filter((c) => c.scope === '当前 SSH 目标')"
          :key="cat.id"
          type="button"
          class="category-btn"
          :class="{ 'is-active': activeCategory === cat.id }"
          @click="activeCategory = cat.id; notice = ''; error = ''"
        >
          <DesktopIcon :name="cat.icon" :size="18" />
          <span>{{ cat.label }}</span>
        </button>
      </div>
    </aside>

    <main class="settings-content">
      <section v-if="activeCategory === 'appearance'" class="settings-section">
        <header class="section-header">
          <h2>外观与桌面</h2>
          <p>作用范围：当前浏览器（跨标签页同步主题，不影响远端服务器配置）· 更改后立即生效</p>
        </header>

        <div class="setting-row">
          <div class="setting-info">
            <strong>色彩主题</strong>
            <small>选择桌面与所有窗口、菜单共享的品牌配色</small>
          </div>
          <div class="setting-control option-group">
            <button
              v-for="item in colorPalettes"
              :key="item.value"
              type="button"
              :class="{ 'is-selected': modeStore.palette === item.value }"
              @click="changePalette(item.value)"
            >
              {{ item.label }}
            </button>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-info">
            <strong>明暗模式</strong>
            <small>支持浅色、深色或跟随操作系统自动切换</small>
          </div>
          <div class="setting-control option-group">
            <button
              v-for="opt in themeOptions"
              :key="opt.value"
              type="button"
              :class="{ 'is-selected': modeStore.preference === opt.value }"
              @click="changeTheme(opt.value)"
            >
              {{ opt.label }}
            </button>
          </div>
        </div>

        <div class="setting-row is-column">
          <div class="setting-info">
            <strong>任务栏右侧常驻快捷项</strong>
            <small>连接 SSH 后在右下角托盘展示的直接操作入口</small>
          </div>
          <div class="pin-grid">
            <label v-for="pin in AVAILABLE_TRAY_PINS" :key="pin" class="check-label">
              <input
                type="checkbox"
                :checked="store.trayPins.includes(pin)"
                @change="togglePin(pin, $event)"
              />
              <span>{{ pinLabels[pin] }}</span>
            </label>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-info">
            <strong>开始菜单磁贴布局</strong>
            <small>在开始菜单中可直接拖拽磁贴排序、右键修改尺寸；此处可恢复初始排布</small>
          </div>
          <div class="setting-control">
            <button type="button" @click="resetTiles">恢复默认磁贴布局</button>
          </div>
        </div>
      </section>

      <section v-else-if="activeCategory === 'terminal'" class="settings-section">
        <header class="section-header">
          <h2>终端偏好</h2>
          <p>作用范围：本浏览器内所有终端窗口 · 调整字号后立即重新测量（fit），不中断运行中的 PTY 会话</p>
        </header>

        <div class="setting-row">
          <div class="setting-info">
            <strong>终端显示字号 ({{ store.terminalFontSize }}px)</strong>
            <small>允许范围 {{ MIN_TERMINAL_FONT_SIZE }}px – {{ MAX_TERMINAL_FONT_SIZE }}px，默认 {{ DEFAULT_TERMINAL_FONT_SIZE }}px</small>
          </div>
          <div class="setting-control font-controls">
            <button
              type="button"
              :disabled="store.terminalFontSize <= MIN_TERMINAL_FONT_SIZE"
              @click="updateFontSize(store.terminalFontSize - 1)"
            >
              A- 减小
            </button>
            <input
              type="number"
              :min="MIN_TERMINAL_FONT_SIZE"
              :max="MAX_TERMINAL_FONT_SIZE"
              :value="store.terminalFontSize"
              aria-label="终端字号"
              @change="updateFontSize(Number(($event.target as HTMLInputElement).value))"
            />
            <button
              type="button"
              :disabled="store.terminalFontSize >= MAX_TERMINAL_FONT_SIZE"
              @click="updateFontSize(store.terminalFontSize + 1)"
            >
              A+ 增大
            </button>
            <button
              type="button"
              :disabled="store.terminalFontSize === DEFAULT_TERMINAL_FONT_SIZE"
              @click="updateFontSize(DEFAULT_TERMINAL_FONT_SIZE)"
            >
              重置 ({{ DEFAULT_TERMINAL_FONT_SIZE }}px)
            </button>
          </div>
        </div>

        <div class="setting-row is-column">
          <div class="setting-info">
            <strong>终端快捷键与右键约定</strong>
            <small>终端窗口默认隐藏常驻工具条，留出完整内容空间</small>
          </div>
          <ul class="shortcut-list">
            <li><code>Ctrl + C</code>：有选中文本时复制到剪贴板；无选区时向远端 Shell 发送中断信号</li>
            <li><code>Ctrl + V</code>：粘贴剪贴板文本（多行文本将弹窗确认行数与预览）</li>
            <li><code>Ctrl + F</code>：在当前终端右上角打开/关闭缓冲区查找浮层</li>
            <li><code>鼠标右键</code>：打开终端上下文菜单（复制、粘贴、全选、查找、清屏、终端设置）</li>
          </ul>
        </div>
      </section>

      <section v-else-if="activeCategory === 'files'" class="settings-section">
        <header class="section-header">
          <h2>文件管理</h2>
          <p>作用范围：本浏览器文件管理器默认视图偏好 · 不修改远端服务器文件系统权限或配置</p>
        </header>

        <div class="setting-row">
          <div class="setting-info">
            <strong>默认显示隐藏文件（以 <code>.</code> 开头）</strong>
            <small>开启后文件管理器默认展示点文件；也可在各文件窗口内单独切换</small>
          </div>
          <div class="setting-control">
            <label class="check-label">
              <input
                type="checkbox"
                :checked="store.filesShowHidden"
                @change="toggleFilesHidden"
              />
              <span>默认显示隐藏项</span>
            </label>
          </div>
        </div>

        <div class="setting-row is-column">
          <div class="setting-info">
            <strong>目录发现与桌面映射说明</strong>
            <small>文件管理器默认进入当前 SSH 用户的真实主目录（Home）</small>
          </div>
          <ul class="shortcut-list">
            <li>左侧快捷目录自动识别用户主目录、实际存在的标准目录（桌面、下载、文档等）及已有的 <code>Docker</code> / <code>File</code> 目录。</li>
            <li>文件系统根目录明确标识为 <code>/</code>，不会与用户主目录混用。</li>
            <li>若远端存在桌面目录（<code>Desktop</code> 或 <code>桌面</code>），其下条目将同步映射展示在桌面画布上，支持基础查看与文本编辑。</li>
          </ul>
        </div>
      </section>

      <section v-else class="settings-section">
        <header class="section-header">
          <h2>
            {{
              activeCategory === 'network'
                ? '网络'
                : activeCategory === 'bluetooth'
                  ? '蓝牙设备'
                  : '声音输出'
            }}
          </h2>
          <p>
            作用范围：当前连接的远端 Ubuntu 24 目标
            {{
              store.activeConnection
                ? `(${store.activeConnection.target.username}@${store.activeConnection.target.host})`
                : '（未连接）'
            }}
          </p>
        </header>

        <div v-if="!store.isConnected" class="remote-empty">
          <p>当前尚未建立 SSH 连接，无法读取或调整远端设备设置。</p>
          <button type="button" @click="router.push({ name: 'desktop' })">连接服务器</button>
        </div>

        <div
          v-else-if="activeCategory !== 'network' && remoteCapability && remoteCapability.state !== 'available' && remoteCapability.state !== 'probing'"
          class="remote-empty"
        >
          <p>
            当前目标此项能力不可用（状态：<code>{{ remoteCapability.state }}</code>
            {{ remoteCapability.reasonCode ? `· ${remoteCapability.reasonCode}` : '' }}）。
          </p>
          <p>系统设置仅展示真实可配置项；缺失条件与恢复命令请前往环境诊断查看。</p>
          <button type="button" @click="store.openAppWindow('diagnostics')">打开环境诊断</button>
        </div>

        <DesktopSystemControls
          v-else
          :section="activeCategory === 'network' ? 'wifi' : activeCategory"
        />
      </section>
    </main>
  </div>
</template>

<style scoped>
.settings-app {
  display: flex;
  height: 100%;
  min-height: 0;
  background: var(--color-surface);
  color: var(--color-text);
}

.settings-sidebar {
  width: 200px;
  flex-shrink: 0;
  padding: 16px 12px;
  background: var(--color-background-soft);
  border-right: 1px solid var(--color-border);
  display: flex;
  flex-direction: column;
  gap: 20px;
  overflow-y: auto;
}

.sidebar-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.group-title {
  padding: 0 8px 4px;
  font-size: 12px;
  font-weight: 600;
  color: var(--color-text-muted);
}

.category-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  padding: 6px 10px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--color-text);
  font-size: 14px;
  text-align: left;
  cursor: pointer;
}

.category-btn:hover {
  background: var(--color-accent-soft);
}

.category-btn.is-active {
  background: var(--color-accent);
  color: var(--color-on-accent);
  font-weight: 600;
}

.settings-content {
  flex: 1;
  min-width: 0;
  padding: 20px 24px;
  overflow-y: auto;
}

.section-header {
  margin-bottom: 20px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--color-border);
}

.section-header h2 {
  margin: 0 0 6px;
  font-size: 18px;
  font-weight: 600;
  color: var(--color-heading);
}

.section-header p {
  margin: 0;
  font-size: 12px;
  color: var(--color-text-muted);
}

.feedback {
  margin: 0 0 16px;
  padding: 10px 12px;
  border-radius: 4px;
  font-size: 13px;
  border: 1px solid var(--color-border-hover);
  background: var(--color-background-soft);
}

.setting-row {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 14px 0;
  border-bottom: 1px solid var(--color-border);
}

.setting-row.is-column {
  flex-direction: column;
  align-items: stretch;
}

.setting-info {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 200px;
  flex: 1;
}

.setting-info strong {
  font-size: 14px;
  color: var(--color-heading);
}

.setting-info small {
  font-size: 12px;
  color: var(--color-text-muted);
}

.setting-control {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.setting-control button,
.remote-empty button {
  min-height: 36px;
  padding: 6px 12px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-surface);
  color: var(--color-text);
  font-size: 13px;
  cursor: pointer;
}

.setting-control button:hover:not(:disabled),
.remote-empty button:hover:not(:disabled) {
  background: var(--color-accent-soft);
  border-color: var(--color-border-hover);
}

.setting-control button.is-selected {
  background: var(--color-accent);
  color: var(--color-on-accent);
  border-color: var(--color-accent);
  font-weight: 600;
}

/* 选中态按钮 hover 保持选中背景与文字色，避免 hover 覆盖背景后文字与背景同色不可见 */
.setting-control button.is-selected:hover:not(:disabled) {
  background: var(--color-accent);
  color: var(--color-on-accent);
  border-color: var(--color-accent);
}

.setting-control button:disabled {
  cursor: not-allowed;
  border-style: dashed;
  color: var(--color-text-muted);
}

.font-controls input {
  width: 68px;
  min-height: 36px;
  padding: 4px 8px;
  border: 1px solid var(--color-border-hover);
  border-radius: 4px;
  background: var(--color-background);
  color: var(--color-text);
  font-size: 14px;
  text-align: center;
}

.pin-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 8px;
}

.check-label {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  font-size: 13px;
  cursor: pointer;
}

.shortcut-list {
  margin: 4px 0 0;
  padding-left: 18px;
  font-size: 13px;
  color: var(--color-text-secondary);
  line-height: 1.7;
}

.remote-empty {
  padding: 20px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-background-soft);
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
}

.remote-empty p {
  margin: 0;
  font-size: 13px;
  color: var(--color-text-secondary);
}

@media (max-width: 640px) {
  .settings-app {
    flex-direction: column;
  }
  .settings-sidebar {
    width: 100%;
    flex-direction: row;
    overflow-x: auto;
    border-right: 0;
    border-bottom: 1px solid var(--color-border);
    padding: 8px 12px;
  }
  .sidebar-group {
    flex-direction: row;
    align-items: center;
  }
  .group-title {
    display: none;
  }
  .category-btn {
    white-space: nowrap;
  }
}
@media (pointer:coarse) {
  .settings-app :is(button, select, input:not([type=checkbox])) { min-height:44px; }
  .settings-app :is(select,input) { font-size:16px; }
}
</style>
