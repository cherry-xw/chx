import { computed, ref } from 'vue'
import { transferApi, type Signal } from '@/api/transfer'
import { fileChannel, likelyLan, validFile } from './channel'

export function useDirect(self: () => string, notice: (message: string) => void) {
  const target = ref('')
  const state = ref<'idle' | 'connecting' | 'direct' | 'lan' | 'closed'>('idle')
  const ready = computed(() => state.value === 'direct' || state.value === 'lan')
  const sending = ref(false)
  const receiving = ref(false)
  const downloads = ref<{ name: string; url: string; image: boolean }[]>([])
  let pc: RTCPeerConnection | undefined
  let files: ReturnType<typeof fileChannel> | undefined
  let call = ''
  let timeout: ReturnType<typeof setTimeout>
  let check: ReturnType<typeof setInterval>

  function forget(url?: string) {
    downloads.value = downloads.value.filter(item => {
      if (url && url !== item.url) return true
      URL.revokeObjectURL(item.url)
      return false
    })
  }
  function close(reason = '') {
    const old = pc
    pc = undefined
    clearTimeout(timeout)
    clearInterval(check)
    files?.close()
    files = undefined
    old?.close()
    target.value = ''
    state.value = reason ? 'closed' : 'idle'
    if (sending.value || receiving.value) notice('文件传输中断，请重新发送')
    else if (reason) notice(reason)
    sending.value = receiving.value = false
  }
  function attach(connection: RTCPeerConnection, channel: RTCDataChannel) {
    if (pc !== connection || files) return channel.close()
    async function inspect() {
      try {
        const stats = await connection.getStats()
        if (connection === pc && ready.value) state.value = likelyLan(stats) ? 'lan' : 'direct'
      } catch {
        if (connection === pc && ready.value) state.value = 'direct'
      }
    }
    files = fileChannel(channel, {
      connected() {
        clearTimeout(timeout)
        clearInterval(check)
        state.value = 'direct'
        void inspect()
        check = setInterval(inspect, 5000)
      },
      failed: () => close('直连已断开，请重新连接'),
      progress(label, incoming) {
        if (incoming) receiving.value = true
        notice(label)
      },
      received(name, blob) {
        receiving.value = false
        const ext = name.split('.').pop()?.toLowerCase()
        const image = ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'webp'
        const type = image ? `image/${ext === 'jpg' ? 'jpeg' : ext}` : 'application/octet-stream'
        downloads.value.unshift({ name, image, url: URL.createObjectURL(blob.slice(0, blob.size, type)) })
        notice('文件已接收，请及时下载')
      },
      delivered(filename) {
        sending.value = false
        notice(`${filename} 已送达`)
        void transferApi.save(self(), crypto.randomUUID(), { filename }).catch(() => {
          if (connection === pc) notice('文件已送达，文件名未能同步')
        })
      }
    })
  }

  async function connect(to: string, offer?: Signal) {
    if (!self() || !to || sending.value || receiving.value) return
    close()
    notice('')
    target.value = to
    state.value = 'connecting'
    let connection: RTCPeerConnection
    try {
      call = offer?.call ?? crypto.randomUUID()
      connection = new RTCPeerConnection({ iceServers: [] })
    } catch { return close('浏览器不支持直传，请使用 HTTPS 和新版浏览器') }
    pc = connection
    timeout = setTimeout(() => close('直连超时，请检查网络后重试'), 20000)
    connection.onconnectionstatechange = () => {
      if (connection === pc && ['failed', 'closed', 'disconnected'].includes(connection.connectionState)) close('直连已断开')
    }
    connection.oniceconnectionstatechange = () => {
      if (connection === pc && ready.value) state.value = 'direct'
    }
    try {
      if (offer) {
        connection.ondatachannel = e => attach(connection, e.channel)
        await connection.setRemoteDescription({ type: 'offer', sdp: offer.sdp })
      } else attach(connection, connection.createDataChannel('transfer'))
      if (pc !== connection) return
      await connection.setLocalDescription()
      // Exchange a single complete SDP per side instead of trickling candidates.
      if (connection.iceGatheringState !== 'complete') {
        await new Promise<void>(resolve => {
          const limit = setTimeout(resolve, 4000)
          connection.onicegatheringstatechange = () => {
            if (connection.iceGatheringState === 'complete') {
              clearTimeout(limit)
              resolve()
            }
          }
        })
      }
      if (connection === pc) await transferApi.signal(self(), to, call, offer ? 'answer' : 'offer', connection.localDescription?.sdp)
    } catch { if (connection === pc) close('直连协商失败，请重试') }
  }

  async function signal(event: Signal) {
    if (event.kind === 'offer') {
      if (pc && !(target.value === event.from && state.value === 'connecting' && self() > event.from)) {
        try { await transferApi.signal(self(), event.from, event.call, 'close') }
        catch { notice('未能通知对方设备正忙') }
        return
      }
      return connect(event.from, event)
    }
    if (!pc || target.value !== event.from || call !== event.call) return
    if (event.kind === 'close') return close('目标设备正忙或已断开')
    const current = pc
    try { await current.setRemoteDescription({ type: 'answer', sdp: event.sdp }) }
    catch { if (current === pc) close('直连协商失败') }
  }

  function send(file: File) {
    if (!files || !ready.value) return notice('请先连接接收设备')
    if (!validFile(file.name, file.size)) return notice('请检查文件名和大小，单文件最大 100 MiB')
    if (sending.value) return notice('请等待当前文件送达')
    sending.value = true
    void files.send(file)
  }
  return { state, ready, sending, receiving, downloads, target, forget, close, connect, signal, send }
}
