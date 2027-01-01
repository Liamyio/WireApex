import { encodeText } from '../protocols/encoding'

const HOST = '\x1b[1;32mroot@mock-board\x1b[0m:\x1b[1;34m~\x1b[0m# '
const commands = ['help', 'ls', 'log', 'echo', 'gbk', 'top', 'clear', 'reboot']
const boot = [
  'U-Boot 2026.10 (Mock)',
  '\x1b[0;32mI (312) boot: chip revision v3.1\x1b[0m',
  '\x1b[0;33mW (328) boot: 模拟设备，仅供练习\x1b[0m',
  '',
  '输入 help 查看命令，按 Tab 补全。',
]

/** A small line editor and a few commands, to try the command line without hardware. */
export class MockShell {
  private line = ''
  private at = 0
  private history: string[] = []
  private cursor = 0
  private held = ''
  private chars = new TextDecoder()
  private running?: ReturnType<typeof setInterval>
  constructor(private emit: (data: Uint8Array) => void) {}

  private print(text: string) {
    this.emit(encodeText(text))
  }
  boot() {
    this.stop()
    this.line = this.held = ''
    this.at = 0
    this.print(boot.join('\r\n') + '\r\n' + HOST)
  }
  stop() {
    clearInterval(this.running)
    this.running = undefined
  }
  feed(data: Uint8Array) {
    const input = this.held + this.chars.decode(data, { stream: true })
    this.held = ''
    for (const key of input.match(/\x1b(?:[[O][0-9;]*[A-Za-z~]?)?|[\s\S]/g) ?? []) {
      if (/^\x1b(?:[[O][0-9;]*)?$/.test(key)) this.held = key
      else this.key(key)
    }
  }
  private replace(line: string) {
    this.print((this.at ? `\x1b[${this.at}D` : '') + '\x1b[K' + line)
    this.line = line
    this.at = line.length
  }
  private key(key: string) {
    if (this.running) {
      if (key !== '\x03') return
      this.stop()
      return this.print('^C\r\n' + HOST)
    }
    const { line, at } = this
    const step = key.at(-1)
    if (key === '\r' || key === '\n') {
      if (key === '\n' && !line) return
      this.print('\r\n')
      this.line = ''
      this.at = 0
      if (line.trim() && this.history.at(-1) !== line) this.history.push(line)
      this.cursor = this.history.length
      this.run(line.trim())
    } else if (key === '\x03') {
      this.line = ''
      this.at = 0
      this.print('^C\r\n' + HOST)
    } else if (key === '\t') {
      const found = commands.filter((c) => c.startsWith(line))
      if (found.length === 1) this.replace(found[0] + ' ')
      else if (found.length) this.print(`\r\n${found.join('  ')}\r\n${HOST}${line}`)
    } else if (key === '\x7f' || key === '\b') {
      if (!at) return
      this.line = line.slice(0, at - 1) + line.slice(at)
      this.at--
      const rest = line.slice(at)
      this.print('\b\x1b[K' + rest + (rest ? `\x1b[${rest.length}D` : ''))
    } else if (key[0] === '\x1b') {
      if (step === 'A' || step === 'B') {
        this.cursor = Math.min(this.history.length, Math.max(0, this.cursor + (step === 'A' ? -1 : 1)))
        this.replace(this.history[this.cursor] ?? '')
      } else if (step === 'C' && at < line.length) {
        this.at++
        this.print('\x1b[C')
      } else if (step === 'D' && at) {
        this.at--
        this.print('\x1b[D')
      }
    } else if (key >= ' ') {
      const rest = line.slice(at)
      this.line = line.slice(0, at) + key + rest
      this.at += key.length
      this.print(key + rest + (rest ? `\x1b[${rest.length}D` : ''))
    }
  }
  private run(line: string) {
    const [name, ...rest] = line.split(/\s+/)
    if (name === 'reboot') return this.boot()
    if (name === 'top') {
      let n = 0
      const tick = () => this.print(`\rcpu ${String((n++ * 7) % 100).padStart(2)}%  按 Ctrl+C 停止\x1b[K`)
      tick()
      this.running = setInterval(tick, 300)
      return
    }
    if (name === 'gbk') {
      this.emit(encodeText('这一行是 GBK 编码\r\n', 'gbk'))
      return this.print(HOST)
    }
    const output: Record<string, string> = {
      '': '',
      clear: '\x1b[2J\x1b[H',
      echo: rest.join(' ') + '\r\n',
      help: commands.join('  ') + '\r\n',
      ls: '\x1b[1;34mapp\x1b[0m  \x1b[1;32mrun.sh\x1b[0m  config.txt\r\n',
      log:
        '\x1b[0;32mI (1024) wifi: connected\x1b[0m\r\n' +
        '\x1b[0;33mW (1100) sensor: retry 1\x1b[0m\r\n' +
        '\x1b[0;31mE (1210) sensor: timeout\x1b[0m\r\n',
      stty: '',
    }
    this.print((output[name] ?? `${name}: command not found\r\n`) + HOST)
  }
}
