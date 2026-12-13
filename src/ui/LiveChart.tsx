import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'
import { ChartNoAxesCombined } from 'lucide-react'
import '../live-chart.css'

type Interval = '5m' | '15m' | '1h'
type Point = { at: number; net: number; report?: boolean }
type Props = { points: Point[]; interval: Interval; startMs?:number }
const durations = { '5m': 300_000, '15m': 900_000, '1h': 3_600_000 }
const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Vienna', hour: '2-digit', minute: '2-digit',
})
const date = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Vienna', day: 'numeric', month: 'short',
})

const height = 225
const top = 14
const bottom = 190
const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(x, max))
function dollars(value: number, digits = 2) {
  const magnitude = Math.abs(value).toFixed(digits)
  const sign = Number(magnitude) === 0 ? '' : value < 0 ? '−' : '+'
  return sign + '$' + magnitude
}

function ticksFor(low: number, high: number) {
  if (high === low) return [-0.02, -0.01, 0, 0.01, 0.02]
  const target = Math.max(0.00001, (high - low) / 4)
  const power = 10 ** Math.floor(Math.log10(target))
  const step = ([1, 1.5, 2, 2.5, 3, 4, 5, 7.5, 10].find(n => n * power >= target) ?? 10) * power
  const from = Math.floor(low / step + 1e-8)
  const to = Math.ceil(high / step - 1e-8)
  return Array.from({ length: Math.max(2, to - from + 1) }, (_, i) => (from + i) * step)
}

function accumulate(points: Point[]) {
  let total = 0
  let low = 0
  let high = 0
  const series = points.map(({ at, net, report }) => {
    total += net
    low = Math.min(low, total)
    high = Math.max(high, total)
    return { at, net, total, report }
  })
  return { series, low, high, total }
}

export function LiveChart({ points, interval, startMs }: Props) {
  const uid = useId()
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(500)
  const [selection, select] = useState<number | null>(null)
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    const resize = () => setWidth(Math.max(1, node.clientWidth))
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const first = points[0]
  const last = points.at(-1)
  if (!first || !last) {
    return (
      <div ref={ref} className="paper-curve paper-curve-empty">
        <ChartNoAxesCombined aria-hidden size={29} strokeWidth={1.7} />
        <strong>No scored markets yet</strong>
        <span>Profit appears after the first verified result.</span>
      </div>
    )
  }

  const firstPoint = first
  const step = durations[interval]
  const start = Math.min(startMs ?? firstPoint.at - step, firstPoint.at - 1)
  const span = last.at - start
  const { series, low, high, total } = accumulate(points)
  const ticks = ticksFor(low, high)
  const min = ticks[0] ?? 0
  const max = ticks.at(-1) ?? 1
  const precision = [2, 3, 4, 5, 6].find(digits => ticks.every(t => Math.abs(t - Number(t.toFixed(digits))) < 1e-8)) ?? 6
  const left = Math.max(57, 13 + 7 * Math.max(dollars(min, precision).length, dollars(max, precision).length))
  const right = Math.max(left + 1, width - 12)
  const x = (time: number) => left + (time - start) / span * (right - left)
  const y = (value: number) => top + (max - value) / (max - min) * (bottom - top)
  const baseline = y(0)
  const path = 'M' + left + ' ' + baseline + series.map(p => 'L' + x(p.at).toFixed(2) + ' ' + y(p.total).toFixed(2)).join('')
  const snapshot = last.report === true
  const index = selection === null ? -1 : series.findIndex(p => p.at === selection)
  const cursor = series[index]
  const marker = cursor ?? { ...last, total }
  const cx = x(marker.at)
  const cy = y(marker.total)
  const showDate = date.format(start) !== date.format(last.at)
  const longRange = span >= 2 * 86_400_000
  const labelWidth = showDate && !longRange ? 126 : 75
  const cols = Math.max(1, Math.min(
    points.length, longRange ? Math.floor(span / 86_400_000) : 7, Math.floor((right - left) / labelWidth),
  ))
  const readout = (at: number, net: number, sum: number) =>
    date.format(at) + ' ' + clock.format(at) + (marker.report ? ' Vienna, report total ' : ' Vienna, window ' + dollars(net, precision) + ', cumulative ') + dollars(sum, precision)

  function inspect(e: PointerEvent<HTMLDivElement>) {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left
    const at = start + clamp((px - left) / (right - left), 0, 1) * span
    let best = firstPoint
    for (const p of points) {
      if (Math.abs(p.at - at) < Math.abs(best.at - at)) best = p
    }
    select(best.at)
  }
  function navigate(e: KeyboardEvent<HTMLDivElement>) {
    const current = index < 0 ? points.length - 1 : index
    let next = current
    switch (e.key) {
      case 'Home': next = 0; break
      case 'End': next = points.length - 1; break
      case 'ArrowLeft': case 'ArrowDown': next--; break
      case 'ArrowRight': case 'ArrowUp': next++; break
      case 'Escape': select(null); return
      default: return
    }
    e.preventDefault()
    select(points[clamp(next, 0, points.length - 1)]?.at ?? null)
  }

  return (
    <div
      ref={ref} className="paper-curve" role="slider" tabIndex={0}
      aria-label={'Cumulative paper profit for ' + interval + ' markets in Vienna time. Use arrow keys to inspect closes.'}
      aria-valuemin={1} aria-valuemax={points.length} aria-valuenow={(cursor ? index + 1 : points.length)}
      aria-valuetext={readout(marker.at, cursor?.net ?? last.net, marker.total)}
      onPointerMove={inspect} onPointerDown={inspect}
      onPointerLeave={e => { if (e.pointerType === 'mouse') select(null) }}
      onPointerCancel={() => select(null)}
      onFocus={e => { if (e.currentTarget.matches(':focus-visible')) select(last.at) }}
      onKeyDown={navigate} onBlur={() => select(null)}
    >
      <svg width="100%" height={height} viewBox={'0 0 ' + width + ' ' + height} aria-hidden="true">
        <defs>
          <linearGradient id={uid + 'fill'} x2="0" y2="1">
            <stop stopColor="#f6a521" stopOpacity=".33" />
            <stop offset="1" stopColor="#ffc552" stopOpacity=".09" />
          </linearGradient>
          <radialGradient id={uid + 'point'} cx="32%" cy="24%" r="80%">
            <stop stopColor="#fffef0" />
            <stop offset=".25" stopColor="#ffde6e" />
            <stop offset=".7" stopColor="#ff9810" />
            <stop offset="1" stopColor="#c55906" />
          </radialGradient>
        </defs>
        <g className="paper-curve-grid">
          {ticks.map(t => (
            <g key={t}>
              <line x1={left} x2={right} y1={y(t)} y2={y(t)} stroke={t === 0 ? '#946832' : '#e5c992'} />
              <text x={left - 10} y={y(t) + 4} textAnchor="end">{dollars(t, precision)}</text>
            </g>
          ))}
          <text x={left - 10} y={215} textAnchor="end" className="paper-curve-zone">Vienna</text>
          {Array.from({ length: cols + 1 }, (_, i) => {
            const time = start + Math.round((span / 60_000) * i / cols) * 60_000
            const text = longRange ? date.format(time) : (showDate ? date.format(time) + ' ' : '') + clock.format(time)
            return (
              <g key={i}>
                <line x1={x(time)} x2={x(time)} y1={top} y2={bottom} stroke="#dab065" strokeDasharray="2 4" />
                <text x={x(time)} y={215} textAnchor={i === 0 ? 'start' : i === cols ? 'end' : 'middle'}>{text}</text>
              </g>
            )
          })}
        </g>
        <path d={path + 'L' + right + ' ' + baseline + 'Z'} fill={'url(#' + uid + 'fill)'} />
        <g strokeLinejoin="round" strokeLinecap="round" fill="none">
          <path d={path} stroke="#fffaf0" strokeWidth="4.5" />
          <path d={path} stroke="#065d62" strokeWidth="2.4" strokeDasharray={snapshot ? "5 4" : undefined} />
        </g>
        {cursor && <line x1={cx} x2={cx} y1={top} y2={bottom} stroke="#184847" strokeDasharray="4 3" />}
        <circle cx={cx} cy={cy} r="9" fill="#ffc143" opacity=".38" />
        <circle cx={cx} cy={cy} r="6.5" fill="#fffdf3" stroke="#085459" strokeWidth="1.5" />
        <circle cx={cx} cy={cy} r="4.7" fill={'url(#' + uid + 'point)'} />
      </svg>
      {cursor && (
        <div className="paper-curve-reading" aria-hidden="true"
          style={{ left: clamp(cx - 94, 2, width - 190), top: cy < 106 ? 112 : 8 }}>
          <div>{date.format(cursor.at)} · {clock.format(cursor.at)} Vienna</div>
          <span>Total <b>{dollars(cursor.total, precision)}</b></span>
          {cursor.report ? <span>Recorder update</span> : <span>Window <b>{dollars(cursor.net, precision)}</b></span>}
        </div>
      )}
    </div>
  )
}
