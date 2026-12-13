import { replayCapture } from '../src/domain/replay.ts'
import { DEFAULT_REPLAY_SETTINGS } from '../src/domain/types.ts'

const FIVE = 300_000
const BLOCK = 3 * FIVE
const DAY = 96 * BLOCK
const WEEK = 7 * DAY
const MODES = ['base', 'conservative']
const FIELDS = ['net', 'holdNet', 'paired', 'oneSided', 'noFill', 'fees', 'pairSpread', 'unpairedNet']

const probability = p => Number.isFinite(p) && p >= 0 && p <= 1
const level = v => probability(v?.price) && Number.isFinite(v.size) && v.size >= 0
const validBook = book => [book?.upBids, book?.downBids].every(
  levels => Array.isArray(levels) && levels.every(level),
)

// The replay loop uses window-relative times for both durations. Keep the two
// queue assumptions on the same set of windows, even when only one needs depth.
export function scoreWindow(window) {
  const { outcome, quote, quoteAtMs, exit, health, trades, book } = window ?? {}
  if (
    (outcome !== 'UP' && outcome !== 'DOWN') || health?.status !== 'ok' ||
    !probability(book?.feeRate) || !probability(quote?.upBid) || !probability(quote?.downBid) ||
    !Number.isFinite(quote.size) || !Number.isFinite(quoteAtMs) || quoteAtMs < 0 ||
    !Number.isFinite(exit?.atMs) || exit.atMs <= quoteAtMs ||
    !validBook(exit) || (exit.afterDelay !== undefined && !validBook(exit.afterDelay)) ||
    !Array.isArray(trades) || !trades.every(t => level(t) && Number.isFinite(t.atMs) &&
      t.atMs >= 0 && (t.side === 'UP' || t.side === 'DOWN'))
  ) return null

  const capture = { expectedWindows: 1, windows: [window] }
  const score = {}
  for (const mode of MODES) {
    const [r] = replayCapture(capture, DEFAULT_REPLAY_SETTINGS, mode).results
    if (r.windowClass === 'excluded') return null
    // At settlement each winning share pays $1, including the winning leg
    // of each pair. The hold case uses the very same fills and no exit sale.
    score[mode] = {
      net: r.net,
      holdNet: (outcome === 'UP' ? r.upFilled : r.downFilled) - r.entryCost,
      paired: Number(r.windowClass === 'paired'),
      oneSided: Number(r.windowClass === 'one-sided'),
      noFill: Number(r.windowClass === 'none'),
      fees: r.exitFees,
      pairSpread: r.pairSpread,
      unpairedNet: r.oneSidedNet,
    }
  }
  return validScore(score) ? score : null
}

function validScore(score) {
  return MODES.every(mode => {
    const s = score?.[mode]
    return s && FIELDS.every(field => Number.isFinite(s[field])) &&
      s.fees >= 0 && [s.paired, s.oneSided, s.noFill].every(n => n === 0 || n === 1) &&
      s.paired + s.oneSided + s.noFill === 1
  })
}

export function aggregate(scores) {
  const result = { scored: scores.length, base: null, conservative: null }
  if (scores.length) {
    for (const mode of MODES) {
      const sums = {}
      for (const field of FIELDS) {
        const total = scores.reduce((sum, score) => sum + score[mode][field], 0)
        sums[field] = Number(total.toFixed(8))
      }
      result[mode] = sums
    }
  }
  return result
}

function period(startMs, endMs, nowMs, index) {
  const raw = {}
  const elapsed = Math.max(0, Math.min(endMs, nowMs) - startMs)
  for (const [family, duration] of [['5m', FIVE], ['15m', BLOCK]]) {
    const ended = Math.floor(elapsed / duration)
    const scores = []
    let captured = 0
    const data = index[family]
    for (let i = 0; i < ended; i++) {
      const time = startMs + i * duration
      if (data.has(time)) captured++
      const score = data.get(time)
      if (score) scores.push(score)
    }
    raw[family] = { expected: (endMs - startMs) / duration, ended, captured, ...aggregate(scores) }
  }

  // Compare identical periods of exposure. A missing, uncertain or unresolved
  // market removes the entire 15-minute block from both matched samples.
  const short = []
  const long = []
  for (let time = startMs; time + BLOCK <= startMs + elapsed; time += BLOCK) {
    const big = index['15m'].get(time)
    if (!big) continue
    const small = [time, time + FIVE, time + 2 * FIVE].map(t => index['5m'].get(t))
    if (small.every(Boolean)) {
      short.push(...small)
      long.push(big)
    }
  }
  const matched = { blocks: long.length, '5m': aggregate(short), '15m': aggregate(long) }
  return { startMs, endMs, raw, matched }
}

// Each day runs for exactly 24h from the shared start, independent of DST.
export function summarize(rows, startMs, nowMs = Date.now()) {
  if (!Number.isSafeInteger(startMs) || startMs % BLOCK || !Number.isFinite(nowMs)) {
    throw new RangeError('Expected a 15-minute UTC boundary and a finite report time in milliseconds')
  }
  const endMs = startMs + WEEK
  const index = { '5m': new Map(), '15m': new Map() }
  const conflicts = new Set()
  for (const row of rows) {
    const { minutes, startMs: time, slug, score } = row ?? {}
    if (minutes !== 5 && minutes !== 15) continue
    const duration = minutes * 60_000
    if (!Number.isSafeInteger(time) || time % duration || time < startMs ||
        time + duration > Math.min(endMs, nowMs) ||
        slug !== `btc-updown-${minutes}m-${time / 1000}` || conflicts.has(slug)) continue
    const data = index[`${minutes}m`]
    const prior = data.get(time)
    if (!validScore(score)) {
      if (!prior) data.set(time, null)
    } else if (prior && MODES.some(m => FIELDS.some(f => prior[m][f] !== score[m][f]))) {
      // Pending rows can be upgraded. Conflicting scores must be investigated.
      conflicts.add(slug)
      data.set(time, null)
    } else {
      data.set(time, score)
    }
  }
  const days = Array.from({ length: 7 }, (_, i) =>
    period(startMs + i * DAY, startMs + (i + 1) * DAY, nowMs, index))
  return {
    startMs, endMs, asOfMs: nowMs, conflicts: conflicts.size,
    total: period(startMs, endMs, nowMs, index), days,
  }
}
