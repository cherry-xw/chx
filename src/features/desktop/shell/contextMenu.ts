import { ref } from 'vue'

export interface DesktopContextMenuItem {
  id: string
  label: string
  icon?: string
  shortcut?: string
  checked?: boolean
  disabled?: boolean
  disabledReason?: string
  danger?: boolean
  dividerAfter?: boolean
  children?: DesktopContextMenuItem[]
  action?: () => unknown | Promise<unknown>
}

export type DesktopContextMenuQuickAction = Pick<DesktopContextMenuItem,
  'id' | 'label' | 'disabled' | 'disabledReason' | 'danger' | 'action'
> & { icon: string }

export interface DesktopContextMenuState {
  visible: boolean
  x: number
  y: number
  title?: string
  quickActions?: DesktopContextMenuQuickAction[]
  items: DesktopContextMenuItem[]
  returnFocusEl: HTMLElement | null
}

const state = ref<DesktopContextMenuState>({
  visible: false,
  x: 0,
  y: 0,
  title: undefined,
  items: [],
  returnFocusEl: null
})

export function useDesktopContextMenu() {
  return state
}

export function openDesktopContextMenu(options: {
  x: number
  y: number
  title?: string
  quickActions?: DesktopContextMenuQuickAction[]
  items: DesktopContextMenuItem[]
  returnFocusEl?: HTMLElement | null
}) {
  if (!options.items.length && !options.quickActions?.length) {
    closeDesktopContextMenu()
    return
  }
  const active =
    options.returnFocusEl !== undefined
      ? options.returnFocusEl
      : typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
  state.value = {
    visible: true,
    x: options.x,
    y: options.y,
    title: options.title,
    quickActions: options.quickActions,
    items: options.items,
    returnFocusEl: active
  }
}

export function closeDesktopContextMenu(restoreFocus = false) {
  const prevFocus = state.value.returnFocusEl
  state.value = {
    visible: false,
    x: 0,
    y: 0,
    title: undefined,
    items: [],
    returnFocusEl: null
  }
  if (restoreFocus && prevFocus && prevFocus.isConnected) {
    prevFocus.focus({ preventScroll: true })
  }
}
