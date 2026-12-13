import { describe, expect, it } from 'vitest'
import { schedule, discover } from './universe.js'

const now = Date.parse('2026-12-13T09:42:00Z')
const iso = ms => new Date(ms).toISOString()
const active = schedule(now)
const slot = (at, frame) => schedule(Date.parse(at)).find(s => s.frame === frame)
const market = (s, id = 1) => ({
  active: true, closed: false, acceptingOrders: true, enableOrderBook: true,
  slug: s.slug, eventStartTime: iso(s.startMs), endDate: iso(s.endMs),
  question: 'Bitcoin Up or Down?', conditionId: '0x' + id.toString(16).padStart(64, '0'),
  outcomes: '["Down","Up"]', clobTokenIds: JSON.stringify([String(id * 2), String(id * 2 + 1)]),
  feeSchedule: { exponent: 1, takerOnly: true, rate: 0.05 },
  orderMinSize: 5, orderPriceMinTickSize: 0.01,
})
const feed = (markets, events = []) => async url => new URL(url).pathname === '/markets'
  ? Response.json(markets)
  : (events instanceof Response ? events : Response.json(events))

describe('market discovery', () => {
  it('schedules all 35 slots with the published start-second slug and ET anchors', () => {
    expect(new Set(active.map(m => m.slug)).size).toBe(35)
    expect(active.map(m => m.slug)).toEqual(expect.arrayContaining([
      'btc-updown-5m-1797154800', 'xrp-updown-15m-1797154200', 'eth-updown-1h-1797152400',
      'hype-updown-4h-1797152400', 'bnb-updown-1d-1797094800',
    ]))
    expect(iso(slot('2026-07-12T16:00:00Z', '1d').startMs)).toBe('2026-07-12T16:00:00.000Z')
    expect(iso(slot('2026-07-12T10:00:00Z', '4h').startMs)).toBe('2026-07-12T08:00:00.000Z')
    expect(iso(slot('2026-12-13T17:00:00Z', '1d').startMs)).toBe('2026-12-13T17:00:00.000Z')
  })

  it('keeps daily noon in New York and distinct hourly slugs on a repeated hour', () => {
    for (const [at, hours] of [['2026-03-08T10:00Z', 23], ['2026-11-01T10:00Z', 25]]) {
      const day = slot(at, '1d')
      expect((day.endMs - day.startMs) / 3600000).toBe(hours)
      expect(slot(iso(day.endMs), '1d').startMs).toBe(day.endMs)
    }
    const a = slot('2026-11-01T05:30Z', '1h')
    const b = slot('2026-11-01T06:30Z', '1h')
    expect(a.slug).not.toBe(b.slug)
    expect(a.endMs).toBe(b.startMs)
  })

  it('batches all 70 current and imminent slots into one query at a shared boundary', async () => {
    const next = Date.parse('2026-12-13T17:00Z')
    const future = { ...market(schedule(next)[0]), acceptingOrders: false }
    const counts = []
    const read = async url => {
      const req = new URL(url)
      if (req.pathname === '/events') return Response.json([])
      counts.push(req.searchParams.getAll('slug').length)
      return Response.json([future])
    }
    expect(await discover(next - 90001, read)).toEqual([])
    const [result] = await discover(next - 90000, read)
    expect(counts).toEqual([35, 70])
    expect(result).toMatchObject({ slug: future.slug, startMs: next, labels: ['Up', 'Down'], tokens: ['3', '2'],
      feeRate: 0.05, tickSize: 0.01, minSize: 5, acceptingOrders: false })
  })

  it('rejects invalid labels, timestamps, closed markets, duplicates and shared tokens', async () => {
    const a = market(active[0])
    for (const bad of [{ eventStartTime: iso(now) }, { endDate: iso(now) }, { closed: true },
      { outcomes: ['Up', 'Up'] }, { clobTokenIds: ['2', '2'] }, { conditionId: '' }, { slug: 'no' }]) {
      expect(await discover(now, feed([{ ...a, ...bad }]))).toEqual([])
    }
    expect(await discover(now, feed([a, a]))).toEqual([])
    const b = { ...market(active[1], 2), clobTokenIds: ['2', '5'] }
    expect(await discover(now, feed([a, b]))).toEqual([])
  })

  it('still returns recurring markets during a weekly feed failure and preserves unknown terms', async () => {
    const a = { ...market(active[0]), feeSchedule: null, orderMinSize: -1, orderPriceMinTickSize: null }
    const [result] = await discover(now, feed([a], new Response(null, { status: 503 })))
    expect(result).toMatchObject({ feeRate: null, minSize: null, tickSize: null })
  })

  it('separates active weekly BTC Yes/No strikes from expired and unrelated contracts', async () => {
    const target = { ...market(active[0]), slug: 'will-bitcoin-reach-62k-december-7-13-2026',
      eventStartTime: undefined, startDate: '2026-12-07T05:00:13Z', endDate: '2026-12-14T05:00:00Z',
      outcomes: ['Yes', 'No'] }
    const event = { active: true, closed: false, slug: 'what-price-will-bitcoin-hit-december-7-13-2026',
      series: [{ id: '10151', slug: 'bitcoin-hit-price-weekly' }], endDate: target.endDate,
      markets: [target, { ...target, closed: true }, { ...target, slug: 'will-ethereum-reach-1k' }] }
    const rows = await discover(now, feed([], [event, { ...event, series: [] }]))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ coin: 'BTC', frame: '1w', slug: target.slug,
      labels: ['Yes', 'No'], tokens: ['2', '3'], startMs: Date.parse(target.startDate) })
    expect(await discover(Date.parse(target.endDate), feed([], [event]))).toEqual([])
  })
})
