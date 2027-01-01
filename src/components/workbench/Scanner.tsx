import { useRef, useState } from 'react'
import {
  Check,
  CircleHelp,
  Ear,
  ListFilter,
  Plus,
  Radio,
  Radar,
  ScanSearch,
  Square,
  Trophy,
} from 'lucide-react'
import { baudOptions, bestBaud } from '../../services/scanner/baud'
import { uint, type Format } from '../../protocols/raw'
import { connected } from '../../services/session'
import { tip, why } from '../tips'
import { Select, Segmented, session, useSession } from '../common'

export function Scanner() {
  const s = useSession()
  const [active, setActive] = useState(false)
  const [rates, setRates] = useState(baudOptions)
  const [custom, setCustom] = useState('')
  const [duration, setDuration] = useState('500')
  const [format, setFormat] = useState<Format>('text')
  const [probe, setProbe] = useState('AT')
  const [expect, setExpect] = useState('OK')
  const [match, setMatch] = useState<Format>('text')
  const [checkRtu, setCheckRtu] = useState(false)
  const [crlf, setCrlf] = useState(true)
  const [extra, setExtra] = useState<number[]>([])
  const running = s.job === 'baud'
  const locked = !!s.job
  const ws = s.config.kind === 'ws'
  const results = s.baudResults
  const best = bestBaud(results, s.baudActive)
  const silent = results.every((r) => !r.size && !r.error)
  const online = connected(s)
  const blocked = why(s)
  const change = (n: number) =>
    setRates((current) => (current.includes(n) ? current.filter((x) => x !== n) : [...current, n]))
  const preset = (rtu: boolean) => {
    setFormat(rtu ? 'hex' : 'text')
    setProbe(rtu ? '01 03 00 00 00 01 84 0A' : 'AT')
    setMatch(rtu ? 'hex' : 'text')
    setExpect(rtu ? '01 03' : 'OK')
    setCheckRtu(rtu)
    setCrlf(!rtu)
  }
  const choose = (next: boolean) => {
    setActive(next)
    if (next && s.config.kind === 'mock' && s.config.mock.mode === 'modbus' && probe === 'AT') preset(true)
  }
  const top = useRef<HTMLDivElement>(null)
  const add = () => {
    try {
      const n = uint('波特率', custom, 1, 12000000)
      if (![...baudOptions, ...extra].includes(n)) setExtra((prev) => [...prev, n])
      if (!rates.includes(n)) setRates((prev) => [...prev, n])
      setCustom('')
    } catch (err) {
      session.notify((err as Error).message, true)
    }
  }
  const start = () =>
    void session.scanBaud({
      rates,
      duration: Number(duration),
      active: active
        ? {
            command: { format, input: probe, eol: crlf ? 'crlf' : 'none', crc: 'none' },
            match: { format: match, value: expect, checkRtu: match === 'hex' && checkRtu },
          }
        : undefined,
    })
  return (
    <section className="panel tool-panel scanner">
      <header className="panel-header">
        <h2>
          <Radar />
          波特率侦探
        </h2>
        {!ws && (
          <Segmented
            label="探测模式"
            options={[
              [
                'passive',
                <>
                  <Ear size={15} />
                  被动只读
                </>,
              ],
              [
                'active',
                <>
                  <Radio size={15} />
                  主动探测
                </>,
              ],
            ]}
            value={active ? 'active' : 'passive'}
            disabled={locked}
            tips={{ passive: 'scan.passive', active: 'scan.active' }}
            why={blocked}
            onChange={(v) => choose(v === 'active')}
          />
        )}
      </header>
      <div className="tool-scroll" ref={top}>
        {ws ? (
          <div className="unsupported">
            <Radio />
            <h3>当前连接使用 WebSocket 透传</h3>
            <p>网关没有提供远程配置波特率的协议。请切换到串口或 Mock，再启动探测。</p>
          </div>
        ) : (
          <>
            <div className="tool-section">
              <div className="row spread">
                <h3>
                  <ListFilter size={17} />
                  候选波特率{' '}
                  <span className="muted mono">
                    {rates.length} / {baudOptions.length + extra.length}
                  </span>
                </h3>
                <button
                  className="subtle-link"
                  disabled={locked}
                  {...tip('scan.all', blocked)}
                  onClick={() =>
                    setRates(
                      rates.length === baudOptions.length + extra.length ? [] : [...baudOptions, ...extra],
                    )
                  }
                >
                  {rates.length === baudOptions.length + extra.length ? '清空选择' : '全选'}
                </button>
              </div>
              <div className="baud-grid">
                {[...baudOptions, ...extra].map((n) => (
                  <button
                    className="baud-chip"
                    key={n}
                    disabled={locked}
                    aria-pressed={rates.includes(n)}
                    {...tip('scan.rate', blocked)}
                    onClick={() => change(n)}
                  >
                    {rates.includes(n) && <Check size={14} />}
                    {n}
                  </button>
                ))}
                <div className="baud-add">
                  <input
                    aria-label="添加候选波特率"
                    placeholder="自定义"
                    inputMode="numeric"
                    value={custom}
                    disabled={locked}
                    onChange={(e) => setCustom(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') add()
                    }}
                  />
                  <button
                    aria-label="添加到候选"
                    disabled={!custom || locked}
                    {...tip('scan.add', locked ? blocked : '先在左边填一个速度', '添加到候选')}
                    onClick={add}
                  >
                    <Plus size={15} />
                  </button>
                </div>
              </div>
              {active && (
                <div className="probe">
                  <div className="row">
                    <span className="muted">预设</span>
                    <button
                      className="btn small"
                      disabled={locked}
                      {...tip('scan.at', blocked)}
                      onClick={() => preset(false)}
                    >
                      AT
                    </button>
                    <button
                      className="btn small"
                      disabled={locked}
                      {...tip('scan.rtu', blocked)}
                      onClick={() => preset(true)}
                    >
                      Modbus 只读 03
                    </button>
                  </div>
                  <div className="form-row">
                    <div className="field">
                      探测报文
                      <div className="input-shell">
                        <Select
                          label="探测报文格式"
                          tip="probe.format"
                          why={blocked}
                          value={format}
                          onChange={(v) => setFormat(v as Format)}
                          options={[
                            ['text', '文本'],
                            ['hex', 'HEX'],
                          ]}
                          disabled={locked}
                        />
                        <input
                          className="mono"
                          aria-label="探测报文"
                          value={probe}
                          disabled={locked}
                          onChange={(e) => setProbe(e.target.value)}
                        />
                      </div>
                      {format === 'text' ? (
                        <label className="check" {...tip('probe.crlf', blocked)}>
                          <input
                            type="checkbox"
                            checked={crlf}
                            disabled={locked}
                            onChange={(e) => setCrlf(e.target.checked)}
                          />
                          追加 CRLF
                        </label>
                      ) : (
                        <span className="hint">HEX 请输入完整报文，含所需校验字节。</span>
                      )}
                    </div>
                    <div className="field">
                      预期响应
                      <div className="input-shell">
                        <Select
                          label="响应匹配模式"
                          tip="probe.match"
                          why={blocked}
                          value={match}
                          onChange={(v) => setMatch(v as Format)}
                          options={[
                            ['text', '关键字'],
                            ['hex', 'HEX 帧头'],
                          ]}
                          disabled={locked}
                        />
                        <input
                          className="mono"
                          value={expect}
                          aria-label="预期响应"
                          disabled={locked}
                          onChange={(e) => setExpect(e.target.value)}
                        />
                      </div>
                      {match === 'hex' && (
                        <label className="check" {...tip('probe.crc', blocked)}>
                          <input
                            type="checkbox"
                            disabled={locked}
                            checked={checkRtu}
                            onChange={(e) => setCheckRtu(e.target.checked)}
                          />
                          校验响应 CRC16-MODBUS
                        </label>
                      )}
                    </div>
                  </div>
                </div>
              )}
              <div className="row spread action-line">
                <div className="row">
                  <span>每档采样</span>
                  <div className="mini-input">
                    <input
                      aria-label="采样时长"
                      disabled={locked}
                      inputMode="numeric"
                      value={duration}
                      onChange={(e) => setDuration(e.target.value)}
                    />
                    ms
                  </div>
                  <span className="muted">静置 200 ms</span>
                </div>
                <button
                  className={`btn ${running ? 'stop' : 'primary'}`}
                  disabled={(!online || locked || !rates.length) && !running}
                  {...tip(
                    running ? 'scan.stop' : active ? 'scan.ask' : 'scan.listen',
                    blocked ?? '先勾选至少一个速度',
                  )}
                  onClick={running ? () => session.stop() : start}
                >
                  {running ? <Square size={16} /> : <ScanSearch size={17} />}
                  {running ? '停止扫描' : '开始扫描'}
                </button>
              </div>
              <p className="hint">
                {!online
                  ? '请先连接串口或 Mock。'
                  : active
                    ? '每档发一次探测报文，回答看得懂但不匹配时再发一次，首次匹配即结束。扫描完成后可应用匹配的波特率。'
                    : '只监听设备主动输出的文本，按可读率、换行和字节熵排序。静默从机可用主动探测。'}
              </p>
            </div>
            <section className="tool-section results">
              <div className="row spread">
                <h3>
                  <Trophy size={17} />
                  探测结果
                </h3>
                {running && (
                  <span className="mono accent">
                    {s.testing || '准备中'} {s.testing ? 'bps' : ''} · {s.baudStep}/{s.baudTotal}
                  </span>
                )}
              </div>
              <div className="progress">
                <i
                  style={{
                    width: `${!s.baudTotal ? 0 : !running && best?.matched ? 100 : (results.length / s.baudTotal) * 100}%`,
                  }}
                />
              </div>
              {!running && results.length > 0 && (
                <div className="detected row spread">
                  {best ? (
                    <>
                      <span>
                        <b>
                          {s.baudActive ? '匹配' : '推荐'} {best.baud} bps
                        </b>{' '}
                        · {best.points} 分
                      </span>
                      {s.config.serial.baudRate === best.baud ? (
                        <span className="rx row">
                          <Check size={16} />
                          当前配置
                        </span>
                      ) : (
                        <button
                          className="btn primary small"
                          disabled={locked || !online}
                          {...tip('scan.apply', blocked)}
                          onClick={() => void session.changeRate(best.baud)}
                        >
                          应用 {best.baud}
                        </button>
                      )}
                    </>
                  ) : silent ? (
                    s.baudActive ? (
                      '设备没有回答。请检查接线和供电，或换一种预设。Modbus 设备用「Modbus 只读 03」。'
                    ) : active ? (
                      '已改用主动探测。请在上面选好探测报文，再点「开始扫描」。'
                    ) : (
                      <>
                        <span>设备没有主动发数据，所以听不出波特率。可以先问它一句，再看哪一档有回答。</span>
                        <button
                          className="btn primary small"
                          disabled={locked}
                          {...tip('scan.switch', blocked)}
                          onClick={() => {
                            choose(true)
                            // The probe to send is chosen above the results.
                            top.current?.scrollTo({ top: 0 })
                          }}
                        >
                          <Radio size={15} />
                          改用主动探测
                        </button>
                      </>
                    )
                  ) : s.baudActive ? (
                    '没有响应匹配预期条件。'
                  ) : (
                    '结果接近、样本不足或数据不可读，暂不推荐。'
                  )}
                </div>
              )}
              {results.length > 0 ? (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>波特率</th>
                        <th>接收字节</th>
                        <th>可读率</th>
                        <th>换行</th>
                        <th>字节熵</th>
                        <th>{s.baudActive ? '匹配' : '评分'}</th>
                        <th>配置</th>
                      </tr>
                    </thead>
                    <tbody>
                      {results.map((r) => (
                        <tr key={r.baud}>
                          <td>{r.baud}</td>
                          <td>{r.size}</td>
                          <td>{(r.readable * 100).toFixed(1)}%</td>
                          <td>{r.lines}</td>
                          <td>{r.entropy.toFixed(2)}</td>
                          <td>
                            {r.error ? (
                              <span className="danger" title={r.error}>
                                失败
                              </span>
                            ) : !r.size ? (
                              '无数据'
                            ) : s.baudActive ? (
                              r.matched ? (
                                '已匹配'
                              ) : (
                                '不匹配'
                              )
                            ) : (
                              <div className="score">
                                <i style={{ width: r.points + '%' }} />
                                {r.points}
                              </div>
                            )}
                          </td>
                          <td>
                            <button
                              className="subtle-link"
                              disabled={
                                !r.size ||
                                locked ||
                                !online ||
                                !!r.error ||
                                r.baud === s.config.serial.baudRate
                              }
                              {...tip(
                                'scan.apply',
                                blocked ??
                                  (r.baud === s.config.serial.baudRate
                                    ? '现在用的就是这个速度'
                                    : '这个速度下没有收到数据'),
                              )}
                              onClick={() => void session.changeRate(r.baud)}
                            >
                              {r.baud === s.config.serial.baudRate ? '当前' : '应用'}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="waiting">
                  <CircleHelp size={19} />
                  {running ? '采集数据中…' : '选择候选档位后开始扫描'}
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </section>
  )
}
