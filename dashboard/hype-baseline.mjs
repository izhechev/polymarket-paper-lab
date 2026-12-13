// Standalone reproduction of the pre-test asset comparison. Never used to refit live.
const step = 900
const start = Date.parse('2026-12-05T23:00:00Z') / 1000
const end = Date.parse('2026-12-12T23:00:00Z') / 1000
const iso = t => new Date(t * 1000).toISOString()
const coins = ['BTC', 'HYPE', 'ETH', 'SOL', 'XRP', 'DOGE', 'BNB', 'ZEC']

async function returns(coin) {
  // Coinbase timestamps mark candle opens. Include one preceding close for
  // the first return, and exclude any extra candles at or after the cutoff.
  const closes = new Map()
  for (let until = end; until > start - step;) {
    const from = Math.max(start - step, until - 3 * 86400)
    const url = `https://api.exchange.coinbase.com/products/${coin}-USD/candles?granularity=900&start=${from}&end=${until}`
    const res = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: 'error' })
    if (!res.ok) throw Error(`${coin} HTTP ${res.status}`)
    for (const [t, , , , close] of await res.json()) {
      if (t < from || t >= until) continue
      if (!Number.isSafeInteger(t) || t % step || closes.has(t) || !Number.isFinite(close) || close <= 0) {
        throw Error(`${coin} invalid or duplicate candle at ${t}`)
      }
      closes.set(t, close)
    }
    until = from
  }
  const series = []
  for (let t = start; t < end; t += step) {
    const change = Math.log(closes.get(t) / closes.get(t - step))
    if (!Number.isFinite(change)) throw Error(`${coin} missing close for interval starting ${iso(t)}`)
    series.push(change)
  }
  return series
}

function compare(btc, asset) {
  const mean = values => values.reduce((a, b) => a + b, 0) / values.length
  const x = mean(btc), y = mean(asset)
  let xx = 0, yy = 0, xy = 0, opposite = 0, nonzero = 0
  for (const [i, a] of asset.entries()) {
    xx += (btc[i] - x) ** 2
    yy += (a - y) ** 2
    xy += (btc[i] - x) * (a - y)
    if (btc[i] * a < 0) opposite++
    if (btc[i] && a) nonzero++
  }
  if (!xx || !yy) throw Error('Cannot compare a constant series')
  return { correlation: xy / Math.sqrt(xx * yy), beta: xy / xx, opposite, nonzero }
}

const series = {}
for (let i = 0; i < coins.length; i += 3) {
  await Promise.all(coins.slice(i, i + 3).map(async coin => { series[coin] = await returns(coin) }))
}
const comparison = Object.fromEntries(coins.slice(1).map(coin => [coin, compare(series.BTC, series[coin])]))
console.log(JSON.stringify({
  source: 'Coinbase Exchange USD', benchmark: 'BTC', intervalSeconds: step,
  firstOpen: iso(start), lastClose: iso(end), intervals: series.BTC.length, comparison,
}, null, 2))
