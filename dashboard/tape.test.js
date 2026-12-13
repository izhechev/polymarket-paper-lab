import { HOURLY_START_MS } from '../week/active.js'
import { afterEach, expect, it, vi } from 'vitest'
import { fetchTape } from './tape.js'

const start = HOURLY_START_MS / 1000
const conditionId = '0x' + 'ab'.repeat(32)
const slug = 'btc-updown-5m-' + start
const market = {
  slug, conditionId, eventStartTime: new Date(start * 1000).toISOString(),
  endDate: new Date((start + 300) * 1000).toISOString(),
  outcomes: '["Down","Up"]', clobTokenIds: '["101","102"]',
}
const trade = {
  slug, condition_id: conditionId, token_id: '102', outcome_index: 1,
  outcome: 'Up', side: 'BUY', price: 0.41, size: 12, timestamp: start + 5,
  proxy_wallet: 'private', name: 'private', transaction_hash: 'private',
}
function mock(page, metadata = market) {
  const request = vi.fn().mockResolvedValueOnce(Response.json(metadata))
    .mockResolvedValueOnce(page instanceof Response ? page : Response.json(page))
  vi.stubGlobal('fetch', request)
  return request
}
afterEach(() => vi.unstubAllGlobals())

it.each([['5m', 300], ['15m', 900], ['1h', 3600]])('reads %s from v2 with a condition and no identifying data', async (family, duration) => {
  const key = 'btc-updown-' + family + '-' + start
  const down = { ...trade, slug: key, timestamp: start + 8, token_id: '101', outcome_index: 0, outcome: 'Down', side: 'SELL' }
  const req = mock({ data: [{ ...trade, slug: key }, down] },
    { ...market, slug: key, endDate: new Date((start + duration) * 1000).toISOString() })
  expect(await fetchTape(key)).toEqual([
    { at: (start + 8) * 1000, side: 'DOWN', direction: 'SELL', price: 0.41, size: 12 },
    { at: (start + 5) * 1000, side: 'UP', direction: 'BUY', price: 0.41, size: 12 },
  ])
  expect(req.mock.calls[0][0]).toBe('https://gamma-api.polymarket.com/markets/slug/' + key)
  expect(req.mock.calls[1][0]).toBe('https://data-api.polymarket.com/v2/trades?condition=' + conditionId + '&limit=15&taker_only=true')
  expect(req.mock.calls[1][1].headers).toEqual({accept:'application/json','user-agent':'PolymarketPaperLab/1.0'})
})

it('rejects invalid input and metadata before requesting trade data', async () => {
  const req = mock({ data: [] }, { ...market, slug: 'other' })
  for (const bad of [null, 'eth-updown-5m-' + start, 'btc-updown-1h-' + (start + 1), slug + '?query=1', slug + '/..']) {
    await expect(fetchTape(bad)).rejects.toThrow()
  }
  expect(req).not.toHaveBeenCalled()
  await expect(fetchTape(slug)).rejects.toThrow('metadata')
  expect(req).toHaveBeenCalledTimes(1)
})

it('excludes mismatched, out-of-window and malformed rows without guessing unknown directions', async () => {
  const bad = [
    { slug: 'other' }, { condition_id: 'other' }, { token_id: '101' }, { outcome_index: 0 },
    { outcome: 'Down' }, { timestamp: start - 1 }, { timestamp: start + 300 },
    { timestamp: null }, { price: 2 }, { size: -1 }, { size: '20' },
  ]
  mock({ data: [null, ...bad.map(patch => ({ ...trade, ...patch })), { ...trade, side: undefined }] })
  expect(await fetchTape(slug)).toEqual([{ at: (start + 5) * 1000, side: 'UP', direction: null, price: 0.41, size: 12 }])
})

it('caps an oversized page after sorting and keeps fills at the same instant', async () => {
  mock({ data: Array.from({ length: 20 }, (_, i) => ({ ...trade, timestamp: start + Math.floor(i / 2) })) })
  const trades = await fetchTape(slug)
  expect(trades).toHaveLength(15)
  expect(trades[0]).toEqual(trades[1])
  expect(trades[0].at).toBe((start + 9) * 1000)
  expect(trades.at(-1).at).toBe((start + 2) * 1000)
})

it('distinguishes no trades from a failed upstream', async () => {
  mock({ data: [] })
  expect(await fetchTape(slug)).toEqual([])
  mock({})
  await expect(fetchTape(slug)).rejects.toThrow('feed')
  mock(new Response('unavailable', { status: 503 }))
  await expect(fetchTape(slug)).rejects.toThrow('503')
})

it('only adds HYPE at 15 minutes and verifies the returned market',async()=>{
  const key='hype-updown-15m-'+start
  const req=mock({data:[trade,{...trade,slug:key}]},{...market,slug:key,endDate:new Date((start+900)*1000).toISOString()})
  for(const period of ['1h','5m']) await expect(fetchTape('hype-updown-'+period+'-'+start)).rejects.toThrow()
  expect(req).not.toHaveBeenCalled()
  expect(await fetchTape(key)).toEqual([{at:(start+5)*1000,side:'UP',direction:'BUY',price:0.41,size:12}])
})
