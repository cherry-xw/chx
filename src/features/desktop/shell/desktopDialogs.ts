import { ref } from 'vue'
import { ElMessageBox } from 'element-plus'
import type { ElMessageBoxOptions } from 'element-plus'
import 'element-plus/es/components/message-box/style/css'

// Static MessageBox calls do not inherit the desktop's ConfigProvider.
// Serialize them and keep their modal layer above windows and the taskbar.
export const desktopModalActive = ref(false)
let queue = Promise.resolve()

function enqueue<T>(open: () => Promise<T>): Promise<T> {
  const result = queue.then(async () => {
    desktopModalActive.value = true
    try { return await open() }
    finally { desktopModalActive.value = false }
  })
  queue = result.then(() => {}, () => {})
  return result
}

export const desktopMessageBox = {
  confirm(message: string, title: string, options: ElMessageBoxOptions = {}) {
    return enqueue(() => ElMessageBox.confirm(message, title, { ...options, modalClass: 'chery-desktop-message-modal' }))
  },
  alert(message: string, title: string, options: ElMessageBoxOptions = {}) {
    return enqueue(() => ElMessageBox.alert(message, title, { ...options, modalClass: 'chery-desktop-message-modal' }))
  },
  prompt(message: string, title: string, options: ElMessageBoxOptions = {}) {
    return enqueue(() => ElMessageBox.prompt(message, title, { ...options, modalClass: 'chery-desktop-message-modal' }))
  }
}
