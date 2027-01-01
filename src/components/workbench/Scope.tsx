import { useEffect, useRef, useState } from 'react'
import { Activity, ChevronDown, ChevronUp, Maximize2, Minimize2, Pause, Play, Trash2 } from 'lucide-react'
import { IconButton, Select, session, useSession } from '../common'
import { tip, why } from '../tips'
import { ChannelEditor, Readouts, useChannelLabels, type Reading } from './Channels'
import type { WaveSnapshot } from '../../workers/waves'
import { draw } from './plot'

const spans = [1, 2, 5, 10, 30, 60, 300, 1800, 3600]
const spanText = (s: number) => (s < 300 ? `${s} s` : s < 3600 ? `${s / 60} 分钟` : `${s / 3600} 小时`)
const legend = (data: WaveSnapshot): Reading[] => data.traces.map(({ points: _, ...reading }) => reading)
export function Scope({ mobile, visible }: { mobile: boolean; visible: boolean }) {
  const s = useSession()
  const { paused, status, started, config } = s
  const [collapse, setCollapse] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [labels, setLabels] = useState<Reading[]>([])
  const [hidden, setHidden] = useState(new Set<string>())
  const [span, setSpan] = useState(5)
  const [editing, setEditing] = useState<string | null>(null)
  const [names, rename] = useChannelLabels(config.kind)
  const ref = useRef<HTMLCanvasElement>(null)
  const shot = useRef<WaveSnapshot | null>(null)
  const hiddenView = !mobile && collapse && !expanded
  const online = status === 'online'
  // An ended recording is measured from its last sample, so the window can still be changed.
  const mode = !online ? 'ended' : paused ? 'frozen' : 'live'
  const mockMode = config.kind === 'mock' ? config.mock.mode + config.mock.format : ''
  const clear = () => {
    shot.current = null
    setLabels([])
    setHidden(new Set())
    session.clearWaves()
  }
  useEffect(() => {
    shot.current = null
    setLabels([])
    setHidden(new Set())
  }, [started, config.kind, mockMode])
  useEffect(() => {
    if (mobile) setExpanded(false)
  }, [mobile])
  useEffect(() => {
    if (paused && shot.current) setLabels(legend(shot.current))
  }, [paused])
  useEffect(() => {
    if (!expanded || editing !== null) return
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExpanded(false)
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [expanded, editing])
  useEffect(() => {
    const canvas = ref.current
    if (!visible || !canvas || hiddenView) return
    let released = false,
      busy = false,
      reported = false,
      last = 0,
      lastLegend = 0,
      raf = 0
    const paint = () => draw(canvas, shot.current, hidden, span)
    const resize = new ResizeObserver(paint)
    resize.observe(canvas)
    paint()
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame)
      if (busy || now - last < 1000 / 32 || !canvas.clientWidth || document.hidden) return
      busy = true
      last = now
      session.engine
        .call('wave', {
          span: span * 1000,
          width: Math.min(canvas.clientWidth, 2048),
          ended: mode === 'ended',
        })
        .then((data) => {
          if (released) return
          shot.current = data
          paint()
          if (mode === 'ended') cancelAnimationFrame(raf)
          if (now - lastLegend >= 120 || !lastLegend) {
            setLabels(legend(data))
            lastLegend = now
          }
        })
        .catch((err) => {
          if (released) return
          // One failure must not freeze the plot for good. Retry slowly and report once.
          last = performance.now() + 1000
          if (!reported) console.error('波形刷新失败，每秒重试', err)
          reported = true
        })
        .finally(() => {
          busy = false
        })
    }
    if (mode !== 'frozen') raf = requestAnimationFrame(frame)
    return () => {
      released = true
      resize.disconnect()
      cancelAnimationFrame(raf)
    }
  }, [mode, span, hidden, visible, hiddenView, started, mockMode])
  // Slow readings need a longer window, or there would hardly be a line.
  const { watch } = s
  const pause = watch && !watch.rounds && watch.plots ? watch.interval : 0
  useEffect(() => {
    const enough = spans.find((n) => n * 100 >= pause) ?? spans.at(-1)!
    if (pause) setSpan((now) => Math.max(now, enough))
  }, [pause])
  const toggle = (name: string) => {
    const next = new Set(hidden)
    if (next.has(name)) next.delete(name)
    else next.add(name)
    setHidden(next)
  }
  return (
    <section className={`scope panel ${expanded ? 'expanded' : ''} ${hiddenView ? 'collapsed' : ''}`}>
      <header className="panel-header">
        <h2>
          <Activity />
          波形示波器
        </h2>
        <div className="row scope-tools">
          <Select
            label="时间窗口"
            tip="span"
            why="画面已暂停，先点「恢复」"
            className="small-select mono"
            value={span}
            disabled={paused}
            options={spans.map((n) => [n, `最近 ${spanText(n)}`])}
            onChange={(v) => setSpan(Number(v))}
          />
          <button
            className={`btn small pause ${paused ? 'active' : ''}`}
            disabled={!online}
            {...tip(paused ? 'resume' : 'pause', why({ ...s, job: null }))}
            onClick={() => session.state.patch({ paused: !paused })}
          >
            {paused ? <Play size={14} /> : <Pause size={14} />}
            {paused ? '恢复' : '暂停'}
          </button>
          <IconButton label="清除波形" tip="wave.clear" onClick={clear}>
            <Trash2 />
          </IconButton>
          {!mobile && (
            <>
              <i className="divider" />
              <IconButton
                label={expanded ? '退出放大' : '放大波形'}
                tip={expanded ? 'wave.shrink' : 'wave.expand'}
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? <Minimize2 /> : <Maximize2 />}
              </IconButton>
              {!expanded && (
                <IconButton
                  label={hiddenView ? '展开波形' : '折叠波形'}
                  tip={hiddenView ? 'wave.unfold' : 'wave.fold'}
                  onClick={() => setCollapse(!collapse)}
                >
                  {hiddenView ? <ChevronUp /> : <ChevronDown />}
                </IconButton>
              )}
            </>
          )}
        </div>
      </header>
      {!hiddenView && (
        <div className="scope-body">
          {labels.length > 0 && (
            <Readouts data={labels} names={names} hidden={hidden} toggle={toggle} edit={setEditing} />
          )}
          <div className="canvas-wrap">
            <canvas ref={ref} aria-label="实时波形" role="img" />
            {!labels.length && (
              <div className="plot-empty">
                {online ? '等待 CSV、键值对或数据监控的数值' : '连接设备后显示波形'}
              </div>
            )}
            {labels.length > 0 && labels.every((t) => hidden.has(t.name)) && (
              <div className="plot-empty">点击通道名称显示曲线</div>
            )}
          </div>
        </div>
      )}
      {editing !== null && (
        <ChannelEditor
          channel={editing}
          names={names}
          others={labels.map((c) => c.name).filter((name) => name !== editing)}
          save={(label) => rename(editing, label)}
          close={() => setEditing(null)}
        />
      )}
    </section>
  )
}
