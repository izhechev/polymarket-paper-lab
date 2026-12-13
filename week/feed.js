// One complete BTC market, or one of its six hourly segments, read-only.
// Model parameters match Paper Lab's original 5-minute recorder in every arm.
const GAMMA = 'https://gamma-api.polymarket.com/markets/slug/'
const BOOK = 'https://clob.polymarket.com/book?token_id='
const STREAM = 'https://ws-subscriptions-clob.polymarket.com/ws/market'
const MAX_GAP = 10_000
const SEGMENT_MS = 600_000
const slugFor = (minutes, startMs) =>
  'btc-updown-' + (minutes === 60 ? '1h' : minutes + 'm') + '-' + startMs / 1000
const wait = ms => new Promise(resolve => setTimeout(resolve, Math.max(ms, 0)))
const numeric = x => (typeof x === 'number' || (typeof x === 'string' && x.trim())) ? Number(x) : NaN
const positive = x => Number.isFinite(x) && x > 0
const array = v => typeof v === 'string' ? JSON.parse(v) : v

async function json(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(6000), redirect: 'manual' })
  if (!res.ok) {
    await res.body?.cancel()
    throw new Error('market data HTTP ' + res.status)
  }
  return res.json()
}

async function metadata(slug, startMs, endMs, retryUntil = startMs) {
  let m
  for (let attempt = 0; ; attempt++) {
    try {
      m = await json(GAMMA + slug)
      break
    } catch (error) {
      if (attempt >= 4 || Date.now() >= retryUntil) throw error
      await wait(500 * 2 ** attempt)
    }
  }
  if (m.slug !== slug || Date.parse(m.endDate) !== endMs ||
      (m.eventStartTime && Date.parse(m.eventStartTime) !== startMs)) {
    throw new Error('Gamma returned the wrong market or duration for ' + slug)
  }
  const labels = array(m.outcomes)?.map(x => String(x).trim().toUpperCase())
  const ids = array(m.clobTokenIds)
  if (labels?.length !== 2 || !labels.includes('UP') || !labels.includes('DOWN') ||
      !Array.isArray(ids) || ids.length !== 2 || ids[0] === ids[1] ||
      !ids.every(id => typeof id === 'string' && /^\d+$/.test(id))) {
    throw new Error('Cannot map both Gamma token IDs for ' + slug)
  }
  const book = {
    tickSize: numeric(m.orderPriceMinTickSize),
    minOrderSizeUsdc: numeric(m.orderMinSize),
    feeRate: numeric(m.feeSchedule?.rate),
  }
  if (!positive(book.tickSize) || !positive(book.minOrderSizeUsdc) ||
      !Number.isFinite(book.feeRate) || book.feeRate < 0 ||
      (m.feeSchedule.exponent != null && Number(m.feeSchedule.exponent) !== 1) ||
      m.feeSchedule.takerOnly === false) {
    throw new Error('Missing or unsupported Gamma book/fee parameters for ' + slug)
  }
  return { up: ids[labels.indexOf('UP')], down: ids[labels.indexOf('DOWN')], book }
}

async function bids(id) {
  const data = await json(BOOK + id)
  if (!Array.isArray(data?.bids) || (data.asset_id && data.asset_id !== id)) {
    throw new Error('invalid bid snapshot')
  }
  const levels = data.bids.map(level => ({ price: numeric(level.price), size: numeric(level.size) }))
  if (levels.some(l => !(l.price > 0 && l.price < 1 && positive(l.size)))) {
    throw new Error('invalid bid level')
  }
  // An empty array from a successful request is a valid zero-bid market.
  return { levels: levels.sort((a, b) => b.price - a.price), timestamp: data.timestamp ?? null }
}

async function upgrade(timeout) {
  // Clear the timeout on a successful upgrade: later aborts could disconnect the socket.
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const res = await fetch(STREAM, {
      headers: { Upgrade: 'websocket' }, signal: controller.signal, redirect: 'manual',
    })
    if (!res.webSocket) {
      await res.body?.cancel()
      throw new Error('WebSocket HTTP ' + res.status)
    }
    return res.webSocket
  } finally {
    clearTimeout(timer)
  }
}

export async function record({ slug, startMs, minutes, onProgress, segment }) {
  const length = minutes * 60_000
  const endMs = startMs + length
  const hourly = minutes === 60
  if (![5, 15, 60].includes(minutes) || !Number.isSafeInteger(startMs) || startMs % length ||
      slug !== slugFor(minutes, startMs) ||
      (hourly && (!Number.isInteger(segment) || segment < 0 || segment > 5))) {
    throw new Error('Invalid BTC market schedule')
  }
  // Only the subscription is segmented. Market identity, quote/exit offsets,
  // and all trade timestamps remain relative to the original UTC hour.
  const from = hourly ? segment * SEGMENT_MS : 0
  const to = hourly ? from + SEGMENT_MS : length
  const begin = startMs + from
  const end = startMs + to
  if (Date.now() >= end) throw new Error('Market or segment has already ended')
  const { up, down, book } = await metadata(slug, startMs, endMs, begin)
  const trades = []
  const problems = new Set()
  const samples = {}
  let firstMessageMs = null
  let lastMessageMs = null
  let feedGapMs = 0
  let reconnects = 0
  let firstSubscription = null
  let lastProgress = 0
  let messages = 0
  const progress = (phase, extra = {}) => {
    lastProgress = Date.now()
    onProgress?.({ phase, trades: trades.length, messages, reconnects, ...extra })
  }

  async function snapshot(label, offset) {
    await wait(startMs + offset - Date.now())
    const requestedMs = Date.now() - startMs
    if (requestedMs > offset + 1000) problems.add(label + ' late')
    const get = async (side, id) => {
      try {
        return await bids(id)
      } catch (error) {
        problems.add(label + ' ' + side + ' ' + error.message)
        return null
      }
    }
    const [u, d] = await Promise.all([get('UP', up), get('DOWN', down)])
    samples[label] = {
      requestedMs, receivedMs: Date.now() - startMs,
      up: u && { source: 'rest', count: u.levels.length, timestamp: u.timestamp },
      down: d && { source: 'rest', count: d.levels.length, timestamp: d.timestamp },
    }
    const pair = { upBids: u?.levels ?? [], downBids: d?.levels ?? [] }
    if (label === 'quote') {
      progress('quote', { upBid: pair.upBids[0]?.price ?? null, downBid: pair.downBids[0]?.price ?? null })
    }
    return pair
  }

  function receive({ data }) {
    const now = Date.now()
    if (data === 'PONG') return
    let events
    try {
      events = JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data))
    } catch {
      if (now >= begin && now < end) problems.add('invalid WebSocket message')
      return
    }
    for (const event of Array.isArray(events) ? events : [events]) {
      const row = event?.payload ?? event
      const type = event?.event_type ?? event?.type ?? row?.event_type ?? row?.type
      if (!['book', 'price_change', 'last_trade_price', 'tick_size_change', 'best_bid_ask'].includes(type)) continue
      messages++
      if (now >= begin && now < end) {
        firstMessageMs ??= now
        feedGapMs = Math.max(feedGapMs, now - (lastMessageMs ?? begin))
        lastMessageMs = now
      }
      if (type !== 'last_trade_price') continue
      const token = row.asset_id ?? row.assetId
      const side = token === up ? 'UP' : token === down ? 'DOWN' : null
      if (!side) continue
      const atMs = Math.round(numeric(row.timestamp) - startMs)
      // Neighboring sockets overlap. Assign a trade to exactly one segment
      // by the exchange timestamp, including late arrivals in the drain time.
      if (atMs < from || atMs >= to) continue
      const price = numeric(row.price)
      const size = numeric(row.size)
      if (!Number.isFinite(atMs) || !positive(size) || !(price > 0 && price < 1)) {
        problems.add('incomplete trade event')
        continue
      }
      trades.push({ atMs, side, price, size, direction: row.side ?? null })
    }
    if (now >= begin && now - lastProgress >= 30_000) progress('recording')
  }

  async function listen() {
    const finish = end + (hourly ? 2000 : 250)
    while (Date.now() < finish) {
      let socket, ping, deadline
      try {
        socket = await upgrade(Math.max(1, Math.min(6000, finish - Date.now())))
        socket.binaryType = 'arraybuffer'
        const closed = new Promise(resolve => {
          socket.addEventListener('message', receive)
          socket.addEventListener('close', resolve, { once: true })
          socket.addEventListener('error', resolve, { once: true })
          deadline = setTimeout(resolve, Math.max(0, finish - Date.now()))
          ping = setInterval(() => {
            try { socket.send('PING') } catch { resolve() }
          }, 10_000)
        })
        socket.accept()
        socket.send(JSON.stringify({ type: 'market', assets_ids: [up, down], custom_feature_enabled: true }))
        firstSubscription ??= Date.now()
        if (firstSubscription > begin) problems.add('subscribed after open')
        progress('subscribed')
        await closed
      } catch (error) {
        progress('reconnecting', { error: error.message })
      } finally {
        clearTimeout(deadline)
        clearInterval(ping)
        socket?.removeEventListener('message', receive)
        try { socket?.close(1000, 'capture complete') } catch { /* already closed */ }
      }
      if (Date.now() >= end) break
      if (Date.now() + 1000 >= begin) {
        reconnects++
        problems.add('WebSocket disconnected')
      }
      await wait(1000)
    }
  }

  const quoteAtMs = 5000
  const exitAt = length - 15_000
  const [quoted, exit, afterDelay] = await Promise.all([
    from === 0 ? snapshot('quote', quoteAtMs) : null,
    to === length ? snapshot('exit', exitAt) : null,
    to === length ? snapshot('afterDelay', exitAt + 150) : null,
    listen(),
  ])
  const upBid = quoted?.upBids[0]?.price ?? 0
  const downBid = quoted?.downBids[0]?.price ?? 0
  if (quoted && (!upBid || !downBid)) problems.add('missing entry bids')
  if (!hourly && !trades.length) problems.add('no trades')
  feedGapMs = Math.max(feedGapMs, end - (lastMessageMs ?? begin))
  const sequenceGap = feedGapMs > MAX_GAP
  if (sequenceGap) problems.add('market feed gap over 10s')
  trades.sort((a, b) => a.atMs - b.atMs)
  const status = problems.size ? 'uncertain' : 'ok'
  progress('finished', { health: status })
  return {
    id: slug, slug, startsAt: new Date(startMs).toISOString(), endsAt: new Date(endMs).toISOString(),
    outcome: null, trades,
    ...(quoted && { quoteAtMs, quote: { upBid, downBid, size: 10 }, quoteDepth: quoted }),
    ...(exit && { exit: { atMs: exitAt, ...exit, afterDelay } }),
    ...(hourly && { segment, tokens: { up, down }, firstMessageMs, lastMessageMs }),
    health: { status, reconnects, sequenceGap, feedGapMs, note: [...problems].join('; ') },
    book, samples, firstSubscription,
  }
}

// Lightweight read-only preflight, no file or storage writes.
export async function probe(minutes) {
  if (![5, 15, 60].includes(minutes)) throw new Error('Unsupported duration')
  const length = minutes * 60_000
  const startMs = Math.floor(Date.now() / length) * length
  const slug = slugFor(minutes, startMs)
  const { up, down, book } = await metadata(slug, startMs, startMs + length)
  const [u, d] = await Promise.all([bids(up), bids(down)])
  const socket = await upgrade(5000)
  let timer
  try {
    socket.binaryType = 'arraybuffer'
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('No matching book received in 5s')), 5000)
      socket.addEventListener('close', () => reject(new Error('Socket closed before book')))
      socket.addEventListener('error', () => reject(new Error('Socket error before book')))
      socket.addEventListener('message', ({ data }) => {
        try {
          const events = JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data))
          for (const event of Array.isArray(events) ? events : [events]) {
            const row = event?.payload ?? event
            if ((event?.event_type ?? event?.type) === 'book' &&
                [up, down].includes(row.asset_id ?? row.assetId) && Array.isArray(row.bids)) resolve()
          }
        } catch { /* ignore non-JSON heartbeat */ }
      })
      socket.accept()
      socket.send(JSON.stringify({ type: 'market', assets_ids: [up, down], custom_feature_enabled: true }))
    })
    return { ok: true, slug, minutes, upLevels: u.levels.length, downLevels: d.levels.length, feeRate: book.feeRate, socket: true }
  } finally {
    clearTimeout(timer)
    try { socket.close(1000, 'preflight complete') } catch { /* already closed */ }
  }
}
