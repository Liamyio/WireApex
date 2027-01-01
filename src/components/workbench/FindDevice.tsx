import { useEffect, useRef, useState } from 'react'
import { Check, Plug, Plus, Search, Square } from 'lucide-react'
import { Modal, session, useSession, useStore } from '../common'
import { tip, why, type Tip } from '../tips'
import { errorMessage } from '../../services/store'
import { uint } from '../../protocols/raw'
import { checkFind, findDuration, findParities, findRates, lineText } from '../../services/scanner/find'
import type { FindPlan } from '../../services/scanner/find'

/** Worth telling, because reading needs a longer timeout then. In ms. */
const SLOW = 200
const sortedRates = [...findRates].sort((a, b) => a - b)
const toggle = <T,>(list: T[], item: T) =>
  list.includes(item) ? list.filter((x) => x !== item) : [...list, item]
function span(ms: number) {
  const s = Math.ceil(ms / 1000)
  return s < 60 ? `${s} 秒` : `${Math.ceil(s / 60)} 分钟`
}

function Chips<T extends string | number>({
  label,
  options,
  value,
  onChange,
  disabled,
  tip: key,
}: {
  label: string
  options: readonly (readonly [T, string])[]
  value: T[]
  onChange: (v: T[]) => void
  disabled: boolean
  tip: Tip
}) {
  return (
    <div className="field" role="group" aria-label={label}>
      {label}
      <div className="find-chips">
        {options.map(([v, name]) => (
          <button
            type="button"
            key={v}
            className="baud-chip"
            disabled={disabled}
            aria-pressed={value.includes(v)}
            {...tip(key, '正在查找，请先停止')}
            onClick={() => onChange(toggle(value, v))}
          >
            {value.includes(v) && <Check size={14} />}
            {name}
          </button>
        ))}
      </div>
    </div>
  )
}

export function FindDevice({ close }: { close: () => void }) {
  const s = useSession()
  const { items } = useStore(session.ports.state)
  const mock = s.config.kind === 'mock'
  // Remember what was switched off, so a port plugged in later is included.
  const [excluded, setExcluded] = useState<number[]>([])
  const [rates, setRates] = useState([9600, 19200, 38400, 115200])
  const [parities, setParities] = useState<ParityType[]>(['none', 'even'])
  const [start, setStart] = useState('1')
  const [end, setEnd] = useState('10')
  const [timeout, setTimeoutValue] = useState(mock ? '40' : '120')
  const [first, setFirst] = useState(true)
  const [slow, setSlow] = useState(false)
  const running = s.job === 'find'
  const find = s.find
  const results = useRef<HTMLElement>(null)
  // Results sit below the form and would otherwise stay out of sight on small screens.
  useEffect(() => {
    if (find) results.current?.scrollIntoView({ block: 'end' })
  }, [find?.outcome, find?.hits.length])
  const ports = items.map((p) => p.id).filter((id) => !excluded.includes(id))
  const count = mock ? 1 : ports.length
  let plan: FindPlan | undefined
  let problem = ''
  try {
    const draft = {
      ports,
      rates,
      parities,
      first,
      slow,
      start: uint('起始站号', start, 1, 247),
      end: uint('结束站号', end, 1, 247),
      timeout: uint('等待时间', timeout, 20, 10000),
    }
    checkFind(draft)
    plan = draft
  } catch (err) {
    problem = errorMessage(err)
  }
  const number = (name: string, value: string, set: (v: string) => void) => (
    <label className="field">
      {name}
      <input inputMode="numeric" value={value} disabled={running} onChange={(e) => set(e.target.value)} />
    </label>
  )
  return (
    <Modal
      title="自动找端口"
      className="find"
      close={() => {
        if (running) session.stop()
        close()
      }}
    >
      <p>
        不知道设备接在哪个串口、用什么波特率时，让软件逐个试。适用于 Modbus RTU
        设备，只读取，不写入。开始后会断开当前连接。
      </p>
      {!mock && (
        <div className="find-ports">
          {items.length ? (
            <Chips
              label="要找的串口"
              tip="find.port"
              options={items.map((p) => [p.id, p.name] as const)}
              value={ports}
              disabled={running}
              onChange={(next) => setExcluded(items.map((p) => p.id).filter((id) => !next.includes(id)))}
            />
          ) : (
            <p className="hint">浏览器要求先授权串口。每个串口只需添加一次，之后会自动列出。</p>
          )}
          <button
            type="button"
            className="btn small"
            disabled={running}
            {...tip('find.add', '正在查找，请先停止')}
            onClick={() =>
              void session.ports.request().catch((err) => session.notify(errorMessage(err), true))
            }
          >
            <Plus size={15} />
            添加串口
          </button>
        </div>
      )}
      <Chips
        label="波特率"
        tip="find.rate"
        options={sortedRates.map((n) => [n, String(n)] as const)}
        value={rates}
        disabled={running}
        onChange={setRates}
      />
      <Chips
        label="校验方式"
        tip="find.parity"
        options={findParities}
        value={parities}
        disabled={running}
        onChange={setParities}
      />
      <div className="find-range">
        {number('起始站号', start, setStart)}
        {number('结束站号', end, setEnd)}
        {number('等待 (ms)', timeout, setTimeoutValue)}
      </div>
      <label className="check" {...tip('find.first', '正在查找，请先停止')}>
        <input
          type="checkbox"
          checked={first}
          disabled={running}
          onChange={(e) => setFirst(e.target.checked)}
        />
        找到设备后，查完同一组参数就停
      </label>
      <label className="check" {...tip('find.slow', '正在查找，请先停止')}>
        <input
          type="checkbox"
          checked={slow}
          disabled={running}
          onChange={(e) => setSlow(e.target.checked)}
        />
        放慢查找，照顾反应慢的设备
      </label>
      <div className="row spread action-line">
        <p className={`hint ${problem ? 'danger' : ''}`}>
          {problem ||
            (plan && count
              ? `全部试完最多约 ${span(findDuration(plan, s.config.serial, count))}。`
              : '请先添加或选择串口。')}
        </p>
        <button
          type="button"
          className={`btn ${running ? 'stop' : 'primary'}`}
          disabled={!running && (!plan || !count || !!s.job)}
          {...tip(
            running ? 'find.stop' : 'find.start',
            s.job ? why(s) : problem ? '上面的设置还没填对' : '请先添加或选择串口',
          )}
          onClick={() => (running ? session.stop() : plan && void session.findDevice(plan))}
        >
          {running ? <Square size={15} /> : <Search size={16} />}
          {running ? '停止' : '开始查找'}
        </button>
      </div>
      {find && (
        <section ref={results} className="find-results" aria-label="查找结果">
          <div className="progress">
            <i
              style={{
                width: (find.outcome === 'done' ? 100 : (find.step / Math.max(1, find.total)) * 100) + '%',
              }}
            />
          </div>
          <p className="hint mono" data-outcome={find.outcome}>
            {find.outcome === 'running'
              ? find.current || '准备中'
              : `${find.outcome === 'stopped' ? '已停止' : '查找完成'}，找到 ${find.hits.length} 个设备。`}
          </p>
          {find.hits.map((hit, i) => (
            <div className="detected row spread" key={i}>
              <span>
                <b>站号 {hit.id}</b> · {hit.name}
                <br />
                <span className="mono">{lineText(hit.line)}</span>
                {hit.ms >= SLOW && ` · 反应较慢，约 ${Number(hit.ms.toPrecision(2))} ms`}
              </span>
              <button
                type="button"
                className="btn primary small"
                disabled={running}
                {...tip('find.use', '正在查找，请先停止')}
                onClick={() => {
                  close()
                  void session.useHit(hit)
                }}
              >
                <Plug size={14} />
                用它连接
              </button>
            </div>
          ))}
          {find.outcome === 'done' && !find.hits.length && !slow && plan && (
            <button
              type="button"
              className="btn"
              {...tip('find.again')}
              onClick={() => {
                setSlow(true)
                void session.findDevice({ ...plan, slow: true })
              }}
            >
              <Search size={15} />
              放慢再找一遍
            </button>
          )}
          {find.outcome === 'done' && !find.hits.length && (
            <p className="hint">
              没有设备应答。可以检查供电和 A/B 接线，再多选几个波特率、加上奇校验，或把站号范围扩大到
              247。不支持 Modbus RTU 的设备无法用这种方式找到，持续输出文本的设备可用「波特率侦探」。
            </p>
          )}
          {find.skipped.map((text) => (
            <p className="hint danger" key={text}>
              {text}
            </p>
          ))}
        </section>
      )}
    </Modal>
  )
}
