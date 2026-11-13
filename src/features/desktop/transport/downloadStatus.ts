import type { OperationDto } from '@/api/desktop'
import type { BrowserDownloadState } from '@/api/desktopBridge'

/** Browser acceptance/completion never overrides a core failure or proves a disk hash. */
export function localDownloadSummary(operation: OperationDto, browser?: BrowserDownloadState): string {
  if (browser?.source === 'file-system') {
    if (operation.error || operation.state === 'failed' || operation.result?.sourceChanged || operation.result?.warning) return '核心下载失败或源文件有变化；不能视为成功，请核对并删除可能不完整的文件。'
    if (browser.state === 'interrupted' || browser.state === 'unknown') return browser.error || '文件保存中断或结果未知，请核对目标文件与核心任务。'
    if (operation.state === 'cancelled') return '核心下载已取消；请核对目标文件，已保存内容不会自动删除。'
    if (browser.state === 'complete') return operation.state === 'sent-to-browser' || operation.state === 'succeeded'
      ? '文件写入已完成，核心发送正常；未进行落盘哈希校验。'
      : '文件写入已完成，核心结果待核对，请刷新任务。'
    return `正在流式保存${browser.bytesReceived === undefined ? '' : `，已写入 ${browser.bytesReceived} 字节`}；核心结果单独核对。`
  }
  if (operation.error || operation.state === 'failed' || operation.result?.sourceChanged || operation.result?.warning) return '下载未正常完成或源文件已变化；即使浏览器显示完成也不能视为成功。请核对并自行删除可能的错误正文文件。'
  if (browser?.state === 'interrupted') return `浏览器下载已中断${browser.error ? `（${browser.error}）` : ''}；核心任务结果请另行核对。`
  if (operation.state === 'cancelled') return '核心下载任务已取消；浏览器中已保存的文件不会自动删除。'
  if (browser?.state === 'complete') return operation.state === 'sent-to-browser'
    ? '浏览器报告已完成，核心已发送且未报告源文件变化；未进行落盘哈希校验。'
    : '浏览器报告已保存，核心结果待核对。请刷新任务；票据错误正文也可能被浏览器保存，不能据此认定下载成功。'
  if (browser?.state === 'in_progress') return `浏览器正在下载${browser.bytesReceived === undefined ? '' : `，已接收 ${browser.bytesReceived} 字节`}。`
  return '下载结果待在浏览器下载记录中核对；不会自动重复消费票据。'
}
