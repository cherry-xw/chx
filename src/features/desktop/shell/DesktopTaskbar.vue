<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElPopover } from 'element-plus'
import 'element-plus/es/components/popover/style/css'
import { SlickItem, SlickList } from 'vue-slicksort'
import { useDesktopStore } from '@/stores/desktop'
import { DESKTOP_APP_REGISTRY, type DesktopAppDefinition, type DesktopAppId } from './AppRegistry'
import {
  AVAILABLE_TASKBAR_PINS,
  AVAILABLE_TRAY_PINS,
  MAX_TRAY_PINS,
  type TaskbarPinId,
  type TrayPin
} from './desktopPreferences'
import { openDesktopContextMenu, type DesktopContextMenuItem } from './contextMenu'
import DesktopIcon from './DesktopIcon.vue'
import DesktopSystemControls from './DesktopSystemControls.vue'

defineProps<{ time: string; date: string }>()
const store = useDesktopStore()
const unpinnedRunningOrder = ref<DesktopAppId[]>([])

const trayLabels: Record<TrayPin, string> = {
  tasks: '任务中心',
  audio: '静音开关',
  wifi: '网络'
}

const calendarOpen = ref(false)
const now = new Date()
const calendarYear = ref(now.getFullYear())
const calendarMonth = ref(now.getMonth())
const weekDays = ['一', '二', '三', '四', '五', '六', '日']

const calendarMonthLabel = computed(() => `${calendarYear.value}年${calendarMonth.value + 1}月`)
const calendarTodayText = computed(() => {
  const d = new Date()
  return d.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' })
})

interface CalendarDayCell {
  key: string
  day: number
  inMonth: boolean
  isToday: boolean
}

const calendarCells = computed<CalendarDayCell[]>(() => {
  const y = calendarYear.value
  const m = calendarMonth.value
  const firstDay = new Date(y, m, 1)
  const startOffset = (firstDay.getDay() + 6) % 7
  const daysInMonth = new Date(y, m + 1, 0).getDate()
  const daysInPrev = new Date(y, m, 0).getDate()
  const today = new Date()
  const cells: CalendarDayCell[] = []
  for (let i = startOffset - 1; i >= 0; i--) {
    const day = daysInPrev - i
    cells.push({ key: `prev-${day}`, day, inMonth: false, isToday: false })
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const isToday =
      today.getFullYear() === y && today.getMonth() === m && today.getDate() === d
    cells.push({ key: `curr-${d}`, day: d, inMonth: true, isToday })
  }
  const remaining = (7 - (cells.length % 7)) % 7
  for (let d = 1; d <= remaining; d++) {
    cells.push({ key: `next-${d}`, day: d, inMonth: false, isToday: false })
  }
  return cells
})

function shiftCalendarMonth(delta: number) {
  const next = new Date(calendarYear.value, calendarMonth.value + delta, 1)
  calendarYear.value = next.getFullYear()
  calendarMonth.value = next.getMonth()
}

function jumpCalendarToday() {
  const d = new Date()
  calendarYear.value = d.getFullYear()
  calendarMonth.value = d.getMonth()
}

function isPinnableTaskbarApp(id: DesktopAppId): id is TaskbarPinId {
  return (AVAILABLE_TASKBAR_PINS as readonly string[]).includes(id)
}

interface TaskbarEntry extends DesktopAppDefinition {
  windows: typeof store.windows
}

const entries = computed<TaskbarEntry[]>({
  get: () => {
    const pinnedIds = store.taskbarPins || []
    const runningIds = [...new Set(store.windows.map((win) => win.appId))]
    const extraRunning = runningIds.filter((id) => !pinnedIds.includes(id as TaskbarPinId))
    const orderedExtra = [
      ...unpinnedRunningOrder.value.filter((id) => extraRunning.includes(id)),
      ...extraRunning.filter((id) => !unpinnedRunningOrder.value.includes(id))
    ]
    const allIds: DesktopAppId[] = [...pinnedIds, ...orderedExtra]
    return allIds.map((id) => ({
      ...DESKTOP_APP_REGISTRY[id],
      windows: store.windows.filter((win) => win.appId === id).sort((a, b) => b.zIndex - a.zIndex)
    }))
  },
  set: (next: TaskbarEntry[]) => {
    const currentPins = store.taskbarPins || []
    const nextPinned = next
      .map((item) => item.id)
      .filter((id): id is TaskbarPinId => isPinnableTaskbarApp(id) && currentPins.includes(id))
    store.setTaskbarPinsOrder?.(nextPinned)
    unpinnedRunningOrder.value = next
      .map((item) => item.id)
      .filter((id) => !nextPinned.includes(id as TaskbarPinId))
  }
})

const sortableTrayPins = computed<TrayPin[]>({
  get: () => store.trayPins,
  set: (next: TrayPin[]) => {
    store.setTrayPinsOrder?.(next)
  }
})

function buildTaskbarAddSubmenuItems(): DesktopContextMenuItem[] {
  return AVAILABLE_TASKBAR_PINS.map((id) => {
    const def = DESKTOP_APP_REGISTRY[id]
    const pinned = store.taskbarPins?.includes(id) ?? false
    return {
      id: `taskbar-pin-${id}`,
      label: def.title,
      icon: def.icon,
      checked: pinned,
      action: () => {
        store.setTaskbarPin?.(id, !pinned)
      }
    }
  })
}

function buildTrayShowSubmenuItems(): DesktopContextMenuItem[] {
  return AVAILABLE_TRAY_PINS.map((pin) => {
    const enabled = store.trayPins.includes(pin)
    const full = !enabled && store.trayPins.length >= MAX_TRAY_PINS
    return {
      id: `tray-pin-${pin}`,
      label: trayLabels[pin],
      icon: pin,
      checked: enabled,
      disabled: full,
      disabledReason: `托盘常驻快捷项最多选择 ${MAX_TRAY_PINS} 个`,
      action: () => {
        store.setTrayPin(pin, !enabled)
      }
    }
  })
}

function openTaskbarMenu(event: MouseEvent) {
  const target = event.target instanceof HTMLElement ? event.target : null
  if (target?.closest('[data-taskbar-app],[data-tray-pin]')) return
  if (target?.closest('[data-tray-region]')) {
    openTrayRegionMenu(event)
    return
  }
  event.preventDefault()
  event.stopPropagation()
  const items: DesktopContextMenuItem[] = [
    {
      id: 'taskbar-show-home',
      label: '显示桌面',
      dividerAfter: true,
      action: () => store.showHome()
    },
    {
      id: 'taskbar-add-submenu',
      label: '添加到任务栏',
      children: buildTaskbarAddSubmenuItems()
    }
  ]
  openDesktopContextMenu({
    x: event.clientX,
    y: event.clientY,
    items,
    returnFocusEl: event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  })
}

function openTrayRegionMenu(event: MouseEvent) {
  if ((event.target as HTMLElement)?.closest('[data-tray-pin]')) return
  event.preventDefault()
  event.stopPropagation()
  const items: DesktopContextMenuItem[] = [
    {
      id: 'tray-show-home',
      label: '显示桌面',
      dividerAfter: true,
      action: () => store.showHome()
    },
    {
      id: 'tray-show-submenu',
      label: '显示到任务栏',
      children: buildTrayShowSubmenuItems()
    }
  ]
  openDesktopContextMenu({
    x: event.clientX,
    y: event.clientY,
    items,
    returnFocusEl: event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  })
}

function openTrayPinMenu(event: MouseEvent, pin: TrayPin) {
  event.preventDefault()
  event.stopPropagation()
  const items: DesktopContextMenuItem[] = [
    {
      id: 'tray-pin-show-home',
      label: '显示桌面',
      dividerAfter: true,
      action: () => store.showHome()
    },
    {
      id: 'tray-show-submenu',
      label: '显示到任务栏',
      children: buildTrayShowSubmenuItems()
    },
    {
      id: `hide-tray-${pin}`,
      label: '隐藏该图标',
      action: () => {
        store.setTrayPin(pin, false)
      }
    }
  ]
  openDesktopContextMenu({
    x: event.clientX,
    y: event.clientY,
    title: trayLabels[pin],
    items,
    returnFocusEl: event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  })
}

function openTaskbarAppMenu(event: MouseEvent, appId: DesktopAppId) {
  event.preventDefault()
  event.stopPropagation()
  const def = DESKTOP_APP_REGISTRY[appId]
  const appWindows = store.windows.filter((w) => w.appId === appId).sort((a, b) => b.zIndex - a.zIndex)
  const pinned = isPinnableTaskbarApp(appId) && (store.taskbarPins?.includes(appId) ?? false)
  const items: DesktopContextMenuItem[] = [
    {
      id: `taskbar-app-show-home-${appId}`,
      label: '显示桌面',
      dividerAfter: true,
      action: () => store.showHome()
    },
    {
      id: 'taskbar-add-submenu',
      label: '添加到任务栏',
      dividerAfter: !pinned,
      children: buildTaskbarAddSubmenuItems()
    }
  ]

  if (pinned && isPinnableTaskbarApp(appId)) {
    items.push({
      id: `hide-taskbar-${appId}`,
      label: '隐藏该图标',
      dividerAfter: true,
      action: () => {
        store.setTaskbarPin?.(appId, false)
      }
    })
  }

  if (def.multiInstance) {
    items.push({
      id: `new-${appId}`,
      label: appId === 'terminal' ? '新建终端窗口' : `新建${def.title}窗口`,
      icon: 'plus',
      disabled: !store.isConnected || store.closePending,
      disabledReason: !store.isConnected ? '未连接 SSH 服务器' : '正在处理关闭',
      dividerAfter: appWindows.length > 0,
      action: () => {
        store.openAppWindow(appId, {}, true)
      }
    })
  } else {
    items.push({
      id: `open-${appId}`,
      label: `打开${def.title}`,
      icon: def.icon,
      disabled: appId !== 'settings' && (!store.isConnected || store.closePending),
      disabledReason: '未连接 SSH 服务器',
      dividerAfter: appWindows.length > 0,
      action: () => {
        store.openAppWindow(appId)
      }
    })
  }

  for (const win of appWindows) {
    items.push({
      id: `focus-${win.windowId}`,
      label: `切换至：${win.title}`,
      checked: !store.homeVisible && store.focusedWindowId === win.windowId,
      action: () => store.focusWindow(win.windowId)
    })
    items.push({
      id: `min-${win.windowId}`,
      label: win.state === 'minimized' ? `还原：${win.title}` : `最小化：${win.title}`,
      action: () => {
        if (win.state === 'minimized') store.focusWindow(win.windowId)
        else store.minimizeWindow(win.windowId)
      }
    })
    items.push({
      id: `close-${win.windowId}`,
      label: `关闭：${win.title}`,
      icon: 'close',
      disabled: store.closePending,
      dividerAfter: true,
      action: async () => {
        await store.requestCloseWindow(win.windowId)
      }
    })
  }

  openDesktopContextMenu({
    x: event.clientX,
    y: event.clientY,
    title: def.title,
    items,
    returnFocusEl: event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  })
}
</script>

<template>
  <footer class="desktop-taskbar" aria-label="桌面任务栏" @contextmenu="openTaskbarMenu">
    <button
      class="taskbar-start chrome-button"
      type="button"
      title="开始菜单"
      aria-label="开始菜单"
      aria-controls="desktop-control-center"
      :aria-expanded="store.launcherVisible"
      :class="{ 'is-active': store.launcherVisible }"
      @click="store.toggleLauncher()"
    >
      <DesktopIcon name="start" :size="24" />
    </button>
    <div class="taskbar-separator" aria-hidden="true" />
    <SlickList
      v-model:list="entries"
      tag="nav"
      class="taskbar-apps"
      aria-label="应用与运行窗口"
      axis="x"
      lock-axis="x"
      :distance="5"
      helper-class="desktop-bar-sort-helper"
    >
      <SlickItem
        v-for="(entry, idx) in entries"
        :key="entry.id"
        :index="idx"
        tag="div"
        class="taskbar-app-slot"
        data-taskbar-app
      >
        <button
          v-if="entry.windows.length < 2"
          type="button"
          class="taskbar-app chrome-button"
          :class="{
            'is-running': entry.windows.length,
            'is-active':
              !store.homeVisible &&
              entry.windows.some((win) => win.windowId === store.focusedWindowId)
          }"
          :title="entry.windows[0]?.title || entry.title"
          :aria-label="`${entry.windows[0]?.title || entry.title}${entry.windows[0]?.dirty ? '，未保存' : ''}`"
          :aria-pressed="
            !store.homeVisible &&
            entry.windows.some((win) => win.windowId === store.focusedWindowId)
          "
          :disabled="store.closePending || (!entry.windows.length && entry.id !== 'settings' && !store.isConnected)"
          @click="
            entry.windows[0]
              ? store.focusWindow(entry.windows[0].windowId)
              : store.openAppWindow(entry.id)
          "
          @contextmenu="openTaskbarAppMenu($event, entry.id)"
        >
          <DesktopIcon :name="entry.icon" :size="24" />
          <span v-if="entry.windows[0]?.dirty" class="dirty-dot" aria-hidden="true" />
        </button>
        <ElPopover v-else trigger="click" placement="top" :width="300" popper-class="desktop-task-popover">
          <template #reference>
            <button
              type="button"
              class="taskbar-app chrome-button is-running"
              :class="{
                'is-active':
                  !store.homeVisible &&
                  entry.windows.some((win) => win.windowId === store.focusedWindowId)
              }"
              :title="`${entry.title} · ${entry.windows.length} 个窗口`"
              :aria-label="`${entry.title}，${entry.windows.length} 个窗口，选择窗口`"
              @contextmenu="openTaskbarAppMenu($event, entry.id)"
            >
              <DesktopIcon :name="entry.icon" :size="24" />
              <span class="instance-count">{{ entry.windows.length }}</span>
            </button>
          </template>
          <div class="taskbar-window-list">
            <p>{{ entry.title }}</p>
            <button
              v-for="win in entry.windows"
              :key="win.windowId"
              type="button"
              @click="store.focusWindow(win.windowId)"
            >
              <DesktopIcon :name="entry.icon" :size="20" />
              <span>
                {{ win.title }}
                <small>{{ win.dirty ? '未保存 · ' : '' }}{{ win.state === 'minimized' ? '已最小化' : '正在运行' }}</small>
              </span>
            </button>
          </div>
        </ElPopover>
      </SlickItem>
    </SlickList>

    <div class="taskbar-separator" aria-hidden="true" />

    <div
      class="taskbar-tray-region"
      data-tray-region
      @contextmenu="openTrayRegionMenu"
    >
      <SlickList
        v-if="store.isConnected"
        v-model:list="sortableTrayPins"
        tag="div"
        class="taskbar-tray"
        aria-label="系统快捷项"
        axis="x"
        lock-axis="x"
        :distance="5"
        helper-class="desktop-bar-sort-helper"
      >
        <SlickItem
          v-for="(pin, idx) in sortableTrayPins"
          :key="pin"
          :index="idx"
          tag="div"
          class="taskbar-tray-slot"
          data-tray-pin
          @contextmenu="openTrayPinMenu($event, pin)"
        >
          <button
            v-if="pin === 'tasks'"
            class="chrome-button tray-button"
            type="button"
            title="任务中心"
            aria-label="任务中心"
            :disabled="store.closePending"
            @click="store.openAppWindow('tasks')"
          >
            <DesktopIcon name="tasks" :size="18" />
          </button>
          <DesktopSystemControls v-else compact :pin="pin" />
        </SlickItem>
      </SlickList>

      <ElPopover
        v-model:visible="calendarOpen"
        trigger="click"
        placement="top-end"
        :width="296"
        popper-class="desktop-task-popover desktop-calendar-popover"
        @before-enter="jumpCalendarToday"
      >
        <template #reference>
          <button
            type="button"
            class="chrome-button taskbar-clock"
            :class="{ 'is-active': calendarOpen }"
            title="查看日历与时间"
            aria-label="查看日历与时间"
            :aria-expanded="calendarOpen"
          >
            <time>{{ time }}</time>
            <span>{{ date }}</span>
          </button>
        </template>
        <div class="desktop-calendar-panel" role="region" aria-label="日历面板">
          <div class="calendar-summary">
            <time class="calendar-clock">{{ time }}</time>
            <span class="calendar-today">{{ calendarTodayText }}</span>
          </div>
          <div class="calendar-toolbar">
            <strong class="calendar-month-label">{{ calendarMonthLabel }}</strong>
            <div class="calendar-nav-btns">
              <button
                type="button"
                class="calendar-nav-btn"
                title="上个月"
                aria-label="上个月"
                @click="shiftCalendarMonth(-1)"
              >
                ‹
              </button>
              <button
                type="button"
                class="calendar-nav-btn"
                title="回到今天"
                aria-label="回到今天"
                @click="jumpCalendarToday"
              >
                今天
              </button>
              <button
                type="button"
                class="calendar-nav-btn"
                title="下个月"
                aria-label="下个月"
                @click="shiftCalendarMonth(1)"
              >
                ›
              </button>
            </div>
          </div>
          <div class="calendar-weekdays" aria-hidden="true">
            <span v-for="w in weekDays" :key="w">{{ w }}</span>
          </div>
          <div class="calendar-grid">
            <span
              v-for="cell in calendarCells"
              :key="cell.key"
              class="calendar-day"
              :class="{
                'is-outside': !cell.inMonth,
                'is-today': cell.isToday
              }"
            >
              {{ cell.day }}
            </span>
          </div>
        </div>
      </ElPopover>
    </div>
    <button
      type="button"
      class="show-desktop"
      title="显示桌面"
      aria-label="显示桌面，不关闭窗口"
      @click="store.showHome()"
    />
  </footer>
</template>

<style scoped>
:global(.desktop-task-popover.el-popover) {
  --desktop-text-primary: var(--color-text);
  background: var(--color-surface);
  color: var(--color-text);
  border-color: var(--color-border);
  box-shadow: var(--color-card-shadow);
  max-width: calc(100vw - 16px);
  max-height: calc(100dvh - 16px);
  overflow: auto;
  overscroll-behavior: contain;
}

.desktop-taskbar {
  position: absolute;
  inset: auto 0 0;
  z-index: 9999;
  display: flex;
  align-items: center;
  gap: 6px;
  height: calc(56px + env(safe-area-inset-bottom));
  padding: 4px max(10px, env(safe-area-inset-right)) calc(4px + env(safe-area-inset-bottom))
    max(12px, env(safe-area-inset-left));
  background: var(--desktop-chrome);
  border-top: 1px solid var(--desktop-border);
  box-shadow: var(--color-card-shadow);
  color: var(--desktop-text-primary);
  user-select: none;
  -webkit-user-select: none;
}

.chrome-button {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  cursor: pointer;
}

.chrome-button:hover:not(:disabled),
.chrome-button.is-active {
  background: var(--color-accent-soft);
  border-color: var(--desktop-border);
}

.chrome-button:focus-visible,
.show-desktop:focus-visible {
  outline: 2px solid var(--desktop-accent);
  outline-offset: -2px;
}

.chrome-button:disabled {
  cursor: not-allowed;
  color: var(--color-text-muted);
}

.taskbar-start {
  color: var(--desktop-accent);
}

.taskbar-separator {
  flex: none;
  width: 1px;
  height: 24px;
  background: var(--desktop-border);
  margin: 0 4px;
}

.taskbar-apps {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  gap: 4px;
  overflow-x: auto;
  scrollbar-width: none;
}

.taskbar-app-slot,
.taskbar-tray-slot {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  user-select: none;
  -webkit-user-select: none;
}

.taskbar-tray-region {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.taskbar-app {
  width: 44px;
}

.taskbar-app.is-running::after {
  position: absolute;
  content: '';
  height: 3px;
  width: 8px;
  bottom: 2px;
  border-radius: 2px;
  background: var(--color-text-muted);
}

.taskbar-app.is-active::after {
  width: 20px;
  background: var(--desktop-accent);
}

.instance-count,
.dirty-dot {
  position: absolute;
  top: 3px;
  right: 3px;
  border-radius: 4px;
  background: var(--color-accent);
  color: var(--color-on-accent);
  font-size: 10px;
  line-height: 14px;
  min-width: 14px;
  text-align: center;
}

.dirty-dot {
  min-width: 6px;
  height: 6px;
  top: 6px;
  right: 8px;
}

.taskbar-tray {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.tray-button {
  width: 36px;
  height: 40px;
}

.taskbar-clock {
  display: grid;
  flex: none;
  width: auto;
  min-width: 68px;
  height: 44px;
  text-align: right;
  line-height: 1.35;
  padding: 2px 8px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.taskbar-clock span {
  font-size: 11px;
  color: var(--color-text-secondary);
}

.desktop-calendar-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  color: var(--desktop-text-primary);
  user-select: none;
  -webkit-user-select: none;
}

.calendar-summary {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--color-border);
}

.calendar-clock {
  font-size: 22px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1.2;
}

.calendar-today {
  font-size: 12px;
  color: var(--color-text-secondary);
}

.calendar-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.calendar-month-label {
  font-size: 13px;
  font-weight: 600;
}

.calendar-nav-btns {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.calendar-nav-btn {
  min-height: 26px;
  padding: 2px 8px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-surface);
  color: var(--color-text);
  font-size: 12px;
  cursor: pointer;
}

.calendar-nav-btn:hover {
  background: var(--color-accent-soft);
  border-color: var(--color-border-hover);
}

.calendar-weekdays,
.calendar-grid {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 2px;
  text-align: center;
}

.calendar-weekdays span {
  font-size: 11px;
  font-weight: 600;
  color: var(--color-text-muted);
  padding: 4px 0;
}

.calendar-day {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 30px;
  border-radius: 4px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.calendar-day.is-outside {
  color: var(--color-text-muted);
  opacity: 0.55;
}

.calendar-day.is-today {
  background: var(--color-accent);
  color: var(--color-on-accent);
  font-weight: 700;
}

.show-desktop {
  align-self: stretch;
  flex: none;
  width: 8px;
  border: 0;
  border-left: 1px solid var(--desktop-border);
  background: transparent;
  margin-left: 2px;
  cursor: pointer;
}

.show-desktop:hover {
  background: var(--color-accent-soft);
}

.taskbar-window-list {
  display: grid;
  gap: 4px;
  color: var(--desktop-text-primary);
}

.taskbar-window-list > p {
  font-size: 12px;
  margin: 0;
  padding: 4px 8px 8px;
  color: var(--color-text-muted);
}

.taskbar-window-list button {
  display: flex;
  gap: 10px;
  align-items: center;
  text-align: left;
  border: 0;
  border-radius: 4px;
  padding: 8px;
  background: transparent;
  color: inherit;
  cursor: pointer;
}

.taskbar-window-list button:hover {
  background: var(--color-accent-soft);
}

.taskbar-window-list button:focus-visible {
  outline: 2px solid var(--color-border-hover);
  outline-offset: -2px;
  background: var(--color-accent-soft);
}

.taskbar-window-list span {
  min-width: 0;
  overflow-wrap: anywhere;
}

.taskbar-window-list small {
  display: block;
  font-size: 11px;
  color: var(--color-text-muted);
}

@media (max-width: 600px) {
  .desktop-taskbar {
    gap: 2px;
    padding-left: max(4px, env(safe-area-inset-left));
    padding-right: max(4px, env(safe-area-inset-right));
  }
  .taskbar-separator {
    margin: 0 2px;
  }
  .taskbar-apps { min-width:44px; }
  .taskbar-tray {
    max-width: min(96px, 22vw);
    overflow-x: auto;
  }
  .taskbar-clock {
    font-size: 11px;
    padding: 0 4px;
  }
  .taskbar-clock span {
    display: none;
  }
}
@media (pointer:coarse) {
  .tray-button, .taskbar-window-list button, .show-desktop { min-width:44px; min-height:44px; }
  .taskbar-apps, .taskbar-tray { touch-action:pan-x; }
}
</style>
