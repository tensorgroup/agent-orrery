// Joins output pieces into lines. A piece ends where the child's write ended, not at a line end.

const PARTIAL_MAX = 64 * 1024

export class LineBuffer {
  private partial = ''
  /** True while the buffer drops the rest of a line that went over the limit. */
  private isDropping = false

  /** Add one piece. Return the complete lines in it, without line ends. */
  push(text: string): string[] {
    const parts = (this.partial + text).split('\n')
    this.partial = parts.pop() ?? ''
    const lines: string[] = []
    for (const part of parts) {
      if (this.isDropping) {
        // This part is the end of the long line. Drop it.
        this.isDropping = false
        continue
      }
      lines.push(part.endsWith('\r') ? part.slice(0, -1) : part)
    }
    if (this.partial.length > PARTIAL_MAX) {
      this.partial = ''
      this.isDropping = true
    }
    return lines
  }
}
