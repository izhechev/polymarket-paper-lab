// Online Up probabilities for the market monitor only. No trades, positions
// or P&L. Each coin and duration has its own four coefficients and scores.
const MINUTE = 60_000
const frames = new Map([['5m',5], ['15m',15], ['1h',60], ['4h',240], ['1d',1440]])
const key = row => row.coin + ':' + row.frame
const probability = p => Number.isFinite(p) && p > 0 && p < 1
const positive = n => Number.isFinite(n) && n > 0
const empty = () => ({trained:0, up:0, weights:[0,0,0,0], scored:0, error:0, baselineError:0})
const ready = m => m.trained >= 100 && Math.min(m.up, m.trained - m.up) >= 20

// One fixed sampling minute per market. Local noon-to-noon can be 23 or
// 25 hours when US daylight saving time changes. Never use a later book.
function eligible(row, atMs) {
  if (!row?.slug || !row.coin || !frames.has(row.frame) ||
      ![row.startMs,row.endMs,atMs].every(Number.isSafeInteger)) return false
  const duration = row.endMs - row.startMs
  const deviation = Math.abs(duration - frames.get(row.frame) * MINUTE)
  if (deviation && !(row.frame === '1d' && deviation === 60 * MINUTE)) return false
  const cutoff = row.startMs + duration / 5
  return atMs >= cutoff && atMs < cutoff + MINUTE
}

// Logistic regression with a fixed offset. A model with zero weights
// forecasts the current midpoint. L2 regularisation shrinks toward it.
function forecast(weights, baseline, x) {
  let z = Math.log(baseline / (1 - baseline))
  for (let i=0; i<x.length; i++) z += x[i] * weights[i]
  return 1 / (1 + Math.exp(-z))
}

export function observe(models, row, sample) {
  if (!eligible(row, sample?.atMs) || sample.partial || row.status === 'missing' || row.status === 'partial') return null
  const {bid, ask, bidSize, askSize, upVolume, downVolume, trades, atMs} = sample
  if (!probability(bid) || !probability(ask) || bid >= ask || !positive(bidSize) || !positive(askSize) ||
      !positive(bidSize + askSize) || !Number.isSafeInteger(trades) || trades < 0 ||
      ![upVolume,downVolume].every(n => Number.isFinite(n) && n >= 0)) return null
  const volume = upVolume + downVolume
  if (!Number.isFinite(volume) || (volume === 0) !== (trades === 0)) return null
  const baseline = (bid + ask) / 2
  // Volumes count shares by outcome, without assuming who initiated a trade.
  const x = Object.freeze([1, 2 * baseline - 1, (bidSize - askSize) / (bidSize + askSize),
    volume ? (upVolume - downVolume) / volume : 0])
  const model = models[key(row)]
  const prediction = model && ready(model) ? forecast(model.weights, baseline, x) : null
  return Object.freeze({group:key(row), slug:row.slug, atMs, x, baseline, prediction})
}

function valid(row, obs) {
  return eligible(row, obs?.atMs) && obs.group === key(row) && obs.slug === row.slug &&
    probability(obs.baseline) && (obs.prediction === null || probability(obs.prediction)) &&
    Array.isArray(obs.x) && obs.x.length === 4 && obs.x[0] === 1 &&
    obs.x.every(n => Number.isFinite(n) && Math.abs(n) <= 1)
}

// The collector commits each resolved slug once. Score the forecast frozen
// at observation time, even if other outcomes have arrived in the meantime.
export function learn(models, row, observation, outcome) {
  if (!['UP','DOWN'].includes(outcome) || !valid(row, observation)) return false
  const model = models[key(row)] ??= empty()
  const y = Number(outcome === 'UP')
  const {baseline, prediction, x} = observation
  if (prediction !== null) {
    model.error += (prediction - y) ** 2
    model.baselineError += (baseline - y) ** 2
    model.scored++
  }
  const residual = y - forecast(model.weights, baseline, x)
  const rate = 0.25 / Math.sqrt(1 + model.trained / 40)
  model.weights = model.weights.map((w,i) => w + rate * (residual * x[i] - 0.1 * w))
  model.trained++
  model.up += y
  return true
}

export function modelReport(models, rows) {
  return rows.filter(row => frames.has(row.frame)).map(row => {
    const m = models[key(row)] ?? empty()
    return {
      coin:row.coin, frame:row.frame, trained:m.trained, scored:m.scored,
      brier:m.scored ? m.error / m.scored : null,
      baseline:m.scored ? m.baselineError / m.scored : null,
      prediction:valid(row, row.observation) ? row.observation.prediction : null,
    }
  })
}
