// The same replay can quote 12, 4 or 1 time(s) per hour. Compare the total
// after-fee result for equal elapsed time, excluding incomplete hours in all arms.
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const ARMS = [[5, '5m'], [15, '15m'], [60, '1h']]
const MODES = ['base', 'conservative']
const FIELDS = ['net', 'holdNet', 'fees']

function valid(score) {
  return MODES.every(mode => {
    const s = score?.[mode]
    return s && s.fees >= 0 && FIELDS.every(f => Number.isFinite(s[f]) && Math.abs(s[f]) <= Number.MAX_SAFE_INTEGER)
  })
}

function aggregate(scores) {
  const sums = { scored: scores.length, base: null, conservative: null }
  if (!scores.length) return sums
  for (const mode of MODES) {
    sums[mode] = {}
    for (const field of FIELDS) {
      const total = scores.reduce((sum, score) => sum + score[mode][field], 0)
      sums[mode][field] = Number(total.toFixed(8))
    }
  }
  return sums
}

function period(index, startMs, endMs, nowMs) {
  const expectedHours = (endMs - startMs) / HOUR
  const endedHours = Math.max(0, Math.floor((Math.min(endMs, nowMs) - startMs) / HOUR))
  const scores = { '5m': [], '15m': [], '1h': [] }
  for (let h = 0; h < endedHours; h++) {
    const hour = startMs + h * HOUR
    const block = ARMS.map(([minutes, family]) =>
      Array.from({ length: 60 / minutes }, (_, i) => index[family].get(hour + i * minutes * MINUTE)))
    if (block.every(arm => arm.every(Boolean))) {
      ARMS.forEach(([, family], i) => scores[family].push(...block[i]))
    }
  }
  const matched = { hours: scores['1h'].length }
  for (const [, family] of ARMS) matched[family] = aggregate(scores[family])
  return { startMs, endMs, expectedHours, endedHours, matched }
}

// Pass the intersection of the three schedules as [fromMs, toMs). Round
// inward to UTC hours, and split into 24h days from the first shared hour.
export function matchedHours(rows, fromMs, toMs, nowMs = Date.now()) {
  if (![fromMs, toMs, nowMs].every(t => Number.isSafeInteger(t) && t >= 0 && t <= 8.64e15) || fromMs > toMs) {
    throw new RangeError('Expected ordered overlap boundaries and a report time in epoch milliseconds')
  }
  const startMs = Math.ceil(fromMs / HOUR) * HOUR
  const endMs = Math.max(startMs, Math.floor(Math.min(toMs, fromMs + 7 * DAY) / HOUR) * HOUR)
  const index = { '5m': new Map(), '15m': new Map(), '1h': new Map() }
  const conflicts = new Set()
  for (const row of rows) {
    const { minutes, startMs: t, slug, score } = row ?? {}
    const family = ARMS.find(([m]) => m === minutes)?.[1]
    if (!family || !Number.isSafeInteger(t) || t % (minutes * MINUTE) || t < startMs ||
        Math.floor(t / HOUR) * HOUR + HOUR > Math.min(endMs, nowMs) ||
        slug !== `btc-updown-${family}-${t / 1000}` || conflicts.has(slug) || !valid(score)) continue
    const prior = index[family].get(t)
    if (prior && MODES.some(m => FIELDS.some(f => prior[m][f] !== score[m][f]))) {
      conflicts.add(slug)
      index[family].delete(t)
    } else {
      index[family].set(t, score)
    }
  }
  const days = []
  for (let t = startMs; t < endMs; t += DAY) days.push(period(index, t, Math.min(t + DAY, endMs), nowMs))
  return { startMs, endMs, asOfMs: nowMs, conflicts: conflicts.size, total: period(index, startMs, endMs, nowMs), days }
}
