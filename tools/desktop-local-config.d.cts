export interface DesktopLocalPublicConfig {
  bridgeVersion: 1
  extensionPublicKey: string
  extensionId: string
  allowedWebOrigins: readonly string[]
  defaultPort: number
  websiteUrl: string
}
export const DEFAULT_CONFIG: string
export function loadPublicConfig(filename?: string): { config: Readonly<DesktopLocalPublicConfig>; sourceSHA256: string }
export function validatePublicConfig(value: unknown): Readonly<DesktopLocalPublicConfig>
