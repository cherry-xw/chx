export type CloseSource =
  | 'window-close'
  | 'disconnect'
  | 'switch-profile'
  | 'route-leave'
  | 'logout'

export interface CloseGuardItem {
  id: string
  kind: 'dirty-editor' | 'active-transfer' | 'active-terminal' | 'active-system' | 'pending-upload' | 'active-file-write'
  title: string
  detail: string
  canSaveBeforeClose?: boolean
  onSaveAndContinue?: () => Promise<boolean>
}

export interface CloseResolution {
  allowed: boolean
  action: 'proceed' | 'saved-and-proceed' | 'cancelled'
}

export type CloseConfirmationHandler = (payload: {
  source: CloseSource
  items: CloseGuardItem[]
}) => Promise<CloseResolution>

let activeConfirmationHandler: CloseConfirmationHandler | null = null

export function registerCloseConfirmationHandler(handler: CloseConfirmationHandler | null) {
  activeConfirmationHandler = handler
}

export async function runUnifiedCloseGuard(
  source: CloseSource,
  items: CloseGuardItem[]
): Promise<CloseResolution> {
  if (!items || items.length === 0) {
    return { allowed: true, action: 'proceed' }
  }
  if (activeConfirmationHandler) {
    return activeConfirmationHandler({ source, items })
  }
  // Fallback if no custom modal handler is mounted
  if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
    const names = items.map((i) => `• ${i.title}（${i.detail}）`).join('\n')
    const confirmed = window.confirm(`存在未保存修改或进行中任务：\n${names}\n确定继续并丢弃/中断吗？`)
    return {
      allowed: confirmed,
      action: confirmed ? 'proceed' : 'cancelled'
    }
  }
  return { allowed: false, action: 'cancelled' }
}
