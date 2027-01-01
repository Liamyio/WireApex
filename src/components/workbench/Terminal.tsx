import { memo, useEffect, useMemo, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowDownLeft,
  ArrowUpRight,
  ArrowDownToLine,
  Bookmark,
  ChevronDown,
  ChevronUp,
  BookMarked,
  Check,
  ChevronRight,
  Clock3,
  CornerDownLeft,
  Download,
  ListOrdered,
  Plus,
  Repeat2,
  Search,
  MessageSquareReply,
  Send,
  Square,
  SquareTerminal,
  Trash2,
  X,
} from 'lucide-react'
import { connected } from '../../services/session'
import { commandBytes, type Command, type Eol, type Format } from '../../protocols/raw'
import {
  IconButton,
  Modal,
  Segmented,
  Select,
  Switch,
  saveFile,
  session,
  timestamp,
  useLocal,
  useMedia,
  useSession,
  useStore,
} from '../common'
import { tip, why } from '../tips'
import { AutoReply } from './AutoReply'
import { checksumNote, ChecksumSelect, endings } from './CommandFields'
import { Console } from './Console'
import { RecordButton, RecordStatus } from './RecordButton'
import { Sequence } from './Sequence'
import type { Encoding } from '../../protocols/encoding'
import type { TextStyle } from '../../protocols/ansi'
import { filterRows, noQuery, pieces, searchPattern, type LogQuery } from '../../services/logSearch'
import type { LogEntry } from '../../workers/messages'

type Shortcut = Command & { name: string }
const standard: Command = { format: 'text', eol: 'crlf', input: '', crc: 'none' }
const defaults: Shortcut[] = [
  { ...standard, name: 'AT', input: 'AT' },
  { ...standard, name: 'AT+VER?', input: 'AT+VER?' },
  { format: 'hex', eol: 'none', crc: 'crc16', name: '读寄存器', input: '01 03 00 00 00 02' },
]
type View = Encoding | 'hex'
const formats = [
  ['utf-8', 'UTF-8'],
  ['gbk', 'GBK'],
  ['hex', 'HEX'],
] as const

function download(format: Format, query: LogQuery) {
  const all = session.logs.read()
  if (!all.length) return session.notify('终端暂无记录')
  const logs = query.only ? filterRows(all, query, format) : all
  if (!logs.length) return session.notify('没有符合条件的记录')
  const value = logs
    .map((entry) =>
      entry.dir === 'mark'
        ? `${timestamp(entry.time)}  --  ${entry.text}`
        : `${timestamp(entry.time)}  ${entry.dir}  ${entry[format]}`,
    )
    .join('\r\n')
  saveFile(`${format}-${Date.now()}.txt`, '\uFEFF' + value, 'text/plain;charset=utf-8')
  // A part of the records may not be all that is wanted.
  if (logs === all) session.logsExported()
}

const colour = (value?: string) => (value?.[0] === 'a' ? `var(--ansi-${value.slice(1)})` : value)
function css(style?: TextStyle) {
  if (!style) return undefined
  const { fg, bg, inverse } = style
  const front = colour(fg)
  const back = colour(bg)
  return {
    color: inverse ? (back ?? 'var(--color-paper)') : front,
    background: inverse ? (front ?? 'var(--color-ink)') : back,
    fontWeight: style.bold ? 700 : undefined,
    fontStyle: style.italic ? 'italic' : undefined,
    textDecoration: style.underline ? 'underline' : undefined,
    opacity: style.dim ? 0.7 : undefined,
  }
}
const Row = memo(function Row({
  item,
  format,
  time,
  rowHeight,
  pattern,
  current,
}: {
  item: LogEntry
  format: Format
  time: boolean
  rowHeight: number
  pattern?: RegExp
  current: boolean
}) {
  const mark = item.dir === 'mark'
  const text = mark ? item.text : item[format] || '⏎'
  const spans = format === 'text' ? item.spans : undefined
  const plain = !pattern && !spans
  const name = `log-row${rowHeight === 46 ? ' stacked' : ''}${mark ? ' mark' : ''}${current ? ' current' : ''}`
  return (
    <div className={name} style={{ height: rowHeight }}>
      {time && <time>{timestamp(item.time)}</time>}
      <span className={mark ? 'note' : item.dir === 'RX' ? 'rx' : 'tx'}>
        {mark ? null : item.dir === 'RX' ? <ArrowDownLeft /> : <ArrowUpRight />}
        {mark ? '提示' : item.dir}
      </span>
      <span className="log-data">
        {plain
          ? text
          : pieces(text, spans, pattern).map((piece, i) => (
              <span key={i} className={piece.hit ? 'hit' : undefined} style={css(piece.style)}>
                {piece.text}
              </span>
            ))}
      </span>
    </div>
  )
})

function LogList({
  active,
  format,
  auto,
  setAuto,
  time,
  query,
  setQuery,
  closeSearch,
}: {
  active: boolean
  format: Format
  auto: boolean
  setAuto: (v: boolean) => void
  time: boolean
  query: LogQuery | null
  setQuery: (query: LogQuery) => void
  closeSearch: () => void
}) {
  const all = useStore(session.logs, active)
  const online = connected(useSession())
  const pattern = useMemo(() => (query ? searchPattern(query.text, format) : undefined), [query, format])
  const matches = useMemo(() => (query ? filterRows(all, query, format) : all), [all, query, format])
  const searching = !!query && (!!pattern || query.dir !== 'all')
  const logs = query?.only ? matches : all
  const [currentId, setCurrentId] = useState(0)
  const jump = (step: 1 | -1) => {
    if (!searching || !matches.length) return
    const at = matches.findIndex((row) => row.id === currentId)
    const next = at < 0 ? (step < 0 ? matches.length - 1 : 0) : (at + step + matches.length) % matches.length
    const { id } = matches[next]
    setCurrentId(id)
    setAuto(false)
    const node = ref.current
    if (node) node.scrollTop = Math.max(0, logs.findIndex((r) => r.id === id) * rowHeight - height / 2)
  }
  const narrow = useMedia('(max-width: 389px)')
  const rowHeight = narrow && time ? 46 : 27
  const ref = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(480)
  const [top, setTop] = useState(0)
  const previous = useRef<{ logs: LogEntry[]; query: LogQuery | null }>({ logs: [], query })
  const [pinned, setPinned] = useState<number | null>(null)
  const [inspecting, setInspecting] = useState<LogEntry | null>(null)
  const total = logs.length
  useEffect(() => {
    const node = ref.current!
    const box = node.parentElement!
    const resize = new ResizeObserver(() => {
      if (box.clientHeight) setHeight(box.clientHeight)
    })
    resize.observe(box)
    return () => resize.disconnect()
  }, [])
  useLayoutEffect(() => {
    const node = ref.current
    if (!node || !active) return
    if (auto && node.clientHeight) node.scrollTop = node.scrollHeight
    else if (total) {
      // Old rows that dropped out at the top must not move the view.
      const old = previous.current.query === query ? previous.current.logs : []
      let gone = 0
      while (gone < old.length && old[gone].id < logs[0].id) gone++
      if (gone && old[gone]?.id === logs[0].id) {
        node.scrollTop = Math.max(0, node.scrollTop - gone * rowHeight)
        setTop(node.scrollTop)
      }
    }
    previous.current = { logs, query }
  }, [active, logs, auto, height, total, format, rowHeight])
  useEffect(() => {
    if (auto) setPinned(null)
    else setPinned(session.logs.read().at(-1)?.id ?? 0)
  }, [auto])
  const count = Math.ceil(height / rowHeight) + 6
  const first = auto ? Math.max(0, total - count) : Math.max(0, Math.floor(top / rowHeight) - 3)
  const visible = logs.slice(first, first + count)
  let unviewed = 0
  if (pinned !== null) while (unviewed < total && logs[total - 1 - unviewed].id > pinned) unviewed++
  const margin = 12 + ((height - 12) % rowHeight)
  return (
    <>
      {query && (
        <div className="search-bar" role="search">
          <Search size={15} aria-hidden="true" />
          <input
            autoFocus
            aria-label="搜索记录"
            placeholder={format === 'hex' ? '搜索 HEX，例如 01 03' : '搜索记录'}
            spellCheck={false}
            autoComplete="off"
            value={query.text}
            onChange={(e) => setQuery({ ...query, text: e.target.value })}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Escape') closeSearch()
              if (e.key === 'Enter') {
                e.preventDefault()
                jump(e.shiftKey ? 1 : -1)
              }
            }}
          />
          <span className="search-count">
            {searching ? (matches.length ? `${matches.length} 条` : '没有结果') : ''}
          </span>
          <IconButton
            label="上一条结果"
            tip="search.prev"
            why="没有搜到的记录"
            disabled={!searching || !matches.length}
            onClick={() => jump(-1)}
          >
            <ChevronUp size={16} />
          </IconButton>
          <IconButton
            label="下一条结果"
            tip="search.next"
            why="没有搜到的记录"
            disabled={!searching || !matches.length}
            onClick={() => jump(1)}
          >
            <ChevronDown size={16} />
          </IconButton>
          <Select
            label="收发方向"
            tip="search.dir"
            value={query.dir}
            options={[
              ['all', '收发'],
              ['RX', '只看收'],
              ['TX', '只看发'],
            ]}
            onChange={(v) => setQuery({ ...query, dir: v as LogQuery['dir'] })}
          />
          <label className="check" {...tip('search.only')}>
            <input
              type="checkbox"
              checked={query.only}
              onChange={(e) => setQuery({ ...query, only: e.target.checked })}
            />
            只显示结果
          </label>
          <IconButton label="关闭搜索" tip="search.close" onClick={closeSearch}>
            <X size={16} />
          </IconButton>
        </div>
      )}
      <div className="terminal-content">
        <div
          className="log-view"
          style={{ top: Math.floor(margin / 2), bottom: Math.ceil(margin / 2) }}
          ref={ref}
          role="log"
          aria-live="off"
          aria-label="终端数据"
          tabIndex={0}
          onWheel={(e) => {
            if (e.deltaY < 0 && auto) setAuto(false)
          }}
          onScroll={(e) => {
            const el = e.currentTarget
            if (auto && el.clientHeight && el.scrollHeight - el.clientHeight - el.scrollTop > 3)
              setAuto(false)
            setTop(el.scrollTop)
          }}
        >
          {total ? (
            <div className="virtual-logs" style={{ height: total * rowHeight }}>
              <div
                style={{ transform: `translateY(${first * rowHeight}px)` }}
                onDoubleClick={(e) => {
                  const row = (e.target as Element).closest('.log-row')
                  const item = row && visible[Array.from(row.parentElement!.children).indexOf(row)]
                  if (item && item.dir !== 'mark') setInspecting(item)
                }}
              >
                {visible.map((item) => (
                  <Row
                    key={item.id}
                    rowHeight={rowHeight}
                    item={item}
                    time={time}
                    format={format}
                    pattern={pattern}
                    current={searching && item.id === currentId}
                  />
                ))}
              </div>
            </div>
          ) : (
            <div className="empty-terminal">
              <SquareTerminal size={26} />
              <span>
                {all.length
                  ? '没有符合条件的记录'
                  : online
                    ? '等待收发数据'
                    : '连接设备后，收发的内容显示在这里'}
              </span>
            </div>
          )}
        </div>
        {!auto && unviewed > 0 && (
          <button className="newest" {...tip('newest')} onClick={() => setAuto(true)}>
            <ArrowDownToLine size={14} /> {unviewed > 999 ? '999+' : unviewed} 条新记录
          </button>
        )}
        {inspecting && (
          <Modal
            title={timestamp(inspecting.time) + ' · ' + inspecting.dir + ' · ' + inspecting.size + ' B'}
            close={() => setInspecting(null)}
          >
            <h3>文本</h3>
            <pre className="raw">{inspecting.text || '⏎'}</pre>
            <h3>HEX</h3>
            <pre className="raw">{inspecting.hex}</pre>
          </Modal>
        )}
      </div>
    </>
  )
}

function Composer() {
  const s = useSession()
  const [cmd, setCommand] = useState<Command>(standard)
  const narrow = useMedia('(max-width: 585px)')
  const [cycle, setCycle] = useState(false)
  const [interval, setIntervalValue] = useState('1000')
  const [history, setHistory] = useState<Command[]>([])
  const [cursor, setCursor] = useState(-1)
  const [shortcuts, setShortcuts] = useLocal<Shortcut[]>('commands', [])
  const [modal, setModal] = useState(false)
  const [replies, setReplies] = useState(false)
  const [steps, setSteps] = useState(false)
  const answered = Object.values(s.replied).reduce((a, b) => a + b, 0)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const looping = s.job === 'loop'
  const replying = s.job === 'reply'
  const stepping = s.job === 'steps'
  const allowed = connected(s) && !s.job
  const blocked = why(s)
  const patch = (change: Partial<Command>) => {
    setCursor(-1)
    setCommand((c) => ({ ...c, ...change }))
  }
  const fire = () => {
    if (looping) {
      session.stop()
      return
    }
    if (!allowed) return
    try {
      commandBytes(cmd, s.encoding)
    } catch (err) {
      session.notify((err as Error).message, true)
      return
    }
    void session.send(cmd, cycle ? Number(interval) : undefined)
    setHistory((prev) => [cmd, ...prev.filter((c) => c.input !== cmd.input)].slice(0, 50))
    setCursor(-1)
  }
  const fill = (v: Command) => {
    setCommand({ input: v.input, format: v.format, eol: v.eol, crc: v.crc })
    setCursor(-1)
    setModal(false)
    requestAnimationFrame(() => input.current?.focus())
  }
  const save = () => {
    const clean = name.trim()
    if (!clean) return setError('请填写指令名称')
    if (defaults.some((c) => c.name === clean)) return setError('与内置指令重名')
    try {
      commandBytes(cmd, s.encoding)
    } catch (err) {
      return setError((err as Error).message)
    }
    setShortcuts((old) => [{ ...cmd, name: clean }, ...old.filter((c) => c.name !== clean)].slice(0, 30))
    setName('')
    setError('')
    setModal(false)
  }
  return (
    <div className="composer">
      <div className="compose-line">
        <div className="input-shell">
          <Select
            label="发送格式"
            tip="send.format"
            why={blocked}
            disabled={looping}
            value={cmd.format}
            options={[
              ['text', s.encoding === 'gbk' ? 'GBK' : '文本'],
              ['hex', 'HEX'],
            ]}
            onChange={(v) => patch({ format: v as Format })}
          />
          <input
            ref={input}
            className="send-input"
            aria-label="发送内容"
            disabled={looping}
            spellCheck={false}
            value={cmd.input}
            autoComplete="off"
            placeholder={
              narrow
                ? cmd.format === 'hex'
                  ? '输入 HEX'
                  : '输入发送内容'
                : cmd.format === 'hex'
                  ? '输入 HEX，例如 01 03 00 00 00 02'
                  : '输入发送内容，按 Enter 发送'
            }
            onChange={(e) => patch({ input: e.target.value })}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter') {
                e.preventDefault()
                fire()
              }
              if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && history.length) {
                e.preventDefault()
                const next = Math.min(
                  history.length - 1,
                  Math.max(-1, cursor + (e.key === 'ArrowUp' ? 1 : -1)),
                )
                setCursor(next)
                setCommand(next < 0 ? standard : history[next])
              }
            }}
          />
          {cmd.format === 'text' && (
            <Select
              label="行尾"
              tip="send.eol"
              why={blocked}
              className="eol"
              disabled={looping}
              value={cmd.eol}
              options={endings}
              onChange={(v) => patch({ eol: v as Eol })}
            />
          )}
        </div>
        <button
          className={`btn send-btn ${replying || stepping ? 'stop long' : looping ? 'stop' : 'primary'}`}
          disabled={!allowed && !looping && !((replying || stepping) && !s.confirmation)}
          {...tip(
            replying
              ? 'reply.stop'
              : stepping
                ? 'step.stop'
                : looping
                  ? 'send.stop'
                  : cycle
                    ? 'send.loop'
                    : 'send',
            blocked,
          )}
          onClick={replying || stepping ? () => session.stop() : fire}
        >
          {looping || replying || stepping ? (
            <Square size={16} />
          ) : cycle ? (
            <Repeat2 size={16} />
          ) : (
            <Send size={16} />
          )}
          {replying ? '停止应答' : stepping ? '停止发送' : looping ? '停止' : cycle ? '循环发送' : '发送'}
        </button>
      </div>
      <div className="compose-options">
        <div className="row loop">
          <label className="check" {...tip('loop', blocked)}>
            <input
              type="checkbox"
              checked={cycle}
              disabled={looping}
              onChange={(e) => setCycle(e.target.checked)}
            />
            循环发送
          </label>
          <div className="mini-input">
            <input
              aria-label="循环间隔"
              inputMode="numeric"
              value={interval}
              disabled={looping}
              onChange={(e) => setIntervalValue(e.target.value)}
            />
            ms
          </div>
        </div>
        <ChecksumSelect
          label="发送校验"
          className="small-select"
          value={cmd}
          set={patch}
          disabled={looping}
          why={blocked}
        />
        <div className="row compose-links">
          <button
            className="subtle-link"
            disabled={looping}
            {...tip('steps', blocked)}
            onClick={() => setSteps(true)}
          >
            <ListOrdered size={14} />
            {stepping && s.sequence ? `顺序发送中 · ${s.sequence.at}/${s.sequence.total}` : '顺序发送'}
          </button>
          <button
            className="subtle-link"
            disabled={looping}
            {...tip('replies', blocked)}
            onClick={() => setReplies(true)}
          >
            <MessageSquareReply size={14} />
            {replying ? `自动应答中 · ${answered}` : '自动应答'}
          </button>
          <button
            className="subtle-link"
            disabled={looping}
            {...tip('shortcuts', blocked)}
            onClick={() => {
              setModal(true)
              setError('')
            }}
          >
            <BookMarked size={14} />
            快捷指令
            <ChevronRight size={14} />
          </button>
        </div>
      </div>
      {replies && <AutoReply close={() => setReplies(false)} />}
      {steps && <Sequence close={() => setSteps(false)} />}
      {modal && (
        <Modal title="快捷指令" close={() => setModal(false)}>
          <p className="hint">选择指令填入发送栏。按 Enter 发送，↑ ↓ 切换本次历史。</p>
          <div className="shortcuts">
            {[...shortcuts, ...defaults].map((v, i) => (
              <div className="row" key={v.name}>
                <button className="shortcut" {...tip('shortcut.use')} onClick={() => fill(v)}>
                  <Bookmark size={15} />
                  <b>{v.name}</b>
                  <code>{v.input}</code>
                  <small>
                    {v.format === 'hex' ? 'HEX' : v.eol.toUpperCase()}
                    {checksumNote(v)}
                  </small>
                  <CornerDownLeft size={14} />
                </button>
                {i < shortcuts.length && (
                  <IconButton
                    label={'删除 ' + v.name}
                    tip="shortcut.delete"
                    onClick={() => setShortcuts(shortcuts.filter((x) => x !== v))}
                  >
                    <X size={15} />
                  </IconButton>
                )}
              </div>
            ))}
          </div>
          {cmd.input ? (
            <>
              <h3>
                <Plus size={16} />
                保存当前指令
              </h3>
              <pre className="raw">{cmd.input}</pre>
              <div className="row">
                <input
                  aria-label="指令名称"
                  placeholder="名称，同名时更新"
                  maxLength={26}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                <button className="btn primary" {...tip('shortcut.save')} onClick={save}>
                  <Check size={16} />
                  保存
                </button>
              </div>
            </>
          ) : (
            <p className="hint">先在发送栏输入内容，即可将自定义指令保存在本机。</p>
          )}
          {error && <p className="hint danger">{error}</p>}
        </Modal>
      )}
    </div>
  )
}

export function Terminal({ active }: { active: boolean }) {
  const [encoding, setEncoding] = useLocal<Encoding>('encoding', 'utf-8')
  const [format, setFormat] = useState<Format>('text')
  const [mode, setMode] = useState<'log' | 'console'>('log')
  const [query, setQuery] = useState<LogQuery | null>(null)
  const log = mode === 'log'
  useEffect(() => session.setEncoding(encoding === 'gbk' ? 'gbk' : 'utf-8'), [encoding])
  const [auto, setAuto] = useState(true)
  const [time, setTime] = useLocal('timestamp', true)
  return (
    <section
      className="terminal panel"
      onKeyDown={(e) => {
        // Only a few rows are in the page, so the browser's own search would miss the rest.
        if (log && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key === 'f') {
          e.preventDefault()
          setQuery((old) => old ?? noQuery)
        }
      }}
    >
      <div className="panel-header">
        <h2>
          <SquareTerminal />
          数据终端
        </h2>
        <div className="row terminal-tools">
          <Segmented<'log' | 'console'>
            className="view-mode"
            label="终端模式"
            options={[
              ['log', '记录'],
              ['console', '命令行'],
            ]}
            value={mode}
            tips={{ log: 'log.list', console: 'log.console' }}
            onChange={setMode}
          />
          <Segmented<View>
            className="view-format"
            options={log ? formats : formats.slice(0, 2)}
            label="终端显示格式"
            tips={{ 'utf-8': 'show.utf-8', gbk: 'show.gbk', hex: 'show.hex' }}
            value={log && format === 'hex' ? 'hex' : encoding}
            onChange={(v) => {
              setFormat(v === 'hex' ? 'hex' : 'text')
              if (v !== 'hex') setEncoding(v)
            }}
          />
          {log && (
            <>
              <i className="divider" />
              <Switch label="自动滚屏" tip="follow" checked={auto} onChange={setAuto} />
            </>
          )}
          <i className="divider" />
          <div className="row icon-group">
            {log && (
              <>
                <IconButton label="显示时间戳" tip="time" aria-pressed={time} onClick={() => setTime(!time)}>
                  <Clock3 />
                </IconButton>
                <IconButton
                  label="搜索和筛选"
                  tip="search"
                  aria-pressed={!!query}
                  onClick={() => setQuery(query ? null : noQuery)}
                >
                  <Search />
                </IconButton>
                <IconButton
                  label="导出终端记录"
                  tip="log.export"
                  onClick={() => download(format, query ?? noQuery)}
                >
                  <Download />
                </IconButton>
              </>
            )}
            <RecordButton />
            <IconButton label="清屏" tip="log.clear" onClick={() => session.clearLogs()}>
              <Trash2 />
            </IconButton>
          </div>
        </div>
      </div>
      <RecordStatus />
      {log ? (
        <LogList
          active={active}
          auto={auto}
          setAuto={setAuto}
          format={format}
          time={time}
          query={query}
          setQuery={setQuery}
          closeSearch={() => setQuery(null)}
        />
      ) : (
        <Console active={active} />
      )}
      <div hidden={!log}>
        <Composer />
      </div>
    </section>
  )
}
