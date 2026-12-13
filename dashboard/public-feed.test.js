import { afterEach, expect, it, vi } from 'vitest'
import { readMarket, scheduledReader } from './public-feed.js'

const url='https://api.exchange.coinbase.com/products/HYPE-USD/candles?granularity=60'
afterEach(()=>{ vi.unstubAllGlobals(); vi.useRealTimers() })

it('uses a supported Worker redirect mode and reads the real response body',async()=>{
  const read=vi.fn(async (_url,options)=>{
    if(options.redirect==='error') throw new TypeError('Unsupported redirect')
    return Response.json([[123,0.5]])
  })
  vi.stubGlobal('fetch',read)
  expect(await readMarket(url)).toEqual([[123,0.5]])
  expect(read).toHaveBeenCalledWith(url,expect.objectContaining({
    redirect:'manual',headers:expect.objectContaining({'user-agent':'PolymarketPaperLab/1.0'}),
  }))
})

it.each([301,302,307,403,503])('stops at HTTP %i without following redirects or reading the payload',async status=>{
  const fetcher=vi.fn(async ()=>new Response('private',{status,headers:{Location:'https://example.net'}}))
  vi.stubGlobal('fetch',fetcher)
  await expect(readMarket(url)).rejects.toMatchObject({status})
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('paces simultaneous candle requests and respects Coinbase Retry-After',async()=>{
  vi.useFakeTimers()
  const start=Date.now()
  const stamps=[]
  const req=vi.fn(async path=>{
    stamps.push(Date.now()-start)
    return stamps.length===1 ? new Response('',{status:429,headers:{'retry-after':'8'}}) : Response.json([path])
  })
  vi.stubGlobal('fetch',req)
  const read=scheduledReader()
  const other=url.replace('HYPE','BTC')
  const result=Promise.all([read(url),read(other)])
  await vi.runAllTimersAsync()
  expect(await result).toEqual([[url],[other]])
  expect(stamps).toEqual([0,8000,10000])
})

it('never waits beyond the tick budget or retries a Polymarket book',async()=>{
  vi.useFakeTimers()
  const req=vi.fn(async ()=>new Response('',{status:429,headers:{'retry-after':'300'}}))
  vi.stubGlobal('fetch',req)
  const read=scheduledReader()
  await expect(read(url)).rejects.toThrow('timed out')
  await expect(read(url.replace('HYPE','BTC'))).rejects.toThrow('timed out')
  expect(req).toHaveBeenCalledTimes(1)
  await expect(read('https://clob.polymarket.com/book?token_id=1')).rejects.toMatchObject({status:429,source:'book'})
  expect(req).toHaveBeenCalledTimes(2)
})

it('reserves time for the separate, paced Advanced Trade queue during an Exchange outage',async()=>{
  vi.useFakeTimers()
  const start=Date.now(), stamps=[]
  const backup='https://api.coinbase.com/api/v3/brokerage/market/products/HYPE-USD/candles?granularity=ONE_MINUTE'
  vi.stubGlobal('fetch',vi.fn(async path=>{
    stamps.push(Date.now()-start)
    return path===url ? new Response('',{status:429,headers:{'retry-after':'50'}}) : Response.json([path])
  }))
  const read=scheduledReader()
  await expect(read(url,20000)).rejects.toThrow('timed out')
  const result=Promise.all([read(backup),read(backup.replace('HYPE','BTC')),read(url.replace('HYPE','BTC'))])
  await vi.runAllTimersAsync()
  await expect(result).resolves.toHaveLength(3)
  expect(stamps).toEqual([0,0,2000,50000])
})

it('bounds retries on a persistent outage and refuses to retry a client error',async()=>{
  vi.useFakeTimers()
  const req=vi.fn(async ()=>new Response('',{status:503}))
  vi.stubGlobal('fetch',req)
  const check=expect(scheduledReader()(url)).rejects.toMatchObject({status:503})
  await vi.runAllTimersAsync()
  await check
  expect(req).toHaveBeenCalledTimes(4)
  req.mockResolvedValue(new Response('',{status:400}))
  await expect(scheduledReader()(url)).rejects.toMatchObject({status:400})
  expect(req).toHaveBeenCalledTimes(5)
})
