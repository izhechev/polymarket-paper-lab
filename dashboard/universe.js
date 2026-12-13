import { parseGammaArray } from '../week/outcome.js'

export const COINS = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'BNB', 'HYPE']
export const FRAMES = ['5m', '15m', '1h', '4h', '1d']
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const LEAD = 90_000
const GAMMA = 'https://gamma-api.polymarket.com'
const WEEKLY = GAMMA + '/events?series_id=10151&closed=false&active=true&limit=5'
const eastern = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hourCycle: 'h23', hour: '2-digit',
})

// Get UTC minus New York using the offset at the given instant. ET noon and
// the four-hour boundaries are always outside the ambiguous 1-3 am DST shift.
function offset(ms) {
  return ((new Date(ms).getUTCHours() - Number(eastern.format(ms)) + 24) % 24) * HOUR
}

function boundary(wallMs) {
  const approx = wallMs + offset(wallMs)
  return wallMs + offset(approx)
}

export function schedule(nowMs) {
  if (!Number.isSafeInteger(nowMs)) throw Error('Expected timestamp in milliseconds')
  const local = nowMs - offset(nowMs)
  const four = Math.floor(local / (4 * HOUR)) * 4 * HOUR
  const noon = Math.floor((local - 12 * HOUR) / DAY) * DAY + 12 * HOUR
  const periods = [5 * MINUTE, 15 * MINUTE, HOUR].map(length => {
    const start = Math.floor(nowMs / length) * length
    return [start, start + length]
  })
  periods.push([boundary(four), boundary(four + 4 * HOUR)], [boundary(noon), boundary(noon + DAY)])
  return COINS.flatMap(coin => FRAMES.map((frame, i) => {
    const [startMs, endMs] = periods[i]
    return { coin, frame, startMs, endMs, slug: coin.toLowerCase() + '-updown-' + frame + '-' + startMs / 1000 }
  }))
}

async function list(url, fetcher) {
  const response = await fetcher(url, { signal: AbortSignal.timeout(8000), cache: 'no-store', redirect: 'manual' })
  if (!response.ok) {
    await response.body?.cancel()
    throw Error('Gamma returned ' + response.status)
  }
  const rows = await response.json()
  if (!Array.isArray(rows)) throw Error('Invalid Gamma list')
  return rows
}

const positive = n => Number.isFinite(n) && n > 0 ? n : null

function market(m, slot, labels) {
  const found = parseGammaArray(m.outcomes)
  const tokens = parseGammaArray(m.clobTokenIds)
  if (m.active !== true || m.closed !== false || m.enableOrderBook !== true ||
      m.archived === true || typeof m.question !== 'string' || !m.question.trim() ||
      typeof m.conditionId !== 'string' || !/^0x[0-9a-f]{64}$/i.test(m.conditionId) || found?.length !== 2 ||
      !labels.every(name => found.includes(name)) || tokens?.length !== 2 || tokens[0] === tokens[1] ||
      !tokens.every(id => typeof id === 'string' && /^[1-9]\d{0,77}$/.test(id))) return null
  const fee = m.feeSchedule
  const rate = fee?.exponent === 1 && fee.takerOnly === true && Number.isFinite(fee.rate) &&
    fee.rate >= 0 && fee.rate <= 1 ? fee.rate : null
  // Open the data feed before trading is enabled. Never infer tradeability
  // from a token listing or invent default fees for an unknown schedule.
  return { ...slot, conditionId: m.conditionId, question: m.question, labels,
    acceptingOrders: m.acceptingOrders === true,
    feeRate: m.feesEnabled === false ? 0 : rate,
    minSize: positive(m.orderMinSize), tickSize: positive(m.orderPriceMinTickSize),
    tokens: labels.map(name => tokens[found.indexOf(name)]) }
}

function weeklyTargets(events, nowMs) {
  const targets = []
  for (const event of events) {
    if (event?.active !== true || event.closed !== false ||
        !/^what-price-will-bitcoin-hit-/.test(event.slug) ||
        !Array.isArray(event.series) ||
        !event.series.some(s => s?.slug === 'bitcoin-hit-price-weekly' && String(s.id) === '10151') ||
        !Array.isArray(event.markets)) continue
    for (const m of event.markets) {
      // New strikes can be added after the event opens. Each has its own
      // listing time and a separate Yes/No resolution, possibly before expiry.
      const startMs = Date.parse(m?.eventStartTime ?? m?.startDate)
      const endMs = Date.parse(m?.endDate)
      if (typeof m?.slug !== 'string' || !/^will-bitcoin-(reach|dip-to)-[a-z0-9-]+$/.test(m.slug) ||
          !(startMs <= nowMs + LEAD && startMs < endMs && endMs > nowMs && endMs - startMs <= 8 * DAY) ||
          endMs !== Date.parse(event.endDate)) continue
      targets.push(market(m, { coin: 'BTC', frame: '1w', startMs, endMs, slug: m.slug }, ['Yes', 'No']))
    }
  }
  return targets
}

// Two public reads regardless of market count. Weekly contracts are optional
// and cannot interrupt the recurring Up/Down feed.
export async function discover(nowMs, fetcher = fetch) {
  const current = schedule(nowMs)
  const starts = new Set(current.map(s => s.slug))
  const slots = current.concat(schedule(nowMs + LEAD).filter(s => !starts.has(s.slug)))
  const params = new URLSearchParams({ limit: '100', closed: 'false' })
  for (const slot of slots) params.append('slug', slot.slug)
  const [rows, events] = await Promise.all([
    list(GAMMA + '/markets?' + params, fetcher).catch(() => []),
    list(WEEKLY, fetcher).catch(() => []),
  ])
  const markets = slots.map(slot => {
    const matches = rows.filter(m => m?.slug === slot.slug)
    const m = matches[0]
    if (matches.length !== 1 || Date.parse(m.eventStartTime) !== slot.startMs ||
        Date.parse(m.endDate) !== slot.endMs) return null
    return market(m, slot, ['Up', 'Down'])
  }).concat(weeklyTargets(events, nowMs)).filter(Boolean)
  // Never subscribe to the same asset under two different market identities.
  const counts = new Map()
  for (const m of markets) {
    for (const id of [m.slug, m.conditionId, ...m.tokens]) counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return markets.filter(m => [m.slug, m.conditionId, ...m.tokens].every(id => counts.get(id) === 1))
}
