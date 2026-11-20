export const terminalDirectoryOsc = 7774

export function directoryCommand(nonce: string): string {
  if (!/^[0-9a-f]{32}$/.test(nonce)) throw new Error('无效的终端目录读取标记')
  // Transmit encoded bytes rather than allowing path characters into the terminal's control stream.
  return `printf '\\033]${terminalDirectoryOsc};${nonce};%s\\007' "$(command pwd -P | od -An -v -tx1 | tr -d ' \\n')"\r`
}

export function directoryReply(data: string, nonce: string): string | null {
  if (!data.startsWith(`${nonce};`)) return null
  const hex = data.slice(nonce.length + 1)
  if (hex.length > 8194 || !/^(?:[0-9a-f]{2})+0a$/.test(hex)) throw new Error('无法取得有效的终端目录')
  const bytes = Uint8Array.from(hex.slice(0, -2).match(/../g) || [], (pair) => parseInt(pair, 16))
  const path = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  if (!path.startsWith('/') || path.trimEnd() !== path || /[\u0000-\u001f\u007f\ufffd]/.test(path)) {
    throw new Error('终端返回的路径无法在目录树中打开')
  }
  return path
}
