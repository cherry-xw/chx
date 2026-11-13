/** ACK only contiguous bytes actually consumed by xterm's parser. */
export class TerminalOutputTracker {
  private sequence = 0
  private bytes = 0

  accept(sequence: number, length: number): number {
    if (!Number.isSafeInteger(sequence) || sequence !== this.sequence + 1 || !Number.isSafeInteger(length) || length < 0) {
      throw new Error('终端输出序列缺失，已停止输入；请关闭并重新打开终端。')
    }
    this.sequence = sequence
    this.bytes += length
    return this.bytes
  }
}
