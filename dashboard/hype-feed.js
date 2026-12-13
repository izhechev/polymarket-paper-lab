// Fixed before the HYPE trial. Both moves are log returns in percent.
import { outcomeFromGammaMarket, parseGammaArray } from '../week/outcome.js'
import { MINUTE } from '../week/plan.js'
import { sale } from './discovery.js'

export const BETA = 0.77678
export const THRESHOLD = 0.05
const interval = 15 * MINUTE
const aligned = at => Number.isSafeInteger(at) && at > 0 && at % interval === 0
const slug = at => 'hype-updown-15m-' + at / 1000
const gamma = at => 'https://gamma-api.polymarket.com/markets/slug/' + slug(at)
const positive = n => Number.isFinite(n) && n > 0
const sizeOK = n => positive(n) && n <= 10
const decimal = n => typeof n === 'number' || (typeof n === 'string' && /^\d+(?:\.\d+)?$/.test(n)) ? Number(n) : NaN
const sign = n => n > 0 ? 'UP' : 'DOWN'

// Coinbase timestamps the start of each bucket. The fifth minute can
// appear in the response even though it is outside the predictor.
function minutes(candles, start) {
  const slots = []
  for (let i = 0; i < 4; i++) {
    const rows = candles.filter(c => Array.isArray(c) && c[0] === start + i * 60)
    if (!rows.length) { slots.push(null); continue }
    if (rows.length !== 1) return null
    const [,low,high,o,c,volume] = rows[0]
    if (![low,high,o,c,volume].every(positive) || low > Math.min(o,c) || high < Math.max(o,c)) return null
    slots.push([o,c])
  }
  return slots
}

// Keep the venue, USD product, time range and predictor fixed. If Exchange
// fails or omits minutes, try the same Coinbase market via Advanced Trade.
// Never stitch partial series together, replace a valid price or backfill.
async function move(asset, at, read, clock, trace) {
  const start = at / 1000
  const range = '&start=' + start + '&end=' + (start + 240)
  let partial
  for (const api of ['exchange','advanced']) {
    if (api === 'advanced' && clock() >= at + 7 * MINUTE) return null
    let rows
    try {
      if (api === 'exchange') {
        // Reserve time for the second host within the existing 75s tick.
        rows = await read('https://api.exchange.coinbase.com/products/' + asset +
          '-USD/candles?granularity=60' + range, 20000)
      } else {
        const data = await read('https://api.coinbase.com/api/v3/brokerage/market/products/' +
          asset + '-USD/candles?granularity=ONE_MINUTE' + range)
        if (Array.isArray(data?.candles)) rows = data.candles.map(c =>
          [c?.start,c?.low,c?.high,c?.open,c?.close,c?.volume].map(decimal))
      }
    } catch (error) {
      trace[api] = Number.isInteger(error?.status) ? error.status : 'unavailable'
      continue
    }
    if (!Array.isArray(rows)) { trace[api] = 'unavailable'; continue }
    const slots = minutes(rows,start)
    if (!slots) { trace[api] = 'invalid'; return null }
    if (slots.includes(null)) { trace[api] = 'missing'; partial = slots; continue }
    if (partial?.some((pair,i) => pair && (pair[0] !== slots[i][0] || pair[1] !== slots[i][1]))) {
      trace[api] = 'conflict'
      return null
    }
    const open = slots[0][0], close = slots[3][1]
    const change = 100 * Math.log(close / open)
    if (!Number.isFinite(change)) { trace[api] = 'invalid'; return null }
    trace[api] = 'ok'
    return {change,open,close}
  }
  return null
}

// Both the opening and settlement must identify exactly this market.
function identity(m, at) {
  const labels = parseGammaArray(m?.outcomes)
  const ids = parseGammaArray(m?.clobTokenIds)
  if (m?.slug !== slug(at) || Date.parse(m.eventStartTime) !== at || Date.parse(m.endDate) !== at + interval ||
      typeof m.conditionId !== 'string' || !/^0x[0-9a-f]{64}$/i.test(m.conditionId) ||
      labels?.length !== 2 || !labels.includes('Up') || !labels.includes('Down') ||
      ids?.length !== 2 || ids[0] === ids[1] || !ids.every(id => typeof id === 'string' && /^\d+$/.test(id))) return null
  return [ids[labels.indexOf('Up')], ids[labels.indexOf('Down')]]
}

function levels(list) {
  if (!Array.isArray(list) || !list.length) return null
  const rows = list.map(v => ({price:decimal(v?.price), size:decimal(v?.size)}))
  if (!rows.every(({price,size}) => positive(price) && price < 1 && positive(size))) return null
  if (new Set(rows.map(r => r.price)).size !== rows.length) return null
  return rows.sort((a,b) => b.price - a.price)
}

function bids(book, id, market, observed) {
  const time = decimal(book?.timestamp)
  if (book?.asset_id !== id || book.market !== market.conditionId ||
      !Number.isSafeInteger(time) || time > observed + 500 || observed - time > 30000 ||
      decimal(book.min_order_size) !== market.orderMinSize) return null
  const buys = levels(book.bids)
  const sells = levels(book.asks)
  if (!buys || !sells || buys[0].price >= sells.at(-1).price) return null
  return buys
}

export async function opening(at, read, clock) {
  const row = { hype:null, btc:null, adjusted:null, side:null, plain:null, observed:clock(), up:null, down:null, reason:null }
  const inTime = () => Number.isSafeInteger(row.observed) && row.observed >= at + 5*MINUTE && row.observed < at + 7*MINUTE
  const skip = reason => ({...row, reason:inTime() ? reason : 'late'})
  if (!aligned(at) || !inTime()) return {...row, reason:'late'}
  row.feed = {HYPE:{},BTC:{}}
  const [h,b] = await Promise.all(['HYPE','BTC'].map(asset => move(asset, at, read, clock, row.feed[asset])))
  const hype=h?.change??null, btc=b?.change??null
  // Keep the sampled prices in the private ledger for later reconciliation.
  // Never replace a live signal with a subsequent candle download.
  const inputs={hype:h && [h.open,h.close],btc:b && [b.open,b.close],readAt:clock()}
  Object.assign(row, {hype, btc, inputs,observed:inputs.readAt})
  if (hype == null || btc == null || !inTime()) return skip('spot')
  row.adjusted = hype - BETA * btc
  if (!hype) return skip('flat')
  if (Math.abs(row.adjusted) < THRESHOLD) return skip('weak')
  row.side = sign(row.adjusted)
  row.plain = sign(hype)

  // Choose both sides before fetching a book. If either hypothetical sale
  // cannot fill all ten shares, neither strategy gets credited.
  let failure = 'market'
  try {
    const m = await read(gamma(at))
    row.observed = clock()
    const ids = identity(m, at)
    const fee = m?.feeSchedule
    if (!inTime() || !ids || m.active !== true || m.closed !== false || m.acceptingOrders !== true ||
        m.enableOrderBook !== true || !sizeOK(m.orderMinSize) || m.feesEnabled !== true ||
        fee?.exponent !== 1 || fee.takerOnly !== true || !positive(fee.rate) || fee.rate > 1) return skip('market')
    failure = 'book'
    const books = await Promise.all(ids.map(id => read('https://clob.polymarket.com/book?token_id=' + id)))
    row.observed = clock()
    const [upBids, downBids] = books.map((b,i) => bids(b, ids[i], m, row.observed))
    if (!inTime() || !upBids || !downBids || upBids[0].price + downBids[0].price >= 1) return skip('book')
    const up = sale(downBids, fee.rate)
    const down = sale(upBids, fee.rate)
    return up && down ? {...row, up, down} : skip('book')
  } catch {
    row.observed = clock()
    return skip(failure)
  }
}

export async function resolve(at, read) {
  if (!aligned(at)) return null
  try {
    const m = await read(gamma(at))
    if (!identity(m, at) || m.closed !== true || m.acceptingOrders !== false ||
        (m.resolutionStatus != null && m.resolutionStatus !== 'resolved')) return null
    const prices = parseGammaArray(m.outcomePrices)
    if (prices?.length !== 2 || !prices.every(p => [0,1,'0','1'].includes(p))) return null
    return outcomeFromGammaMarket(m, slug(at)).outcome
  } catch {
    return null
  }
}
