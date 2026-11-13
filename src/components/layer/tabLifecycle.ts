export interface TabLifecycle {
  prepare: () => Promise<boolean>
  release: () => Promise<void>
}

const lifecycles = new Map<string, TabLifecycle>()

export function registerTabLifecycle(name: string, lifecycle: TabLifecycle) {
  lifecycles.set(name, lifecycle)
  return () => { if (lifecycles.get(name) === lifecycle) lifecycles.delete(name) }
}

export function getTabLifecycle(name: string) { return lifecycles.get(name) }
