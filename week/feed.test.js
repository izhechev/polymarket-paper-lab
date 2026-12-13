import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { probe, record } from './feed.js'
import { scoreWindow } from './score.js'

const startMs = Date.parse('2026-12-12T09:00:00Z')
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(startMs - 60_000)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function fixture(minutes, { gamma, quiet, fail, disconnected, rejectUpgrade, malformed } = {}) {
  const endMs = startMs + minutes * 60_000
  const slug = 'btc-updown-' + (minutes === 60 ? '1h' : minutes + 'm') + '-' + startMs / 1000
  const progress = []
  const snapshots = []
  const sent = []
  const sockets = []
  let rejectNext = rejectUpgrade
  let disconnectOnce = disconnected
  class FakeSocket extends EventTarget {
    accept() {
      this.accepted = true
    }
    emit(data) {
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }))
    }
    send(text) {
      if (!this.accepted) throw new Error('socket not accepted')
      sent.push(text)
      if (text === 'PING') return
      this.emit([{ event_type: 'book', bids: [], asset_id: '123' }])
      if (quiet) return
      this.tick = setInterval(() => {
        if (disconnectOnce && Date.now() >= startMs + 8000) {
          disconnectOnce = false
          this.dispatchEvent(new Event('close'))
          return
        }
        this.emit({ event_type: 'price_change', price_changes: [] })
        if (Date.now() !== startMs + 10_000) return
        const sendTrade = (id, ms, side) => this.emit({
          event_type: 'last_trade_price', asset_id: id, side, timestamp: String(startMs + ms),
          price: '0.45', size: malformed ? null : '46.24',
        })
        sendTrade('123', 9807, 'BUY')
        sendTrade('456', 9613, 'SELL')
        sendTrade('123', -1, 'SELL')
        sendTrade('456', endMs - startMs, 'BUY')
        sendTrade('9999', 9100, 'SELL')
      }, 5000)
    }
    close() {
      clearInterval(this.tick)
      this.closed = true
    }
  }
  vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
    if (url.endsWith('/' + slug)) return { ok: true, json: async () => ({
      slug, eventStartTime: new Date(startMs).toISOString(), endDate: new Date(endMs).toISOString(),
      outcomes: '["Down","Up"]', clobTokenIds: '["123","456"]',
      orderPriceMinTickSize: 0.01, orderMinSize: 5,
      feeSchedule: { rate: minutes === 60 ? 0.01 : 0.05, exponent: 1, takerOnly: true },
      ...gamma,
    }) }
    if (opts.headers?.Upgrade === 'websocket') {
      if (rejectNext) {
        rejectNext = false
        return { status: 503 }
      }
      const webSocket = new FakeSocket()
      sockets.push(webSocket)
      return { webSocket }
    }
    const token = new URL(url).searchParams.get('token_id')
    snapshots.push(Date.now() - startMs)
    if (fail && Date.now() === endMs - 14_850 && token === '456') return { status: 502 }
    const price = token === '123' ? '0.51' : '0.48'
    const bids = Date.now() > endMs - 20_000 && token === '123' ? []
      : [{ price: '0.01', size: '40' }, { price, size: '20' }]
    return { ok: true, json: async () => ({ asset_id: token, bids }) }
  }))
  const options = { minutes, startMs, slug, onProgress: p => progress.push(p) }
  return { options, sent, snapshots, sockets, progress }
}

it.each([5, 15])('records both sides of a complete %i-minute market', async minutes => {
  const { options, sent, snapshots, sockets, progress } = fixture(minutes)
  const result = record(options)
  await vi.runAllTimersAsync()
  const w = await result
  const exit = minutes * 60_000 - 15_000
  expect(w.quote).toEqual({ upBid: 0.48, downBid: 0.51, size: 10 })
  expect(w.outcome).toBeNull()
  expect(w.trades).toEqual([
    { atMs: 9613, direction: 'SELL', side: 'UP', size: 46.24, price: 0.45 },
    { atMs: 9807, direction: 'BUY', side: 'DOWN', size: 46.24, price: 0.45 },
  ])
  // Both trades are large enough to clear even the longer queue. Only the
  // seller of UP shares can fill our bid on that token.
  const score = scoreWindow({ ...w, outcome: 'UP' })
  for (const mode of ['base', 'conservative']) {
    expect(score[mode]).toMatchObject({ oneSided: 1, paired: 0 })
    expect(score[mode].holdNet).toBeCloseTo(5.2)
  }
  expect(snapshots).toEqual([5000, 5000, exit, exit, exit + 150, exit + 150])
  expect(w.exit.atMs).toBe(exit)
  expect(w.exit.afterDelay.downBids).toEqual([])
  expect(w.health.status).toBe('ok')
  expect(w.samples.afterDelay.down.count).toBe(0)
  expect(sockets[0].closed).toBe(true)
  expect(JSON.parse(sent[0]).assets_ids).toEqual(['456', '123'])
  expect(sent).toContain('PING')
  expect(progress.map(p => p.phase)).toEqual(expect.arrayContaining(['subscribed', 'quote', 'finished']))
  expect(vi.getTimerCount()).toBe(0)
})

it.each([
  [{ fail: true }, 'afterDelay UP market data HTTP 502'],
  [{ quiet: true }, 'market feed gap'],
  [{ disconnected: true }, 'disconnected'],
  [{ malformed: true }, 'incomplete trade event'],
])('excludes damaged captures %o', async (opts, message) => {
  const { options, sockets } = fixture(5, opts)
  const result = record(options)
  await vi.runAllTimersAsync()
  const w = await result
  expect(w.health.status).toBe('uncertain')
  expect(w.health.note).toContain(message)
  expect(sockets.every(s => s.closed)).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})

it('rejects mismatched metadata before opening sockets', async () => {
  for (const gamma of [{ slug: 'wrong' }, { endDate: new Date(startMs).toISOString() }, { outcomes: ['Up', 'Up'] }, { feeSchedule: null }]) {
    const { options, sockets } = fixture(15, { gamma })
    await expect(record(options)).rejects.toThrow()
    expect(sockets).toHaveLength(0)
  }
})

it('retries a rejected upgrade before opening', async () => {
  const { options, sockets } = fixture(5, { rejectUpgrade: true })
  const result = record(options)
  await vi.runAllTimersAsync()
  expect((await result).firstSubscription).toBe(startMs - 59_000)
  expect(sockets).toHaveLength(1)
})

it('probes both REST books and receives a matching initial WebSocket book', async () => {
  const { sockets } = fixture(15)
  vi.setSystemTime(startMs)
  await expect(probe(15)).resolves.toMatchObject({ ok: true, upLevels: 2, downLevels: 2, socket: true })
  expect(sockets[0].closed).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})

it('probes the true UTC-hour slug and uses the hourly fee', async () => {
  const { sockets } = fixture(60)
  vi.setSystemTime(startMs + 44 * 60_000)
  await expect(probe(60)).resolves.toMatchObject({
    slug: 'btc-updown-1h-1797066000', minutes: 60, feeRate: 0.01, socket: true,
  })
  expect(sockets[0].closed).toBe(true)
})

const segmentMs = 600_000
it.each([0, 1, 2, 3, 4, 5])('records hourly segment %i without inventing snapshots', async segment => {
  const begin = startMs + segment * segmentMs
  vi.setSystemTime(begin - 90_000)
  const { options, snapshots } = fixture(60)
  const result = record({ ...options, segment })
  await vi.runAllTimersAsync()
  const w = await result
  expect(w).toMatchObject({
    segment, slug: 'btc-updown-1h-1797066000', outcome: null,
    startsAt: '2026-12-12T09:00:00.000Z', endsAt: '2026-12-12T10:00:00.000Z',
    firstSubscription: begin - 90_000, firstMessageMs: begin, lastMessageMs: begin + segmentMs - 5000,
    tokens: { up: '456', down: '123' }, book: { feeRate: 0.01 }, health: { status: 'ok', feedGapMs: 5000 },
  })
  expect(Date.now()).toBe(begin + segmentMs + 2000)
  if (segment === 0) {
    expect(snapshots).toEqual([5000, 5000])
    expect(w.quoteAtMs).toBe(5000)
    expect(w.quote).toEqual({ upBid: 0.48, downBid: 0.51, size: 10 })
    expect(w.quoteDepth.upBids[0].price).toBe(0.48)
    expect(w.trades.map(t => t.atMs)).toEqual([9613, 9807])
  } else {
    expect(w).not.toHaveProperty('quote')
    expect(w).not.toHaveProperty('quoteAtMs')
    expect(w).not.toHaveProperty('quoteDepth')
    expect(w.trades).toEqual([])
  }
  if (segment === 5) {
    expect(snapshots).toEqual([3585000, 3585000, 3585150, 3585150])
    expect(w.exit.atMs).toBe(3585000)
    expect(w.exit.afterDelay.downBids).toEqual([])
  } else {
    expect(w).not.toHaveProperty('exit')
    if (segment > 0) expect(snapshots).toEqual([])
  }
  expect(vi.getTimerCount()).toBe(0)
})

it('assigns overlapping late prints exactly once by exchange timestamp, including the boundary', async () => {
  const observed = []
  for (const segment of [3, 4]) {
    vi.setSystemTime(startMs + segment * segmentMs - 60_000)
    const { options, sockets } = fixture(60)
    const done = record({ ...options, segment })
    const boundary = 4 * segmentMs
    setTimeout(() => {
      for (const atMs of [boundary - 1, boundary]) {
        sockets[0].emit({
          event_type: 'last_trade_price', asset_id: '456', side: 'SELL',
          timestamp: String(startMs + atMs), price: '0.41', size: '3',
        })
      }
    }, startMs + boundary + 1500 - Date.now())
    await vi.runAllTimersAsync()
    observed.push((await done).trades.map(t => t.atMs))
  }
  expect(observed).toEqual([[2399999], [2400000]])
})

it('flags an hourly segment with no market data separately from quiet trading', async () => {
  vi.setSystemTime(startMs + segmentMs - 60_000)
  const { options } = fixture(60, { quiet: true })
  const result = record({ ...options, segment: 1 })
  await vi.runAllTimersAsync()
  expect(await result).toMatchObject({
    firstMessageMs: null, lastMessageMs: null, trades: [],
    health: { status: 'uncertain', sequenceGap: true, feedGapMs: segmentMs },
  })
})

it('flags a late subscription relative to the segment open', async () => {
  vi.setSystemTime(startMs + 2 * segmentMs + 1)
  const { options } = fixture(60)
  const result = record({ ...options, segment: 2 })
  await vi.runAllTimersAsync()
  expect((await result).health.note).toContain('subscribed after open')
})

it('flags an hourly disconnect and failed exit snapshot', async () => {
  for (const [segment, opts, message] of [
    [0, { disconnected: true }, 'disconnected'],
    [5, { fail: true }, 'afterDelay UP market data HTTP 502'],
  ]) {
    vi.setSystemTime(startMs + segment * segmentMs - 60_000)
    const { options } = fixture(60, opts)
    const result = record({ ...options, segment })
    await vi.runAllTimersAsync()
    const w = await result
    expect(w.health.status).toBe('uncertain')
    expect(w.health.note).toContain(message)
  }
})

it('rejects invalid hourly segments or slugs before fetching', async () => {
  const { options } = fixture(60)
  for (const segment of [undefined, -1, 1.5, '2', 6]) {
    await expect(record({ ...options, segment })).rejects.toThrow('Invalid BTC market schedule')
  }
  await expect(record({ ...options, segment: 0, slug: 'btc-updown-60m-1797066000' })).rejects.toThrow()
  vi.setSystemTime(startMs + segmentMs)
  await expect(record({ ...options, segment: 0 })).rejects.toThrow('already ended')
  expect(fetch).not.toHaveBeenCalled()
})
