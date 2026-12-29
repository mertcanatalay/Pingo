import type { SseEvent } from './types'

/** WHATWG "event stream" kurallarına göre, parça parça gelen metni olaylara ayırır. */
export class SseParser {
  private buffer = ''
  private first = true
  private data: string[] = []
  private event = ''
  private id = ''

  get pending() { return this.buffer.length + this.data.reduce((n, d) => n + d.length, 0) }

  push(chunk: string): Omit<SseEvent, 'time'>[] {
    if (this.first && chunk) {
      if (chunk.startsWith('\uFEFF')) chunk = chunk.slice(1)
      this.first = false
    }
    this.buffer += chunk
    const out: Omit<SseEvent, 'time'>[] = []
    let start = 0
    const re = /\r\n|\n|\r/g
    for (let m = re.exec(this.buffer); m; m = re.exec(this.buffer)) {
      // Sondaki \r, sonraki parçada \n ile tamamlanabilir.
      if (m[0] === '\r' && re.lastIndex === this.buffer.length) break
      this.line(this.buffer.slice(start, m.index), out)
      start = re.lastIndex
    }
    this.buffer = this.buffer.slice(start)
    return out
  }

  private line(line: string, out: Omit<SseEvent, 'time'>[]) {
    if (!line) {
      if (this.data.length) out.push({ event: this.event || 'message', data: this.data.join('\n'), ...(this.id ? { id: this.id } : {}) })
      this.data = []
      this.event = ''
      return
    }
    const i = line.indexOf(':')
    if (i === 0) return
    const field = i < 0 ? line : line.slice(0, i)
    const value = i < 0 ? '' : line.slice(i + 1).replace(/^ /, '')
    if (field === 'data') this.data.push(value)
    else if (field === 'event') this.event = value
    else if (field === 'id' && !value.includes('\0')) this.id = value
  }
}
