import { onBeforeUnmount, watch } from 'vue'
import { useDesktopStore } from '@/stores/desktop'
import { clearFileSessions, fileSessionFor } from '@/features/desktop/apps/fileSession'
import { sharedDesktopRuntime } from '@/features/desktop/runtime/DesktopRuntime'

/** Shared by website and standalone roots; no site navigation or identity logic. */
export function useDesktopFileSessions() {
  const store = useDesktopStore()
  watch(() => [store.configurationIdentity, store.desktopId, store.activeConnection?.connectionId] as const, clearFileSessions, { flush: 'sync' })
  watch(() => [store.desktopId, store.activeConnection?.connectionId, store.isConnected, store.activeConnection?.homePath] as const, ([desktopId, connectionId, connected, home]) => {
    if (desktopId && connectionId && connected) fileSessionFor(desktopId, connectionId).prefetch(home || null)
  }, { immediate: true })
  const stop = sharedDesktopRuntime.onEvent(frame => {
    if (frame.type !== 'operation.changed' || frame.connectionId !== store.activeConnection?.connectionId || !store.desktopId || !frame.connectionId || (frame.desktopId && frame.desktopId !== store.desktopId) || !['file.create', 'file.save', 'file.upload'].includes(String(frame.payload.kind || ''))) return
    const result = frame.payload.result as Record<string, unknown> | undefined
    const metadata = frame.payload.metadata as Record<string, unknown> | undefined
    const path = result?.path || metadata?.path
    if (typeof path !== 'string') return
    const session = fileSessionFor(store.desktopId, frame.connectionId)
    if (frame.payload.state === 'succeeded') void session.reconcile(path)
    else if (frame.payload.state === 'unknown') session.stalePaths.add(path.slice(0, path.lastIndexOf('/')) || '/')
  })
  onBeforeUnmount(() => { stop(); clearFileSessions() })
}
