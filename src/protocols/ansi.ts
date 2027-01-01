/** Colours are 'a0'–'a15' for the theme palette, or '#rrggbb'. */
export interface TextStyle {
  fg?: string
  bg?: string
  bold?: boolean
  dim?: boolean
  italic?: boolean
  underline?: boolean
  inverse?: boolean
}
export interface Span {
  at: number
  end: number
  style: TextStyle
}

const hex2 = (n: number) => n.toString(16).padStart(2, '0')
const rgb = (r: number, g: number, b: number) => '#' + hex2(r) + hex2(g) + hex2(b)
function indexed(n: number) {
  if (n < 16) return 'a' + n
  if (n >= 232) return rgb(...(Array(3).fill(8 + (n - 232) * 10) as [number, number, number]))
  const level = (v: number) => (v ? 55 + v * 40 : 0)
  const cube = n - 16
  return rgb(level(Math.floor(cube / 36)), level(Math.floor(cube / 6) % 6), level(cube % 6))
}
const byte = (n: number) => n >= 0 && n <= 255

export function applySgr(style: TextStyle, params: string): TextStyle {
  let next = { ...style }
  const codes = params.split(/[;:]/).map((v) => Number(v || 0))
  for (let i = 0; i < codes.length; i++) {
    const n = codes[i]
    if (n === 0) next = {}
    else if (n === 1) next.bold = true
    else if (n === 2) next.dim = true
    else if (n === 3) next.italic = true
    else if (n === 4) next.underline = true
    else if (n === 7) next.inverse = true
    else if (n === 22) {
      delete next.bold
      delete next.dim
    } else if (n === 23) delete next.italic
    else if (n === 24) delete next.underline
    else if (n === 27) delete next.inverse
    else if (n >= 30 && n <= 37) next.fg = 'a' + (n - 30)
    else if (n >= 90 && n <= 97) next.fg = 'a' + (n - 82)
    else if (n >= 40 && n <= 47) next.bg = 'a' + (n - 40)
    else if (n >= 100 && n <= 107) next.bg = 'a' + (n - 92)
    else if (n === 39) delete next.fg
    else if (n === 49) delete next.bg
    else if (n === 38 || n === 48) {
      const key = n === 38 ? 'fg' : 'bg'
      if (codes[i + 1] === 5 && byte(codes[i + 2])) {
        next[key] = indexed(codes[i + 2])
        i += 2
      } else if (codes[i + 1] === 2 && codes.slice(i + 2, i + 5).filter(byte).length === 3) {
        next[key] = rgb(codes[i + 2], codes[i + 3], codes[i + 4])
        i += 4
      } else break
    }
  }
  return next
}

// A device at the wrong baud rate also produces ESC bytes. Nothing longer than this is swallowed.
const MAX_SEQUENCE = 256
/** Takes escape sequences out of a stream of text and keeps the colours. Sequences may be split
 * across calls. The colour carries over to the next call, as on a real terminal. */
export class Ansi {
  private style: TextStyle = {}
  private held = ''

  feed(input: string): { text: string; spans?: Span[] } {
    if (!this.held && !input.includes('\x1b')) return this.plain(input)
    const source = this.held + input
    this.held = ''
    const spans: Span[] = []
    let text = ''
    const add = (part: string) => {
      if (!part) return
      if (Object.keys(this.style).length)
        spans.push({ at: text.length, end: text.length + part.length, style: this.style })
      text += part
    }
    let i = 0
    while (i < source.length) {
      const esc = source.indexOf('\x1b', i)
      if (esc < 0) {
        add(source.slice(i))
        break
      }
      add(source.slice(i, esc))
      const rest = source.slice(esc, esc + MAX_SEQUENCE)
      const found =
        /^\x1b\[([0-?]*)[ -/]*([@-~])/.exec(rest) ??
        /^\x1b[\]PX^_][^\x07\x1b\n]*(?:\x07|\x1b\\)/.exec(rest) ??
        /^\x1b[ -/]+[0-~]/.exec(rest) ??
        /^\x1b[0-OQ-WYZ\\`-~]/.exec(rest)
      if (found) {
        if (found[2] === 'm' && !/[<-?]/.test(found[1])) this.style = applySgr(this.style, found[1])
        i = esc + found[0].length
      } else if (
        rest.length < MAX_SEQUENCE &&
        /^\x1b(?:\[[0-?]*[ -/]*|[\]PX^_][^\x07\x1b\n]*\x1b?|[ -/]*)$/.test(rest)
      ) {
        this.held = rest
        break
      } else {
        add('\x1b')
        i = esc + 1
      }
    }
    return spans.length ? { text, spans } : { text }
  }
  private plain(text: string) {
    if (!text || !Object.keys(this.style).length) return { text }
    return { text, spans: [{ at: 0, end: text.length, style: this.style }] }
  }
}
