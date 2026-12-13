import { describe, expect, it, vi } from 'vitest'
import { opening, resolve } from './hype-feed.js'

const at = 1797116400000
const now = at + 310000
const gamma = 'https://gamma-api.polymarket.com/markets/slug/hype-updown-15m-1797116400'
const m = {
  slug:'hype-updown-15m-1797116400', eventStartTime:'2026-12-12T23:00:00Z', endDate:'2026-12-12T23:15:00Z',
  conditionId:'0x'+'ab'.repeat(32), clobTokenIds:'["111","222"]', outcomes:'["Down","Up"]',
  active:true, closed:false, acceptingOrders:true, enableOrderBook:true, orderMinSize:5,
  feesEnabled:true, feeSchedule:{rate:0.01, exponent:1, takerOnly:true},
}
const closed = {...m, closed:true, acceptingOrders:false, resolutionStatus:'resolved',
  outcomePrices:'["1","0"]', events:[{eventMetadata:{priceToBeat:60,finalPrice:57}}]}
const candles = end => Array.from({length:5}, (_,i) =>
  [at/1000 + 60*i, 90, 110, 100, i === 3 ? end : i === 4 ? 90 : 100, 1]).reverse()

function fixture() {
  const values = {
    [gamma]:m,
    'https://api.exchange.coinbase.com/products/HYPE-USD/candles?granularity=60&start=1797116400&end=1797116640':candles(100.1),
    'https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60&start=1797116400&end=1797116640':candles(100.3),
  }
  for (const id of ['111','222']) {
    values['https://clob.polymarket.com/book?token_id='+id] = {
      market:m.conditionId, asset_id:id, timestamp:String(now-1000), min_order_size:'5',
      bids:id==='111' ? [{price:'0.3',size:'14'},{price:'0.4',size:'6'}] : [{price:'0.5',size:'11'}],
      asks:[{price:id==='111'?'0.5':'0.6', size:'10'}],
    }
  }
  const read = vi.fn(async url => values[url])
  const run = (clock = () => now) => opening(at, read, clock)
  return {values, read, run}
}
const h = 'https://api.exchange.coinbase.com/products/HYPE-USD/candles?granularity=60&start=1797116400&end=1797116640'
const fallback = 'https://api.coinbase.com/api/v3/brokerage/market/products/HYPE-USD/candles?granularity=ONE_MINUTE&start=1797116400&end=1797116640'
const advanced = rows => ({ candles:rows.map(([start,low,high,open,close,volume])=>({
  start:String(start),low:String(low),high:String(high),open:String(open),close:String(close),volume:String(volume),
})) })
const book = 'https://clob.polymarket.com/book?token_id=111'

describe('HYPE vs raw momentum', () => {
  it('uses the first four completed minutes only and prices opposite-side sales by depth',async () => {
    const {read,run} = fixture()
    const result = await run()
    expect(result.inputs).toEqual({hype:[100,100.1],btc:[100,100.3],readAt:now})
    expect(result.hype).toBeCloseTo(100*Math.log(1.001),9)
    expect(result.adjusted).toBeCloseTo(100*(Math.log(1.001)-0.77678*Math.log(1.003)),9)
    expect(result).toMatchObject({side:'DOWN',plain:'UP',reason:null,observed:now})
    expect(result.down).toEqual([4.975,4.87501])
    expect(result.up[0]).toBeCloseTo(3.6 - 0.0144 - 0.0084,8)
    expect(result.up[1]).toBeLessThan(result.up[0])
    expect(read).toHaveBeenCalledTimes(5)
  })

  it('skips weak or flat HYPE moves before reading prices',async () => {
    for (const [price,reason] of [[100.24,'weak'],[100,'flat']]) {
      const {values,run,read} = fixture()
      values[h] = candles(price)
      expect(await run()).toMatchObject({reason,side:null,up:null,down:null})
      expect(read).toHaveBeenCalledTimes(2)
    }
  })

  it('refuses missing, duplicate and invalid candles without dropping the other asset',async () => {
    for (const edit of [c=>c.splice(2,1),c=>c.push(c[2]),c=>{c[3][4]=0},c=>{c[4][3]='100'}]) {
      const {values,run} = fixture()
      edit(values[h])
      expect(await run()).toMatchObject({reason:'spot',hype:null,btc:expect.any(Number),up:null,down:null})
    }
  })

  it('uses the same four Coinbase minutes on a failed or incomplete price read',async () => {
    const expected = await fixture().run()
    for (const failed of ['HYPE','BTC']) {
      const {values} = fixture()
      const primary = h.replace('HYPE',failed)
      const backup = fallback.replace('HYPE',failed)
      values[backup] = advanced(values[primary])
      values[primary].splice(2,1)
      const read = vi.fn(async url => {
        if (failed === 'HYPE' && url === primary) throw Object.assign(Error('limited'),{status:429})
        return values[url]
      })
      const result = await opening(at,read,()=>now)
      expect(result.feed[failed]).toEqual({exchange:failed==='HYPE'?429:'missing',advanced:'ok'})
      expect(result).toEqual({...expected,feed:result.feed})
      expect(read).toHaveBeenCalledTimes(6)
    }
  })

  it('rejects conflicting, partial, duplicated, stale and malformed backup data',async () => {
    for (const edit of [c=>{c[1].close='105'}, c=>c.splice(3,1), c=>c.push(c[2]),
      c=>{c[2].start=String(at/1000-60)}, c=>{c[2].open=true}, c=>{c[2].volume='0'}]) {
      const {values,run} = fixture()
      values[fallback] = advanced(values[h])
      values[h].splice(2,1)
      edit(values[fallback].candles)
      expect(await run()).toMatchObject({reason:'spot',hype:null,up:null,down:null})
    }
  })

  it('never waits beyond entry cutoff to start a backup request or obtain a book',async () => {
    const {values,read,run} = fixture()
    values[fallback] = advanced(values[h])
    values[h] = []
    const clock = vi.fn().mockReturnValueOnce(now).mockReturnValue(at+420000)
    expect(await run(clock)).toMatchObject({reason:'late',up:null,down:null})
    expect(read).toHaveBeenCalledTimes(2)
    clock.mockReturnValueOnce(now).mockReturnValueOnce(now)
    expect(await run(clock)).toMatchObject({reason:'late',up:null,down:null})
    expect(read).toHaveBeenCalledTimes(5)
  })

  it('never backfills a late market or reads a misaligned window',async () => {
    const {run,read} = fixture()
    for (const t of [at+299999,at+420000]) expect((await run(()=>t)).reason).toBe('late')
    expect((await opening(at+1000, read, ()=>now)).reason).toBe('late')
    expect(read).not.toHaveBeenCalled()
    const clock = vi.fn().mockReturnValueOnce(now).mockReturnValueOnce(now).mockReturnValueOnce(now).mockReturnValue(at+420000)
    expect(await run(clock)).toMatchObject({reason:'late',up:null,down:null})
  })

  it('requires an open, verified HYPE market with supported fees and minimum',async () => {
    for (const patch of [{slug:'other'},{conditionId:'bad'},{endDate:m.eventStartTime},{clobTokenIds:['1','1']},
      {outcomes:['Down','Down']},{acceptingOrders:false},{closed:true},{active:false},{orderMinSize:11},
      {feesEnabled:false},{feeSchedule:{...m.feeSchedule,exponent:2}},{feeSchedule:{...m.feeSchedule,rate:null}}]) {
      const {values,run,read} = fixture()
      values[gamma] = {...m,...patch}
      expect(await run()).toMatchObject({reason:'market',up:null,down:null})
      expect(read).toHaveBeenCalledTimes(3)
    }
  })

  it('rejects stale, mismatched, crossed, malformed and shallow books for both strategies',async () => {
    for (const patch of [{timestamp:now-30001},{timestamp:now+2000},{market:'bad'},{asset_id:'222'},
      {min_order_size:15},{asks:[]},{asks:[{price:0.4,size:10}]},{bids:[]},{bids:[{price:true,size:10}]},
      {bids:[{price:0.4,size:9.999}]},{bids:[{price:0.51,size:11}],asks:[{price:0.6,size:11}]}]) {
      const {values,run} = fixture()
      Object.assign(values[book],patch)
      expect(await run()).toMatchObject({reason:'book',up:null,down:null})
    }
  })

  it('contains market data outages with the right reason',async () => {
    for (const [url,reason] of [[h,'spot'],[gamma,'market'],[book,'book']]) {
      const {values} = fixture()
      const read = async u => {
        if (u===url) throw Error('failed')
        return values[u]
      }
      expect(await opening(at,read,()=>now)).toMatchObject({reason,up:null,down:null})
    }
  })
})

describe('official HYPE settlement', () => {
  it('accepts only terminal resolution for the same closed market, with labels in either order',async () => {
    const read = vi.fn(async () => closed)
    expect(await resolve(at,read)).toBe('DOWN')
    expect(read).toHaveBeenCalledWith(gamma)
    expect(await resolve(at,async () => ({...closed,events:[],outcomePrices:[0,1]}))).toBe('UP')
    for (const patch of [{slug:'other'},{endDate:m.eventStartTime},{clobTokenIds:['123']},{closed:false},
      {resolutionStatus:'active'},{acceptingOrders:true},{outcomePrices:[1,null]},{outcomePrices:[0,1]},
      {outcomePrices:[0.9,0.1]}]) {
      expect(await resolve(at,async () => ({...closed,...patch}))).toBeNull()
    }
    expect(await resolve(at,async () => {throw Error('offline')})).toBeNull()
  })
})
