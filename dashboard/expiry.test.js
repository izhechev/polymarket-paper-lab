import { expect, it } from 'vitest'
import { makeWindow } from '../src/domain/test-helpers.ts'
import { scoreWindow } from '../week/score.js'
import { expiryComparison } from '../src/ui/liveData.ts'
import { compactExpiry, FORWARD_START_MS, replayExpiry } from './expiry.js'

const startMs = FORWARD_START_MS
const sell = (side, atMs, size) => ({side, atMs, size, price: 0.49, direction: 'SELL'})
function fixture(trades) {
  const raw = makeWindow({
    outcome: null, trades,
    slug: 'btc-updown-5m-' + startMs / 1000,
    startsAt: new Date(startMs).toISOString(),
    endsAt: new Date(startMs + 300000).toISOString(),
    samples: { quote: {
      receivedMs: 5080, up: {timestamp: String(startMs+5050)}, down: {timestamp: String(startMs+5060)},
    } },
  })
  const row = { slug: raw.slug, startMs, endMs: startMs + 300000, phase: 'scored',
    outcome: 'DOWN', score: scoreWindow({...raw, outcome: 'DOWN'}) }
  return {raw, row}
}

it('waits for both books and counts partial fills through the cancellation delay only', () => {
  const {raw, row} = fixture([
    sell('DOWN',5079,50), sell('UP',5080,20), sell('UP',15329,1),
    sell('UP',15330,30), sell('DOWN',15330,30),
  ])
  const result = replayExpiry(raw, row)
  expect(result.base).toMatchObject({oneSided:1, noFill:0})
  expect(result.base.net).toBeCloseTo(3*(0.44-0.49)-0.03696, 6)
  expect(result.conservative).toMatchObject({noFill:1, net:0})
  expect(raw.trades).toHaveLength(5)
  expect(raw.outcome).toBeNull()
})

it('keeps already owned shares through a zero-bid exit and charges the full loss', () => {
  const {raw,row} = fixture([sell('UP',6000,22), sell('UP',22000,50)])
  raw.exit.afterDelay.upBids = []
  row.score = scoreWindow({...raw, outcome:row.outcome})
  expect(row.score.base.net).toBeCloseTo(-4.90)
  expect(replayExpiry(raw,row).base.net).toBeCloseTo(-1.96)
  expect(replayExpiry({...raw, samples:{}},row)).toBeNull()
  expect(replayExpiry({...raw, slug:'wrong'},row)).toBeNull()
  expect(replayExpiry(raw,{...row,phase:'pending'})).toBeNull()
})

it('compares only identical scored windows and uses open time for the forward set', () => {
  const {raw, row} = fixture([sell('UP',20000,38)])
  const current = {...row, expiry: replayExpiry(raw,row)}
  const earlier = {...current, startMs:startMs-300000}
  const rows = [earlier,current,{...row,phase:'pending',score:null}]
  const result = expiryComparison(rows,'base',2,startMs)
  expect(result.period).toBe('forward')
  expect(result.matched).toBe(1)
  expect(result.totals.expiry.noFill).toBe(1)
  expect(expiryComparison(rows,'base',3,startMs).totals).toBeNull()
  expect(expiryComparison([earlier,row],'base',2,startMs).totals).toBeNull()
  expect(expiryComparison([earlier,row],'base',2,startMs,'earlier').matched).toBe(1)
  expect(compactExpiry({...current.expiry,base:{...current.expiry.base,net:1}})).toBeNull()
})
