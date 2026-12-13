// Public market prints, independent of the simulated fills. Data API v2 uses
// the condition ID and returns block timestamps in seconds, so prints may lag.
import { readMarket } from './public-feed.js'

const periods = { '5m': 300, '15m': 900, '1h': 3600 }
const parseArray = v => typeof v === 'string' ? JSON.parse(v) : v

export async function fetchTape(slug) {
  const match = typeof slug === 'string' && /^(btc|hype)-updown-(5m|15m|1h)-(\d{10})$/.exec(slug)
  if (!match || (match[1]==='hype' && match[2]!=='15m')) throw Error('Invalid tape market')
  const start = Number(match[3])
  const duration = periods[match[2]]
  const end = start + duration
  if (start % duration !== 0) throw Error('Invalid market schedule')

  const market = await readMarket('https://gamma-api.polymarket.com/markets/slug/' + slug)
  const id = market?.conditionId
  const tokens = parseArray(market?.clobTokenIds)
  const labels = parseArray(market?.outcomes)
  if (market?.slug !== slug || typeof id !== 'string' || !/^0x[0-9a-f]{64}$/i.test(id) ||
      Date.parse(market.eventStartTime) !== start * 1000 || Date.parse(market.endDate) !== end * 1000 ||
      !Array.isArray(tokens) || tokens.length !== 2 || tokens[0] === tokens[1] ||
      !tokens.every(t => typeof t === 'string' && /^\d+$/.test(t)) ||
      !Array.isArray(labels) || labels.length !== 2 || !labels.includes('Up') || !labels.includes('Down')) {
    throw Error('Inconsistent market metadata')
  }

  // Request one taker row per fill. Several genuine fills can share the same
  // second, price and size. Preserve the exchange order within each second.
  const page = await readMarket('https://data-api.polymarket.com/v2/trades?condition=' + id + '&limit=15&taker_only=true')
  if (!Array.isArray(page?.data)) throw Error('Invalid public trade feed')
  const trades = []
  for (const row of page.data) {
    if (row?.slug !== slug || row.condition_id !== id) continue
    const index = tokens.indexOf(row.token_id)
    if (index === -1 || labels[index] !== row.outcome ||
        (row.outcome_index != null && row.outcome_index !== index)) continue
    const { timestamp, price, size } = row
    if (!Number.isSafeInteger(timestamp) || timestamp < start || timestamp >= end ||
        !Number.isFinite(price) || price <= 0 || price >= 1 ||
        !Number.isFinite(size) || size <= 0) continue
    // Explicit allow-list keeps identities and transaction details server-side.
    trades.push({
      at: timestamp * 1000,
      side: labels[index].toUpperCase(),
      direction: row.side === 'BUY' || row.side === 'SELL' ? row.side : null,
      price,
      size,
    })
  }
  return trades.sort((a, b) => b.at - a.at).slice(0, 15)
}
