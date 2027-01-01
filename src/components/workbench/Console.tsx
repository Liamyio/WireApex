import { Component, useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { CircleAlert, Keyboard, RotateCcw, Scaling, Square } from 'lucide-react'
import '@xterm/xterm/css/xterm.css'
import { connected, type RawListener } from '../../services/session'
import { eol } from '../../protocols/raw'
import { tip, why } from '../tips'
import { Select, session, useLocal, useSession } from '../common'

// The size a Linux serial console assumes until it is told otherwise.
const COLS = 80
const ROWS = 24
const theme = {
  background: '#fffefd',
  foreground: '#3c332f',
  cursor: '#b9573b',
  cursorAccent: '#fffefd',
  selectionBackground: '#f3cdb5',
  scrollbarSliderBackground: '#d9cabc99',
  scrollbarSliderHoverBackground: '#bea896',
  scrollbarSliderActiveBackground: '#bea896',
  black: '#3c332f',
  red: '#b23f40',
  green: '#216d5c',
  yellow: '#8a5a12',
  blue: '#326687',
  magenta: '#8a4a7d',
  cyan: '#1f6f7a',
  white: '#756861',
  brightBlack: '#7b6d62',
  brightRed: '#c2403a',
  brightGreen: '#2b7a4b',
  brightYellow: '#93551e',
  brightBlue: '#2f62a3',
  brightMagenta: '#9a3f86',
  brightCyan: '#17707f',
  brightWhite: '#5d514b',
}
const keys = [
  ['Tab', '\t'],
  ['Esc', '\x1b'],
  ['Ctrl+C', '\x03'],
  ['Ctrl+D', '\x04'],
  ['Ctrl+Z', '\x1a'],
  ['↑', 'A', '上'],
  ['↓', 'B', '下'],
  ['←', 'D', '左'],
  ['→', 'C', '右'],
] as const
const apple = /Mac|iPhone|iPad/.test(navigator.platform)

/** A real terminal screen for shells: cursor movement, colours and full-screen programs. */
function ConsoleView({ active }: { active: boolean }) {
  const s = useSession()
  const box = useRef<HTMLDivElement>(null)
  const screen = useRef<Terminal>(undefined)
  const fit = useRef<FitAddon>(undefined)
  const [enter, setEnter] = useLocal<'cr' | 'lf' | 'crlf'>('consoleEnter', 'cr')
  const [erase, setErase] = useLocal<'del' | 'bs'>('consoleErase', 'del')
  const [wide, setWide] = useState(false)
  const { typing, encoding } = s
  const options = useRef({ enter, erase, wide })
  options.current = { enter, erase, wide }

  const resize = () => {
    const size = box.current?.clientHeight ? fit.current?.proposeDimensions() : undefined
    if (!size || !screen.current) return
    screen.current.resize(options.current.wide ? Math.max(20, size.cols) : COLS, Math.max(4, size.rows))
  }
  useEffect(() => {
    const term = new Terminal({
      cols: COLS,
      rows: ROWS,
      theme,
      fontFamily: "'JetBrains Mono Variable', 'JetBrains Mono', ui-monospace, Consolas, monospace",
      fontSize: 13,
      lineHeight: 1.2,
      scrollback: 5000,
      minimumContrastRatio: 4.5,
      disableStdin: true,
      macOptionIsMeta: true,
    })
    screen.current = term
    fit.current = new FitAddon()
    term.loadAddon(fit.current)
    term.open(box.current!)
    term.textarea?.setAttribute('aria-label', '命令行输入')
    term.attachCustomKeyEventHandler((e) => {
      // Without input, Tab has to move the focus as everywhere else.
      if (!session.state.read().typing) return false
      if (apple || !e.ctrlKey || e.altKey || e.type !== 'keydown') return true
      if (e.code === 'KeyC' && term.hasSelection()) {
        void navigator.clipboard?.writeText(term.getSelection()).catch(() => undefined)
        term.clearSelection()
        e.preventDefault()
        return false
      }
      return e.code !== 'KeyV'
    })
    term.onData((data) => {
      if (data === '\x7f' && options.current.erase === 'bs') session.type('\b')
      else session.type(data.replace(/\r/g, eol[options.current.enter]))
    })
    const observer = new ResizeObserver(resize)
    observer.observe(box.current!)
    resize()
    return () => {
      observer.disconnect()
      term.dispose()
      screen.current = undefined
    }
  }, [])

  // Shows what came in before this view was opened, and again after a change of encoding.
  useEffect(() => {
    const term = screen.current!
    let decoder = new TextDecoder(encoding)
    const show: RawListener = (chunk) => {
      if (chunk) return term.write(chunk.utf8 ? chunk.data : decoder.decode(chunk.data, { stream: true }))
      decoder = new TextDecoder(encoding)
      term.reset()
    }
    term.reset()
    // Old output may hold questions to the terminal. Answering them now would send stray bytes.
    term.options.disableStdin = true
    for (const chunk of session.listenRaw(show)) show(chunk)
    term.write('', () => (term.options.disableStdin = !session.state.read().typing))
    return () => session.unlistenRaw(show)
  }, [encoding])

  useEffect(() => {
    const term = screen.current!
    term.write('', () => (term.options.disableStdin = !typing))
    // A closing dialog gives the focus back to the button first.
    if (typing) requestAnimationFrame(() => term.focus())
  }, [typing])
  useEffect(() => {
    if (!connected(s)) setWide(false)
  }, [s.status])
  useEffect(resize, [wide, active])
  // Leaving this view gives the bus back.
  useEffect(
    () => () => {
      if (session.state.read().job === 'console') session.stop()
    },
    [],
  )

  const online = connected(s)
  const press = (key: (typeof keys)[number]) => {
    const term = screen.current
    if (key.length === 2) session.type(key[1])
    else session.type((term?.modes.applicationCursorKeysMode ? '\x1bO' : '\x1b[') + key[1])
    term?.focus()
  }
  const sync = () => {
    const size = fit.current?.proposeDimensions()
    if (!size) return
    setWide(true)
    const cols = Math.max(20, size.cols)
    session.type(`stty rows ${Math.max(4, size.rows)} cols ${cols}${eol[enter]}`)
    screen.current?.focus()
  }
  return (
    <>
      <div className={`console ${typing ? 'typing' : ''}`}>
        <div
          className="console-screen"
          ref={box}
          onPasteCapture={(e) => {
            e.preventDefault()
            e.stopPropagation()
            const text = e.clipboardData.getData('text/plain')
            if (!typing || !text) return
            void session.allowPaste(text).then((ok) => {
              if (ok) screen.current?.paste(text)
              requestAnimationFrame(() => screen.current?.focus())
            })
          }}
        />
      </div>
      <div className="composer console-bar">
        <div className="compose-line">
          <button
            className={`btn send-btn long ${typing ? 'stop' : 'primary'}`}
            disabled={!online || (!!s.job && !typing)}
            {...tip(typing ? 'console.stop' : 'console.start', why(s))}
            onClick={() => (typing ? session.stop() : void session.console())}
          >
            {typing ? <Square size={16} /> : <Keyboard size={16} />}
            {typing ? '停止输入' : '开始输入'}
          </button>
          <p className="hint">
            {typing
              ? '按键会立即发给设备。'
              : !online
                ? '连接设备后可以输入。'
                : s.job && s.job !== 'console'
                  ? '其他任务正在使用连接，请先停止它。'
                  : '现在只显示，不发送。点「开始输入」后可以直接打字。'}
          </p>
        </div>
        <div className="compose-options">
          <div className="key-row" role="group" aria-label="特殊按键">
            {keys.map((key) => (
              <button
                key={key[0]}
                className="btn small"
                aria-label={key[2]}
                disabled={!typing}
                {...tip(`key.${key[0]}`, '先点「开始输入」')}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => press(key)}
              >
                {key[0]}
              </button>
            ))}
          </div>
          <label className="console-option">
            回车
            <Select
              label="回车键发送"
              tip="console.enter"
              value={enter}
              options={[
                ['cr', 'CR'],
                ['lf', 'LF'],
                ['crlf', 'CRLF'],
              ]}
              onChange={(v) => setEnter(v as typeof enter)}
            />
          </label>
          <label className="console-option">
            退格
            <Select
              label="退格键发送"
              tip="console.erase"
              value={erase}
              options={[
                ['del', '7F'],
                ['bs', '08'],
              ]}
              onChange={(v) => setErase(v as typeof erase)}
            />
          </label>
          <button
            className="subtle-link"
            disabled={!typing}
            {...tip('console.size', '先点「开始输入」')}
            onClick={sync}
          >
            <Scaling size={14} />
            同步窗口大小
          </button>
        </div>
      </div>
    </>
  )
}

/** A screen that cannot open must not take the records, the connection and the stop buttons with it. */
export class Console extends Component<{ active: boolean }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    if (!this.state.failed) return <ConsoleView active={this.props.active} />
    return (
      <div className="terminal-content">
        <div className="empty-terminal console-failed" role="alert">
          <CircleAlert size={26} />
          <span>命令行没有打开成功，其他功能可以照常使用。</span>
          <button
            className="btn small"
            {...tip('console.retry')}
            onClick={() => this.setState({ failed: false })}
          >
            <RotateCcw size={14} />
            重试
          </button>
          <span>重试没用时，先到「记录」里导出需要的内容，再刷新页面。</span>
        </div>
      </div>
    )
  }
}
