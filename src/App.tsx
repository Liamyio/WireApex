import { useEffect, useState } from 'react'
import {
  Activity,
  Blocks,
  BookOpen,
  Cable,
  CheckCircle2,
  CircleAlert,
  Clock3,
  Download,
  Radar,
  ShieldAlert,
  Square,
  SquareTerminal,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useRegisterSW } from 'virtual:pwa-register/react'
import { duration, IconButton, Modal, session, useMedia, useSession } from './components/common'
import { Connection } from './components/workbench/Connection'
import { FindDevice } from './components/workbench/FindDevice'
import { Terminal } from './components/workbench/Terminal'
import { Scope } from './components/workbench/Scope'
import { Scanner } from './components/workbench/Scanner'
import { Modbus } from './components/workbench/Modbus'
import { Guide } from './components/guide/Guide'
import { TipLayer } from './components/TipLayer'
import { tip, type Tip } from './components/tips'

export type Page = 'terminal' | 'scanner' | 'modbus' | 'config' | 'scope' | 'guide'
const pages: [Page, string, string, LucideIcon][] = [
  ['config', '连接配置', '连接', Cable],
  ['terminal', '通信终端', '终端', SquareTerminal],
  ['scope', '波形示波器', '波形', Activity],
  ['scanner', '波特率侦探', '侦探', Radar],
  ['modbus', 'Modbus RTU', 'Modbus', Blocks],
  ['guide', '功能介绍', '介绍', BookOpen],
]
const longJobs = {
  console: '命令行输入',
  reply: '自动应答',
  watch: '数据监控',
  baud: '波特率扫描',
  ids: '扫描从机',
  poll: '定时读取',
  loop: '循环发送',
  steps: '顺序发送',
}
const kinds = { mock: 'Mock', serial: '串口', ws: 'WebSocket' }

function Status() {
  const s = useSession()
  const [now, setNow] = useState(Date.now)
  const online = s.status === 'online'
  useEffect(() => {
    if (!online) return
    setNow(Date.now())
    const tick = window.setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [online])
  return (
    <>
      <div title={s.label} className={`status ${online ? 'online' : ''}`}>
        <i />
        {kinds[s.config.kind]}{' '}
        {online
          ? '已连接'
          : s.status === 'opening'
            ? '连接中'
            : s.status === 'closing'
              ? '断开中'
              : s.status === 'waiting'
                ? '等待重连'
                : '未连接'}
      </div>
      <span className="time-live mono" title="本次连接时长">
        <Clock3 size={14} />
        {duration(online ? now - s.started : 0)}
      </span>
    </>
  )
}

function Overlays() {
  const { notice, confirmation: c } = useSession()
  return (
    <>
      {notice && (
        <div role="status" className={`toast ${notice.error ? 'is-error' : ''}`}>
          {notice.error ? <CircleAlert size={17} /> : <CheckCircle2 size={17} />}
          <span>{notice.text}</span>
          <IconButton label="关闭提示" onClick={() => session.state.patch({ notice: null })}>
            <X size={15} />
          </IconButton>
        </div>
      )}
      {c && (
        <Modal title={c.title} close={() => session.decide(false)}>
          <div className="confirm-target">
            <ShieldAlert size={19} />
            <strong>{c.target}</strong>
          </div>
          <p>{c.detail}</p>
          {c.frames.length > 0 && (
            <>
              <h3>
                {c.plain ? '即将发送的内容 ' : '即将发送的报文 '}
                <small className="mono">
                  {c.plain ? `${c.frames.length} 行` : `HEX · ${c.frames.length} 帧`}
                </small>
              </h3>
              <pre className="raw">{c.frames.join('\n')}</pre>
            </>
          )}
          <div className="modal-buttons">
            <button className="btn" onClick={() => session.decide(false)}>
              取消
            </button>
            <button className="btn primary" onClick={() => session.decide(true)}>
              {c.action ?? '确认发送'}
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}

function Update() {
  const {
    needRefresh: [available],
    updateServiceWorker,
  } = useRegisterSW()
  const s = useSession()
  const [asking, setAsking] = useState(false)
  if (!available) return null
  const update = async () => {
    await session.recorder.stop()
    session.leaving = true
    await updateServiceWorker(true)
  }
  return (
    <>
      <IconButton
        label="更新应用并重新载入（请先断开设备）"
        tip="update"
        why="请先断开设备"
        disabled={s.status !== 'offline'}
        onClick={() => (session.unsaved ? setAsking(true) : void update())}
      >
        <Download size={17} />
      </IconButton>
      {asking && (
        <Modal title="还有没导出的记录" close={() => setAsking(false)}>
          <p>更新会重新打开页面，没导出的记录会清空。需要保留的话，请先导出再更新。</p>
          <div className="modal-buttons">
            <button className="btn" onClick={() => setAsking(false)}>
              先不更新
            </button>
            <button className="btn stop" onClick={() => void update()}>
              仍然更新
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}

export function App() {
  // Where the guide was opened from, to go back there on a phone.
  const [before, setBefore] = useState<Page>('terminal')
  const [find, setFind] = useState(false)
  const mobile = useMedia('(max-width: 820px)')
  // Nothing connects by itself, so a phone starts where that is done.
  const [page, setPage] = useState<Page>(mobile ? 'config' : 'terminal')
  const s = useSession()
  const current = !mobile && (page === 'scope' || page === 'config') ? 'terminal' : page
  const [watching, setWatching] = useState(false)
  // The curves of the monitor belong next to its table where there is room.
  const curves = current === 'modbus' && watching && !!s.watch?.plots
  const scopeVisible = mobile ? current === 'scope' : current === 'terminal' || curves
  const nav = (
    <nav aria-label="工作台导航">
      {pages
        .filter(([key]) => (mobile ? key !== 'guide' : key !== 'scope' && key !== 'config'))
        .map(([key, name, short, Icon]) => (
          <button
            key={key}
            aria-label={name}
            aria-current={key === current ? 'page' : undefined}
            {...tip(`nav.${key}` satisfies Tip)}
            onClick={() => setPage(key)}
          >
            <Icon size={18} />
            {mobile ? short : name}
          </button>
        ))}
    </nav>
  )
  const active =
    s.job && s.job in longJobs && !s.confirmation ? longJobs[s.job as keyof typeof longJobs] : null
  const showStop =
    active &&
    (s.job === 'loop' || s.job === 'steps' || s.job === 'reply' || s.job === 'console'
      ? current !== 'terminal'
      : s.job === 'baud'
        ? current !== 'scanner'
        : current !== 'modbus')
  return (
    <div className="workspace">
      <header className="topbar">
        <h1 className="brand">
          <img src={`${import.meta.env.BASE_URL}icon.svg`} alt="" />
          <span>
            Wire<span>Apex</span>
          </span>
        </h1>
        {!mobile && nav}
        <div className="session-tools">
          <Status />
          <i className="divider" />
          {window.isSecureContext && <Update />}
          {mobile && (
            <IconButton
              label="功能介绍"
              tip="nav.guide"
              aria-pressed={current === 'guide'}
              onClick={() => {
                if (current !== 'guide') setBefore(current)
                setPage(current === 'guide' ? before : 'guide')
              }}
            >
              <BookOpen size={19} />
            </IconButton>
          )}
        </div>
      </header>
      <main>
        <div className="sidebar" hidden={mobile && current !== 'config'}>
          <Connection find={() => setFind(true)} />
        </div>
        <div className="main-area" hidden={mobile && current === 'config'}>
          <div className="page" hidden={current !== 'terminal'}>
            {current === 'terminal' && <span className="sr-only">通信终端</span>}
            <Terminal key={s.config.kind} active={current === 'terminal'} />
          </div>
          <div className="page" hidden={current !== 'scanner'}>
            <Scanner key={s.config.kind} />
          </div>
          <div className="page" hidden={current !== 'modbus'}>
            <Modbus
              key={s.config.kind}
              watching={setWatching}
              seeCurves={mobile ? () => setPage('scope') : undefined}
            />
          </div>
          <div className="page" hidden={current !== 'guide'}>
            <Guide mobile={mobile} go={setPage} />
          </div>
          <div className="scope-container" hidden={!scopeVisible}>
            <Scope mobile={mobile} visible={scopeVisible} />
          </div>
        </div>
      </main>
      {mobile && nav}
      {showStop && (
        <button className="stop-all" {...tip('stop-all')} onClick={() => session.stop()}>
          <Square size={13} />
          停止{active}
        </button>
      )}
      {find && <FindDevice close={() => setFind(false)} />}
      <Overlays />
      <TipLayer />
    </div>
  )
}
