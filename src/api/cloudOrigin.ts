// Keep development proxies and standalone local builds on their own origin.
export const cloudOrigin = import.meta.env?.PROD && location.origin === 'https://www.xcherry.top'
  ? 'https://service.xcherry.top'
  : ''

export function cloudSocketHost(pageHost: string) {
  return cloudOrigin ? new URL(cloudOrigin).host : pageHost
}
