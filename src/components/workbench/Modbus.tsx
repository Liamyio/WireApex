import { Fragment, useEffect, useState } from 'react'
import {
  ArrowDownLeft,
  ArrowUpRight,
  Binary,
  Blocks,
  Gauge,
  Check,
  Clock3,
  Database,
  Fingerprint,
  ListChecks,
  Play,
  RadioTower,
  ScanLine,
  Square,
  Table2,
  WifiOff,
  Zap,
} from 'lucide-react'
import { connected } from '../../services/session'
import {
  decodeOrders,
  exceptionText,
  validateRequest,
  type FunctionCode,
  type Request,
} from '../../protocols/modbusRtu'
import { hex, uint } from '../../protocols/raw'
import { explain, verdict } from '../../services/replyText'
import { withDelay, type Reply, type Result } from '../../services/scanner/slaves'
import { FixTimeout, LateHint } from './LateHint'
import { Monitor } from './Monitor'
import { ReadLogBar } from './ReadLogBar'
import { Segmented, Select, session, timestamp, useSession } from '../common'
import { tip, why } from '../tips'

const operations = [
  [3, '03 · 读保持寄存器'],
  [4, '04 · 读输入寄存器'],
  [6, '06 · 写单个寄存器'],
  [16, '10 · 写多个寄存器'],
] as const
const code = (n: number, digits = 2) => '0x' + n.toString(16).toUpperCase().padStart(digits, '0')
const stateNames = { ok: '正常响应', exception: '异常响应', timeout: '超时静默', crc: 'CRC 错误' }
const writes = (fn: number) => fn === 6 || fn === 16
function summary(reply: Reply) {
  const { result, request, late, unsure } = reply
  const found = verdict(reply)
  if (found === 'same') return '写入已核对'
  if (found === 'different') return '读回来的值不一样'
  if (late) return '回复太慢，已超时'
  if (unsure) return '写入待核对'
  if (result.kind === 'exception')
    return `异常响应 ${code(request.fn | 128)} · ${code(result.code)} ${exceptionText[result.code] ?? '设备异常'}`
  if (result.kind === 'ok' && writes(request.fn)) return '写入已确认'
  return stateNames[result.kind]
}
function fmt(n: number | null) {
  if (n === null) return '—'
  return Number.isInteger(n) && Math.abs(n) < 1e10 ? String(n) : Number(n.toPrecision(7)).toString()
}
function DataViewPanel({ reply }: { reply: Reply }) {
  const [sel, setSel] = useState(0)
  const { result, request, check } = reply
  const found = verdict(reply)
  // A damaged reply to a write says nothing, but the registers may have been read back.
  const regs = result.kind === 'ok' ? result.values : check?.result.kind === 'ok' ? request.values : undefined
  if (!regs) return null
  const now = found === 'different' && check?.result.kind === 'ok' ? check.result.values : undefined
  const i = sel < regs.length ? sel : 0
  const orders = decodeOrders(regs[i], regs[i + 1])
  const base = request.address
  return (
    <div className="register-grid">
      <section>
        <h3>
          <Table2 size={16} />
          {!writes(request.fn)
            ? '寄存器数据'
            : found === 'same'
              ? '已核对写入值'
              : reply.unsure || now
                ? '写入值'
                : '已确认写入值'}
          <span className="muted mono">ID {request.id}</span>
        </h3>
        <div className="table-wrap reg-wrap">
          <table>
            <thead>
              <tr>
                <th>地址</th>
                <th>HEX</th>
                <th>uint16</th>
                {now && <th>读回</th>}
              </tr>
            </thead>
            <tbody>
              {regs.map((n, j) => (
                <tr
                  key={j}
                  onClick={() => setSel(j)}
                  className={j === i ? 'chosen' : j === i + 1 ? 'adjacent' : ''}
                >
                  <td>
                    <button
                      onClick={() => setSel(j)}
                      aria-label={`选择寄存器 ${j + base}`}
                      {...tip('reg.pick')}
                    >
                      {code(j + base, 4)}
                    </button>
                  </td>
                  <td>{code(n, 4)}</td>
                  <td>{n}</td>
                  {now && <td className={now[j] === n ? '' : 'danger'}>{now[j]}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section>
        <h3>
          <Binary size={17} />
          四字节序解码
          <span className="muted mono">
            {code(base + i, 4)}
            {regs[i + 1] !== undefined ? ' + 1' : ''}
          </span>
        </h3>
        <div className="table-wrap">
          <table className="order-table">
            <thead>
              <tr>
                <th>字节序</th>
                <th>int16</th>
                <th>uint16</th>
                <th>int32</th>
                <th>float32</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.order}>
                  <td className="accent">{o.order}</td>
                  <td>{fmt(o.int16)}</td>
                  <td>{fmt(o.uint16)}</td>
                  <td>{fmt(o.int32)}</td>
                  <td>{fmt(o.float32)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="hint">
          点选起始地址，按相邻两个寄存器解码。16 位取重排后的前两字节，缺少数据时显示 —。
        </p>
      </section>
    </div>
  )
}
function Receipt({
  reply,
  checking,
  fix,
}: {
  reply: Reply
  /** The written registers are being read back. */
  checking?: boolean
  fix?: { timeout: string; set: (ms: string) => void }
}) {
  const note = explain(reply)
  const found = verdict(reply)
  const state =
    found === 'same'
      ? 'ok'
      : reply.unsure || checking || found === 'different'
        ? 'exception'
        : reply.result.kind
  const late = reply.late ?? reply.check?.late
  return (
    <div className="receipt">
      <div className="row spread">
        <h3 className={`reply-${state}`}>
          {state === 'ok' ? <Check size={17} /> : <RadioTower size={17} />}
          {checking ? '正在读回来核对…' : summary(reply)}
        </h3>
        <span className="mono muted row">
          <Clock3 size={13} />
          {reply.ms} ms
        </span>
      </div>
      {[reply, reply.check].map(
        (r) =>
          r && (
            <Fragment key={r.tx}>
              <div className="telegram">
                <b className="tx">
                  <ArrowUpRight />
                  TX
                </b>
                <code>{r.tx}</code>
              </div>
              <div className="telegram">
                <b className="rx">
                  <ArrowDownLeft />
                  RX
                </b>
                <code>{r.rx || r.stray?.hex || '—'}</code>
              </div>
            </Fragment>
          ),
      )}
      {!checking && note && !(late && fix) && <p className="hint">{note}</p>}
      {late && fix && <LateHint ms={late} {...fix} />}
    </div>
  )
}
function NumberInput({
  name,
  value,
  set,
  disabled,
}: {
  name: string
  value: string
  set: (s: string) => void
  disabled: boolean
}) {
  return (
    <label className="field">
      {name}
      <input
        className="mono"
        aria-label={name}
        value={value}
        disabled={disabled}
        onChange={(e) => set(e.target.value)}
        autoComplete="off"
        spellCheck={false}
      />
    </label>
  )
}
function prepare(fn: FunctionCode, station: string, start: string, count: string, content: string) {
  const values = writes(fn)
    ? content
        .trim()
        .split(/[,\s，]+/)
        .map((v) => uint('写入值', v, 0, 65535))
    : []
  if (fn === 6 && values.length !== 1) throw Error('功能码 06 只允许写一个寄存器')
  const req: Request = {
    fn,
    id: uint('从机 ID', station, 1, 247),
    address: uint('起始地址', start, 0, 65535),
    count: values.length || uint('数量', count, 1, 125),
    values,
  }
  validateRequest(req)
  return req
}

function RegisterPanel({ station, setStation }: { station: string; setStation: (v: string) => void }) {
  const s = useSession()
  const [fn, setFn] = useState<FunctionCode>(3)
  const [addr, setAddr] = useState('0')
  const [count, setCount] = useState('8')
  const [single, setSingle] = useState('100')
  const [multi, setMulti] = useState('0x41CC, 0, 1200, 3300')
  const [timeout, setTimeoutValue] = useState('500')
  const [poll, setPoll] = useState(false)
  const [verify, setVerify] = useState(true)
  const [interval, setIntervalValue] = useState('1000')
  const [preview, setPreview] = useState('')
  const [error, setError] = useState('')
  const writing = writes(fn)
  const content = fn === 6 ? single : multi
  const locked = !!s.job
  const polling = s.job === 'poll'
  const connectedNow = connected(s)
  const blocked = why(s)
  const wrongMock = s.config.kind === 'mock' && s.config.mock.mode !== 'modbus'
  useEffect(() => {
    let current = true
    try {
      const req = prepare(fn, station, addr, count, content)
      setError('')
      setPreview('')
      void session.engine
        .call('frame', req)
        .then((p) => {
          if (current) setPreview(hex(p.data))
        })
        .catch((err) => {
          if (current) setError(err.message)
        })
    } catch (err) {
      setError((err as Error).message)
    }
    return () => {
      current = false
    }
  }, [fn, station, addr, count, content])
  const run = () => {
    if (polling) return session.stop()
    try {
      const req = prepare(fn, station, addr, count, content)
      void session.query(req, uint('超时', timeout, 20, 10000), {
        interval: poll && !writing ? uint('轮询间隔', interval, 100, 3600000) : undefined,
        verify,
      })
    } catch (err) {
      session.notify((err as Error).message, true)
    }
  }
  return (
    <>
      <div className="tool-section">
        <div className="mb-fields">
          <label className="field">
            功能码
            <Select
              label="功能码"
              tip="mb.fn"
              why={blocked}
              options={operations}
              value={fn}
              disabled={locked}
              onChange={(v) => setFn(Number(v) as FunctionCode)}
            />
          </label>
          <NumberInput name="从机 ID" value={station} set={setStation} disabled={locked} />
          <NumberInput name="起始地址" value={addr} set={setAddr} disabled={locked} />
          {writing ? (
            <NumberInput
              name={fn === 6 ? '写入值' : '写入值（逗号分隔）'}
              value={content}
              set={fn === 6 ? setSingle : setMulti}
              disabled={locked}
            />
          ) : (
            <NumberInput name="寄存器数量" value={count} set={setCount} disabled={locked} />
          )}
          <NumberInput name="超时 (ms)" value={timeout} set={setTimeoutValue} disabled={locked} />
        </div>
        <div className="preview-line">
          {error ? (
            <span className="danger">{error}</span>
          ) : (
            <>
              <span>发送预览</span>
              <code>
                {preview.slice(0, -5)}
                <b className="accent">{preview.slice(-5)}</b>
              </code>
              <span className="mono">CRC16</span>
            </>
          )}
        </div>
        <div className="row spread action-line">
          {writing ? (
            <div className="row write-line">
              <label className="check" {...tip('verify', blocked)}>
                <input
                  type="checkbox"
                  checked={verify}
                  disabled={locked}
                  onChange={(e) => setVerify(e.target.checked)}
                />
                写完读回来核对
              </label>
              <span className="hint">地址从 0 开始，可以填十进制或 0x 开头的十六进制。</span>
            </div>
          ) : (
            <div className="row">
              <label className="check" {...tip('poll', blocked)}>
                <input
                  type="checkbox"
                  checked={poll}
                  disabled={locked}
                  onChange={(e) => setPoll(e.target.checked)}
                />
                定时读取
              </label>
              <div className="mini-input">
                <input
                  aria-label="轮询间隔"
                  inputMode="numeric"
                  value={interval}
                  disabled={locked}
                  onChange={(e) => setIntervalValue(e.target.value)}
                />
                ms
              </div>
            </div>
          )}
          <button
            className={`btn ${polling ? 'stop' : 'primary'}`}
            onClick={run}
            disabled={!polling && (!connectedNow || locked || !!error || wrongMock)}
            {...tip(
              polling ? 'read.stop' : writing ? 'write' : poll ? 'read.start' : 'read.once',
              blocked ?? (wrongMock ? '先点上方的「切换到虚拟从机」' : '上面的设置还没填对'),
            )}
          >
            {polling ? <Square size={15} /> : writing ? <Zap size={16} /> : <Play size={15} />}
            {polling ? '停止读取' : writing ? '写入寄存器' : poll ? '开始读取' : '读取寄存器'}
          </button>
        </div>
        {s.poll && (
          <p className="poll-status">
            <i className={polling ? 'live' : ''} />
            {polling ? '正在定时读取' : '定时读取已停止'} · 已读取 <b>{s.poll.count}</b> 次
            {s.poll.failures > 0 && (
              <span className="danger">
                （失败 <b>{s.poll.failures}</b> 次）
              </span>
            )}
            {s.poll.time > 0 && (
              <>
                {' '}
                · 上次读取 <b>{timestamp(s.poll.time).slice(0, 8)}</b>
              </>
            )}
          </p>
        )}
        <ReadLogBar />
      </div>
      <div className="tool-section">
        {s.last ? (
          <>
            <Receipt
              reply={withDelay(s.last, s.slow)}
              checking={s.checking}
              fix={{
                timeout,
                set: (ms) => {
                  setTimeoutValue(ms)
                  if (polling) session.changeTimeout(Number(ms))
                },
              }}
            />
            <DataViewPanel
              reply={s.last}
              key={`${s.last.request.id}-${s.last.request.fn}-${s.last.request.address}`}
            />
          </>
        ) : (
          <div className="waiting">
            <Database size={23} />
            {s.job === 'once' ? '等待从机响应…' : '执行读写后，在这里查看报文和寄存器数据'}
          </div>
        )}
      </div>
    </>
  )
}

function StationScan({ choose }: { choose: (id: number) => void }) {
  const s = useSession()
  const [start, setStart] = useState('1')
  const [end, setEnd] = useState('247')
  const [addr, setAddr] = useState('0')
  const [fn, setFn] = useState<3 | 4>(3)
  const [timeout, setTimeoutValue] = useState(s.config.kind === 'mock' ? '40' : '300')
  const [selected, setSelected] = useState<number>()
  const locked = !!s.job
  const running = s.job === 'ids'
  const replies = s.stations
  const detail = replies.find((r) => r.request.id === selected) ?? replies.at(-1)
  const late = replies.filter((r) => r.late)
  const longest = Math.max(...late.map((r) => r.late!))
  const online = connected(s)
  const trigger = () => {
    if (running) return session.stop()
    try {
      setSelected(undefined)
      void session.scanIds({
        start: uint('起始 ID', start, 1, 247),
        end: uint('结束 ID', end, 1, 247),
        address: uint('探测地址', addr, 0, 65535),
        fn,
        timeout: uint('等待时间', timeout, 20, 10000),
      })
    } catch (err) {
      session.notify((err as Error).message, true)
    }
  }
  return (
    <>
      <section className="tool-section">
        <div className="mb-fields">
          <label className="field">
            只读功能码
            <Select
              label="只读功能码"
              tip="watch.fn"
              why={why(s)}
              options={operations.slice(0, 2)}
              value={fn}
              disabled={locked}
              onChange={(v) => setFn(Number(v) as 3 | 4)}
            />
          </label>
          <NumberInput name="起始 ID" value={start} set={setStart} disabled={locked} />
          <NumberInput name="结束 ID" value={end} set={setEnd} disabled={locked} />
          <NumberInput name="探测地址" value={addr} set={setAddr} disabled={locked} />
          <NumberInput name="等待 (ms)" value={timeout} set={setTimeoutValue} disabled={locked} />
        </div>
        <div className="row spread action-line">
          <p className="hint">逐站读取一个寄存器。异常响应也能确认站号存在，超时不等于设备不存在。</p>
          <button
            className={`btn ${running ? 'stop' : 'primary'}`}
            {...tip(running ? 'ids.stop' : 'ids.start', why(s) ?? '先点上方的「切换到虚拟从机」')}
            onClick={trigger}
            disabled={
              !running && (!online || locked || (s.config.kind === 'mock' && s.config.mock.mode !== 'modbus'))
            }
          >
            {running ? <Square size={15} /> : <ScanLine size={16} />}
            {running ? '停止扫描' : '开始扫描'}
          </button>
        </div>
      </section>
      <section className="tool-section results">
        <div className="row spread">
          <h3>
            <ListChecks size={17} />
            扫描结果
          </h3>
          <span className="mono muted">
            {s.currentId ? `ID ${s.currentId} · ` : ''}
            {replies.length} / {s.scanTotal || Math.max(0, Number(end) - Number(start) + 1) || 0}
          </span>
        </div>
        <div className="progress">
          <i style={{ width: (s.scanTotal ? (replies.length / s.scanTotal) * 100 : 0) + '%' }} />
        </div>
        <div className="scan-counts">
          {(Object.keys(stateNames) as Result['kind'][]).map((kind) => (
            <span className={`reply-${kind}`} key={kind}>
              {stateNames[kind]} <b>{replies.filter((r) => r.result.kind === kind).length}</b>
            </span>
          ))}
        </div>
        {replies.length ? (
          <>
            <div className="station-grid">
              {replies.map((r) => (
                <button
                  key={r.request.id}
                  className={`station reply-${r.result.kind}`}
                  aria-pressed={r === detail}
                  data-tip={summary(r)}
                  onClick={() => setSelected(r.request.id)}
                >
                  {r.request.id}
                </button>
              ))}
            </div>
            {late.length > 0 && (
              <div className="late-hint">
                <p className="hint danger">
                  站号 {late.map((r) => r.request.id).join('、')} 有回复，但比等待时间晚。
                  {Number(timeout) > longest
                    ? `等待已改成 ${timeout} ms，请重新扫描。`
                    : '请把「等待 (ms)」调大再扫描。'}
                </p>
                <FixTimeout ms={longest} timeout={timeout} set={setTimeoutValue} />
              </div>
            )}
            {detail && (
              <>
                <div className="row spread">
                  <h3>
                    <Fingerprint size={16} />
                    从机 {detail.request.id}
                  </h3>
                  {(detail.late || ['ok', 'exception'].includes(detail.result.kind)) && (
                    <button
                      className="subtle-link"
                      disabled={running}
                      {...tip('ids.use', why(s))}
                      onClick={() => choose(detail.request.id)}
                    >
                      使用此站号
                    </button>
                  )}
                </div>
                <Receipt reply={detail} />
              </>
            )}
          </>
        ) : (
          <div className="waiting">
            <RadioTower />
            开始后显示各从机的响应状态
          </div>
        )}
      </section>
    </>
  )
}

export function Modbus({ watching, seeCurves }: { watching: (on: boolean) => void; seeCurves?: () => void }) {
  const s = useSession()
  const [tab, setTab] = useState<'read' | 'scan' | 'watch'>('read')
  const [station, setStation] = useState('1')
  useEffect(() => {
    if (s.foundId) setStation(String(s.foundId))
  }, [s.foundId])
  useEffect(() => watching(tab === 'watch'), [tab])
  const mock = s.config.kind === 'mock'
  const wave = mock && s.config.mock.mode !== 'modbus'
  return (
    <section className="panel tool-panel modbus">
      <header className="panel-header">
        <h2>
          <Blocks />
          Modbus RTU
        </h2>
        <Segmented
          label="Modbus 工具"
          options={[
            [
              'read',
              <>
                <Database size={15} />
                寄存器读写
              </>,
            ],
            [
              'scan',
              <>
                <ScanLine size={16} />
                从机扫描
              </>,
            ],
            [
              'watch',
              <>
                <Gauge size={16} />
                数据监控
              </>,
            ],
          ]}
          value={tab}
          onChange={setTab}
          disabled={!!s.job}
          tips={{ read: 'mb.read', scan: 'mb.scan', watch: 'mb.watch' }}
          why={why(s)}
        />
      </header>
      <div className="tool-scroll">
        {!connected(s) ? (
          <div className="notice-bar">
            <WifiOff size={16} />
            请先连接设备，再执行读写或扫描。
          </div>
        ) : mock ? (
          <div className="notice-bar">
            <span>
              {wave
                ? '当前虚拟设备输出波形，切到 Modbus 从机后即可测试。'
                : 'Mock · ID 1 支持地址 0–63，ID 7 支持 100–115，其余站号静默。'}
            </span>
            {wave && (
              <button
                className="btn small"
                disabled={!!s.job}
                {...tip('mb.mock', why(s))}
                onClick={() => session.configure({ ...s.config, mock: { ...s.config.mock, mode: 'modbus' } })}
              >
                切换到虚拟从机
              </button>
            )}
          </div>
        ) : null}
        <div hidden={tab !== 'read'}>
          <RegisterPanel station={station} setStation={setStation} />
        </div>
        <div hidden={tab !== 'watch'}>
          <Monitor seeCurves={seeCurves} />
        </div>
        <div hidden={tab !== 'scan'}>
          <StationScan
            key={s.config.kind}
            choose={(id) => {
              setTab('read')
              setStation(String(id))
            }}
          />
        </div>
      </div>
    </section>
  )
}
