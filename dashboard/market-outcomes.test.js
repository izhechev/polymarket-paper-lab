import { describe, expect, it, vi } from 'vitest'
import { winners } from './market-outcomes.js'

const row = {
  slug: 'eth-updown-5m-1696982300', frame: '5m', coin: 'ETH',
  startMs: 1696982300000, endMs: 1696982600000, conditionId: '0x' + '1'.repeat(64),
  labels: ['Up', 'Down'], tokens: ['10', '20'],
}
const market = {
  slug: row.slug, conditionId: row.conditionId, closed: true, acceptingOrders: false,
  eventStartTime: new Date(row.startMs).toISOString(), endDate: new Date(row.endMs).toISOString(),
  resolutionStatus: 'resolved', outcomes: '["Down","Up"]', outcomePrices: '["0","1"]',
  clobTokenIds: '["20","10"]',
}
const feed = rows => vi.fn(async () => Response.json(rows))

describe('official market results', () => {
  it('uses one bounded request, maps the tokens by label and accepts early weekly results', async () => {
    const weekly = { ...row, frame: '1w', coin: 'BTC', slug: 'will-bitcoin-reach-50k-december-7-13-2026',
      conditionId: '0x' + '2'.repeat(64), labels: ['Yes','No'], endMs: Date.now() + 86400000 }
    const fetcher = feed([market, { ...market, slug: weekly.slug, conditionId: weekly.conditionId,
      resolutionStatus: undefined, umaResolutionStatus: 'resolved', eventStartTime: undefined,
      startDate: market.eventStartTime, endDate: new Date(weekly.endMs).toISOString(),
      outcomes: ['No', 'Yes'], outcomePrices: [1, 0] }])
    const rows = [row, weekly]
    const before = structuredClone(rows)
    expect(await winners(rows, fetcher)).toEqual(new Map([[row.slug, 'UP'], [weekly.slug, 'NO']]))
    expect(rows).toEqual(before)
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [url, opts] = fetcher.mock.calls[0]
    expect(new URL(url).searchParams.getAll('slug')).toEqual([row.slug, weekly.slug])
    expect(opts.signal).toBeInstanceOf(AbortSignal)
  })

  it('leaves conflicting, unresolved and inconsistent results pending', async () => {
    for (const changes of [
      { closed: false }, { acceptingOrders: true }, { resolutionStatus: 'active', umaResolutionStatus: 'resolved' },
      { outcomePrices: ['1', null] }, { outcomePrices: ['0.98', '0.02'] }, { outcomePrices: [1, 1] },
      { outcomes: ['Yes', 'No'] }, { conditionId: '0x' + '0'.repeat(64) }, { slug: 'other' },
      { clobTokenIds: ['10', '20'] }, { eventStartTime: market.endDate }, { endDate: null },
      { events: [{ eventMetadata: { priceToBeat: 20, finalPrice: 18 } }] },
    ]) expect(await winners([row], feed([{ ...market, ...changes }]))).toEqual(new Map())
    expect(await winners([row], feed([market, market]))).toEqual(new Map())
    expect(await winners([row, row], feed([market]))).toEqual(new Map())
  })

  it('does not drop a valid result alongside an invalid response row', async () => {
    const fetcher = feed([null, market, { ...market, slug: 'invalid', outcomes: '[null]' }])
    expect(await winners([row, { ...row, slug: 'invalid' }], fetcher)).toEqual(new Map([[row.slug, 'UP']]))
  })

  it('bounds the batch, avoids empty queries and handles unavailable data', async () => {
    const fetcher = feed({})
    expect(await winners([], fetcher)).toEqual(new Map())
    expect(fetcher).not.toHaveBeenCalled()
    const rows = Array.from({length: 25}, (_,i) => ({...row, slug: 's-' + i}))
    expect(await winners(rows, fetcher)).toEqual(new Map())
    expect(new URL(fetcher.mock.calls[0][0]).searchParams.getAll('slug')).toHaveLength(24)
    expect(await winners([row], async () => new Response(null, {status: 429}))).toEqual(new Map())
    expect(await winners([row], async () => { throw Error('timeout') })).toEqual(new Map())
  })
})
