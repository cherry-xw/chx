export const maxBytes = 100 * 1024 * 1024
const chunkSize = 16384

function privateHost(candidate?: { candidateType: string; address?: string }) {
  if (candidate?.candidateType !== 'host' || !candidate.address) return false
  const address = candidate.address
  if (/^f[cd][\da-f]{2}:/i.test(address)) return true
  const parts = address.split('.')
  if (parts.length !== 4 || parts.some(p => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return false
  const [a, b] = parts.map(Number)
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
}

export function likelyLan(stats: RTCStatsReport): boolean {
  for (const transport of stats.values()) {
    if (transport.type !== 'transport' || !transport.selectedCandidatePairId) continue
    const pair = stats.get(transport.selectedCandidatePairId)
    return pair?.state === 'succeeded' && privateHost(stats.get(pair.localCandidateId)) && privateHost(stats.get(pair.remoteCandidateId))
  }
  return false
}

export function validFile(name: string, size: number) {
  return typeof name === 'string' && !!name.trim() && name.length <= 255 &&
    !/[\/\\]/.test(name) && !Array.from(name).some(c => c.charCodeAt(0) < 32) &&
    Number.isSafeInteger(size) && size >= 0 && size <= maxBytes
}

interface Handlers {
  connected: () => void
  progress: (label: string, incoming: boolean) => void
  received: (name: string, blob: Blob) => void
  delivered: (name: string) => void
  failed: () => void
}

// An ordered, reliable channel carries one file in each direction at a time.
export function fileChannel(channel: RTCDataChannel, handlers: Handlers) {
  let incoming: { name: string; size: number; bytes: number; chunks: ArrayBuffer[] } | undefined
  let outgoing: File | undefined
  let awaitingAck = false
  let verified = false
  let closed = false
  let timer: ReturnType<typeof setTimeout>
  function touch() {
    clearTimeout(timer)
    if (incoming || outgoing) timer = setTimeout(handlers.failed, 60000)
  }
  function receive(data: string | ArrayBuffer) {
    if (data === 'ping') return channel.send('pong')
    if (data === 'pong') {
      verified = true
      handlers.connected()
      return
    }
    if (!verified) throw new Error('未验证通道')
    if (data === 'ack' && outgoing && awaitingAck) {
      const name = outgoing.name
      outgoing = undefined
      awaitingAck = false
      touch()
      handlers.delivered(name)
    } else if (data === 'end' && incoming && incoming.bytes === incoming.size) {
      const { name, chunks } = incoming
      incoming = undefined
      touch()
      handlers.received(name, new Blob(chunks))
      channel.send('ack')
    } else if (typeof data === 'string' && !incoming && data.length <= 2048) {
      const { name, size } = JSON.parse(data)
      if (!validFile(name, size)) throw new Error('无效文件')
      incoming = { name, size, bytes: 0, chunks: [] }
      handlers.progress(`正在接收 ${name}`, true)
      touch()
    } else if (data instanceof ArrayBuffer && incoming && data.byteLength && data.byteLength <= chunkSize &&
      incoming.bytes + data.byteLength <= incoming.size && incoming.chunks.length < maxBytes / chunkSize) {
      incoming.bytes += data.byteLength
      incoming.chunks.push(data)
      touch()
    } else throw new Error('直传数据不完整')
  }
  channel.binaryType = 'arraybuffer'
  channel.bufferedAmountLowThreshold = 128 * 1024
  channel.onopen = () => channel.send('ping')
  channel.onclose = channel.onerror = handlers.failed
  channel.onmessage = ({ data }) => {
    try { receive(data) } catch { handlers.failed() }
  }
  async function send(file: File) {
    if (!verified || outgoing || !validFile(file.name, file.size)) return
    outgoing = file
    touch()
    try {
      channel.send(JSON.stringify({ name: file.name, size: file.size }))
      for (let offset = 0; offset < file.size; offset += chunkSize) {
        if (channel.bufferedAmount > 512 * 1024) {
          await new Promise<void>(resolve => { channel.onbufferedamountlow = () => resolve() })
        }
        if (closed) return
        const chunk = await file.slice(offset, offset + chunkSize).arrayBuffer()
        if (closed) return
        channel.send(chunk)
        touch()
        handlers.progress(`发送中 ${Math.floor((offset + chunk.byteLength) / file.size * 100)}%`, false)
      }
      awaitingAck = true
      channel.send('end')
    } catch { if (!closed) handlers.failed() }
  }
  return {
    send,
    close() {
      closed = true
      clearTimeout(timer)
      incoming = outgoing = undefined
      channel.onclose = channel.onerror = channel.onmessage = channel.onopen = null
      channel.onbufferedamountlow?.(new Event('bufferedamountlow'))
      channel.close()
    }
  }
}
