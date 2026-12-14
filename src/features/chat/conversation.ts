export type ChatStepState = 'running' | 'completed' | 'empty' | 'failed' | 'stopped' | 'interrupted'
export type ChatTurnState = Exclude<ChatStepState, 'empty'>

export interface ChatContextEstimate {
  tokens: number
  limit: number
}

export const sentTimeFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
})

export interface ChatStep {
  id: string
  title: string
  summary: string
  state: ChatStepState
  live?: boolean
  detail?: string
  sources?: { title: string; url?: string }[]
}

export interface ChatTurn {
  id: string
  attemptId?: string
  parentId: string | null
  question: string
  images?: ChatImage[]
  sentAt?: number | null
  contextEstimate?: ChatContextEstimate | null
  answer: string
  thinking?: string
  state: ChatTurnState
  steps: ChatStep[]
  modelLabel?: string
  errorCode?: string | null
  omittedTurns?: number
}

export interface ChatPendingQuestion {
  id: string
  parentId: string | null
  text: string
  accepted?: boolean
}

interface ChatOption {
  id: string
  label: string
}

export interface ChatComposerOptions {
  sendBlocked?: boolean
  imageLimits?: ChatImageLimits
  draftImages?: readonly ChatDraftImage[]
  imageIssue?: string
  capabilitiesState: 'loading' | 'error' | 'ready'
  models: readonly (ChatOption & { thinking: readonly ChatOption[]; image?: boolean })[]
  modelId: string | null
  thinkingId: string | null
  searchAvailable: boolean
  search: boolean
  maxLength: number
  locked: boolean
  stopping: boolean
}

export const stateLabels: Record<ChatStepState, string> = {
  running: '进行中',
  completed: '已完成',
  empty: '无结果',
  failed: '失败',
  stopped: '已停止',
  interrupted: '已中断'
}

export function getConversationPath(turns: readonly ChatTurn[], selectedId: string | null) {
  const byId = new Map(turns.map((turn) => [turn.id, turn]))
  const seen = new Set<string>()
  const path: ChatTurn[] = []
  let id = selectedId
  while (id !== null) {
    const turn = byId.get(id)
    if (!turn || seen.has(id)) return []
    seen.add(id)
    path.push(turn)
    id = turn.parentId
  }
  return path.reverse()
}

export function publicSourceHref(value: string | undefined) {
  if (!value) return undefined
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    if (url.username || url.password) return undefined
    return url.href
  } catch {
    return undefined
  }
}
import type { ChatImage, ChatImageLimits } from '@/api/chat'

export interface ChatImagePreview {
  image?: ChatImage
  name: string
  url?: string
  conversationId?: string
}

export interface ChatDraftImage extends ChatImagePreview {
  key: string
  state: 'uploading' | 'ready' | 'failed'
  progress?: number
  error?: string
}
