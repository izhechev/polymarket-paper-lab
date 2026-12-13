import { outcomeFromGammaMarket, parseGammaArray } from '../week/outcome.js'

function confirmed(market, row) {
  const weekly = row.frame === '1w'
  const start = market.eventStartTime ?? (weekly ? market.startDate : null)
  if (market.closed !== true || market.acceptingOrders !== false ||
      (market.resolutionStatus ?? market.umaResolutionStatus) !== 'resolved' ||
      !/^0x[0-9a-f]{64}$/i.test(row.conditionId) || market.conditionId !== row.conditionId ||
      Date.parse(start) !== row.startMs || Date.parse(market.endDate) !== row.endMs ||
      !(row.startMs < row.endMs) || (!weekly && row.endMs > Date.now())) return null

  // Discovery normalizes the tokens into Up/Down or Yes/No order. Gamma's
  // original order can differ, so match each token to its own label.
  const labels = parseGammaArray(market.outcomes)
  const prices = parseGammaArray(market.outcomePrices)
  const tokens = parseGammaArray(market.clobTokenIds)
  const expected = weekly ? ['Yes', 'No'] : ['Up', 'Down']
  if (labels?.length !== 2 || prices?.length !== 2 || tokens?.length !== 2 ||
      row.labels?.length !== 2 || row.tokens?.length !== 2 || tokens[0] === tokens[1] ||
      !expected.every((label, i) => row.labels[i] === label && labels.includes(label) &&
        typeof row.tokens[i] === 'string' && /^[1-9]\d{0,77}$/.test(row.tokens[i]) &&
        tokens[labels.indexOf(label)] === row.tokens[i]) ||
      !prices.every(p => [0, 1, '0', '1'].includes(p)) || Number(prices[0]) === Number(prices[1])) return null

  // Weekly targets can resolve before the end of the week. They have no
  // Up/Down price-to-beat check and never generate an Up/Down training label.
  if (weekly) return labels[prices.findIndex(p => Number(p) === 1)].toUpperCase()
  return outcomeFromGammaMarket(market, row.slug).outcome
}

// A missing, conflicting or unavailable result remains in the caller's retry queue.
export async function winners(rows, fetcher = fetch) {
  const result = new Map()
  const batch = rows.slice(0, 24)
  const params = new URLSearchParams({ limit: '100', closed: 'true' })
  for (const row of batch) {
    if (typeof row?.slug === 'string' && /^[a-z0-9-]{1,160}$/.test(row.slug) &&
        batch.filter(r => r?.slug === row.slug).length === 1) params.append('slug', row.slug)
  }
  if (!params.has('slug')) return result
  let markets
  try {
    const res = await fetcher('https://gamma-api.polymarket.com/markets?' + params, {
      signal: AbortSignal.timeout(7500), redirect: 'manual', cache: 'no-store',
    })
    if (!res.ok) {
      await res.body?.cancel()
      return result
    }
    markets = await res.json()
  } catch {
    return result
  }
  if (!Array.isArray(markets)) return result
  for (const slug of params.getAll('slug')) {
    const matches = markets.filter(m => m?.slug === slug)
    if (matches.length !== 1) continue
    const winner = confirmed(matches[0], batch.find(r => r?.slug === slug))
    if (winner) result.set(slug, winner)
  }
  return result
}
