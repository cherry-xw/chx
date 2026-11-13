import { CloudDesktopTransport } from '@/features/desktop/transport/cloud'
import { ExtensionDesktopTransport } from '@/features/desktop/transport/extension'
export type { DesktopTransport, ControlSocket } from './types'
export const cloudDesktopTransport = new CloudDesktopTransport()
export function createLocalDesktopTransport() {
  return new ExtensionDesktopTransport(typeof __DESKTOP_LOCAL_CONFIG__ === 'undefined' ? null : __DESKTOP_LOCAL_CONFIG__)
}
