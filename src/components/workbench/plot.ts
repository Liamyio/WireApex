import type { WaveSnapshot } from '../../workers/waves'

// Measured against the light work surface. Legend labels and traces use the same colors.
export const palette = [
  '#b65336',
  '#316b8c',
  '#217965',
  '#96600f',
  '#7b589e',
  '#a44464',
  '#347774',
  '#475e9b',
  '#924826',
  '#56742e',
  '#9c547c',
  '#087684',
  '#795e3a',
  '#5d5297',
  '#a24545',
  '#346c54',
]

/** Readings of one channel share their decimals, so digits stay aligned while values change. */
export function readings(values: number[]) {
  const scale = Math.max(...values.map(Math.abs))
  return values.map((n) => {
    if (n === 0 && (scale >= 1e9 || scale < 1e-4)) return '0'
    if (scale >= 1e9 || scale < 1e-4) return n.toExponential(2)
    const places = scale >= 1e5 ? 0 : scale >= 1 ? 2 : 2 - Math.floor(Math.log10(scale))
    return n.toFixed(places).replace(/^-(?=[0.]+$)/, '')
  })
}
export function periodText(ms: number | null) {
  if (ms === null) return '—'
  if (ms >= 999.5) return (ms / 1000).toFixed(2) + ' s'
  return ms.toFixed(ms < 99.95 ? 1 : 0) + ' ms'
}

export function domain(low: number, high: number) {
  if (!Number.isFinite(low) || !Number.isFinite(high)) return { low: 0, high: 100 }
  if (low >= 0 && high <= 100 && high - low > 42) return { low: 0, high: 100 }
  const pad = (high - low) * 0.1 || Math.abs(low) * 0.1 || 1
  const raw = (high - low + 2 * pad) / 4
  const scale = Math.pow(10, Math.floor(Math.log10(raw)))
  const step = [1, 2, 2.5, 5, 10].map((n) => n * scale).find((v) => v >= raw) ?? raw
  return { low: Math.floor((low - pad) / step) * step, high: Math.ceil((high + pad) / step) * step }
}

/** Canvas stays out of React's reconciliation path. Values are timestamped in the worker. */
export function draw(
  canvas: HTMLCanvasElement,
  snapshot: WaveSnapshot | null,
  hidden: Set<string>,
  seconds: number,
) {
  const w = canvas.clientWidth,
    h = canvas.clientHeight
  if (!w || !h) return
  const ratio = Math.min(window.devicePixelRatio || 1, 3)
  const width = Math.round(w * ratio),
    height = Math.round(h * ratio)
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
  ctx.clearRect(0, 0, w, h)
  const traces = snapshot?.traces ?? []
  const end = snapshot?.end ?? 0
  // Every second keeps the same width from the first sample on. Missing history stays blank.
  const start = end - seconds * 1000
  let min = Infinity,
    max = -Infinity
  for (const t of traces)
    if (!hidden.has(t.name)) {
      for (let j = 0; j < t.points.length; j += 2) {
        let v = t.points[j + 1]
        if (t.points[j] < start) {
          // Count a line entering from the left only by its height at the edge of the plot.
          if (!(t.points[j + 2] >= start)) continue
          v += ((t.points[j + 3] - v) * (start - t.points[j])) / (t.points[j + 2] - t.points[j])
        }
        min = Math.min(min, v)
        max = Math.max(max, v)
      }
    }
  const { low, high } = domain(min, max)
  const dx = w < 560 ? 5 : 10,
    dy = h < 136 ? 2 : 4
  const precision = Math.max(0, Math.min(6, Math.ceil(-Math.log10((high - low) / dy)) + 1))
  const labels = Array.from({ length: dy + 1 }, (_, i) =>
    Number((high - ((high - low) * i) / dy).toFixed(precision)),
  ).map((n) => (Math.abs(n) > 99999 || (n !== 0 && Math.abs(n) < 0.001) ? n.toExponential(1) : String(n)))
  const left = Math.max(38, Math.max(...labels.map((n) => n.length)) * 7 + 16)
  const right = w - 16,
    top = 13,
    bottom = h - 25
  const x = (at: number) => left + ((at - start) / Math.max(1, end - start)) * (right - left)
  const y = (v: number) => bottom - ((v - low) / (high - low)) * (bottom - top)
  ctx.font = '11px "JetBrains Mono", monospace'
  ctx.lineWidth = 1
  ctx.fillStyle = '#756861'
  ctx.textAlign = 'right'
  ctx.textBaseline = 'middle'
  ctx.beginPath()
  for (let i = 0; i <= dy; i++) {
    const py = Math.round(top + ((bottom - top) * i) / dy) + 0.5
    ctx.moveTo(left, py)
    ctx.lineTo(right, py)
    ctx.fillText(labels[i], left - 11, py)
  }
  ctx.textAlign = 'center'
  ctx.textBaseline = 'top'
  for (let i = 0; i <= dx; i++) {
    const px = Math.round(left + ((right - left) * i) / dx) + 0.5
    ctx.moveTo(px, top)
    ctx.lineTo(px, bottom)
    const minutes = seconds >= 300
    const at = ((start - end) * (dx - i)) / dx / (minutes ? 60000 : 1000)
    const label = i === dx ? (minutes ? '0 分' : '0 s') : Number(at.toFixed(seconds < 2 ? 2 : 1)) + ''
    ctx.fillText(label, px, bottom + 9)
  }
  ctx.strokeStyle = 'rgba(130,96,65,.19)'
  ctx.setLineDash([3, 4])
  ctx.stroke()
  ctx.setLineDash([])
  ctx.save()
  ctx.beginPath()
  ctx.rect(left, top - 2, right - left, bottom - top + 4)
  ctx.clip()
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  traces.forEach(({ points, name, slot }) => {
    if (!points.length || hidden.has(name)) return
    const color = palette[slot % palette.length]
    const path = new Path2D()
    let lastX = 0,
      lastY = 0,
      count = 0
    for (let j = 0; j < points.length; j += 2) {
      if (points[j + 2] < start) continue
      lastX = x(points[j])
      lastY = y(points[j + 1])
      if (count++ === 0) path.moveTo(lastX, lastY)
      else path.lineTo(lastX, lastY)
    }
    if (!count) return
    ctx.strokeStyle = color + '0a'
    ctx.lineWidth = 4
    ctx.stroke(path)
    ctx.strokeStyle = color
    ctx.lineWidth = 1.8
    ctx.stroke(path)
    ctx.beginPath()
    ctx.arc(lastX, lastY, 2.6, 0, 2 * Math.PI)
    ctx.fillStyle = color
    ctx.fill()
  })
  ctx.restore()
}
