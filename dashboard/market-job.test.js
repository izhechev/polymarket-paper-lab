import { describe,expect,it,vi } from 'vitest'
import { schedule } from './universe.js'
import { MIN,tape,depth,healthy,collectGroups } from './market-stream.js'
import { listings,initial,applyMinute,archive,commit,marketReport,KEY,PREFIX,resolveDue,publicView } from './market-job.js'

const t=Date.parse('2026-12-13T10:00:00Z')
const slot=schedule(t)[0]
const market={...slot,tokens:['11','12'],labels:['Up','Down'],conditionId:'condition',question:'Test'}
const book={ms:t,bids:[[0.4,5]],asks:[[0.6,6]]}
function minute(n=0) {
  const time=t+n*MIN
  return {time,health:[],rows:[{...market,trades:[
    {index:0,at:time+10,received:time+20,size:2,price:0.45},
    {index:1,at:time+20,received:time+20000,size:5,price:0.55}],
    books:[book,book],eligible:true,atMs:time+15000,complete:true}]}
}
function memory() {
  const objects=new Map()
  let generation=0
  return {objects,async get(key) {
    const obj=objects.get(key)
    if(!obj) return null
    const response=new Response(obj.content)
    return {etag:obj.etag,body:response.body,json:()=>response.json()}
  },async put(key,content,{onlyIf}={}) {
    if(onlyIf instanceof Headers && objects.has(key)) return null
    if(onlyIf?.etagMatches && onlyIf.etagMatches!==objects.get(key)?.etag) return null
    objects.set(key,{content,etag:String(++generation)})
    return {size:content.byteLength??content.length}
  }}
}

describe('market archive',()=>{
  it('keeps verified markets through partial discovery and retries before open',async()=>{
    vi.useFakeTimers()
    try {
      vi.setSystemTime(t-35000)
      const strike={...market,frame:'1w',slug:'strike',tokens:['55','56'],conditionId:'weekly'}
      const lookup=vi.fn().mockResolvedValueOnce([strike]).mockResolvedValueOnce([market])
      const result=listings(t,lookup)
      await vi.advanceTimersByTimeAsync(1300)
      expect(await result).toEqual([market,strike])
      expect(lookup).toHaveBeenCalledTimes(2)
    }finally{vi.useRealTimers()}
  })
  it('only accepts assigned trades in the correct half-open minute, including separate identical prints',()=>{
    const s=tape([market],t)
    const event={asset_id:'11',market:'condition',event_type:'last_trade_price',timestamp:t,price:'0.3',size:'14',side:'BUY'}
    s.receive({data:JSON.stringify([event,event,{...event,timestamp:t-1},{...event,timestamp:t+MIN},
      {...event,asset_id:'22'}, {...event,timestamp:t+MIN-1,asset_id:'12'}])},t+MIN+10)
    expect(s.rows[0].trades.map(p=>p.index)).toEqual([0,0,1])
    expect(s.rows[0].trades.at(-1)).toMatchObject({at:t+MIN-1,received:t+MIN+10})
  })
  it('distinguishes a genuine empty book from missing, mixed or crossed data',()=>{
    const raw={asset_id:'11',market:'condition',timestamp:t,bids:[],asks:[]}
    const parse=patch=>depth({...raw,...patch},'11','condition',t)
    expect(parse({})).toEqual({ms:t,bids:[],asks:[]})
    const level={price:'0.3',size:'12'}
    for(const bad of [{asset_id:'12'},{market:'bad'},{timestamp:t+5000},{asks:null},
      {asks:[level,level]},{bids:[level],asks:[level]}]) expect(parse(bad)).toBeNull()
    const row={ack:[t-50,t-10],errors:0,books:[parse({}),parse({})]}
    const stats={subscribed:t-100,bad:0,gap:200,disconnects:0}
    expect(healthy(row,stats,t)).toBe(true)
    expect(healthy(row,{...stats,disconnects:1},t)).toBe(false)
    expect(healthy({...row,ack:[t+1,null]},stats,t)).toBe(false)
  })
  it('freezes only information available at sampling, ignoring late arrivals and future health',()=>{
    const state=initial(t)
    applyMinute(state,minute())
    const m=minute(1)
    m.rows[0].complete=false
    applyMinute(state,m)
    const row=state.rows[slot.slug]
    expect(row.trades).toBe(4)
    expect(row.observation.x[3]).toBeCloseTo((4-5)/9)
    expect(row.status).toBe('partial')
    expect(state.gaps).toBe(69)
    expect(applyMinute(state,m)).toBe(false)
    expect(state.totalTrades).toBe(4)
    const late=initial(t+MIN)
    applyMinute(late,m)
    expect(late.rows[slot.slug].observation).toBeUndefined()
    const missed=initial(t)
    applyMinute(missed,minute(2))
    expect(missed.gaps).toBe(2*35+34)
    expect(missed.rows[slot.slug].observation).toBeUndefined()
  })
  it('persists immutable gzip, recovers an interrupted minute and settles once',async()=>{
    const bucket=memory()
    const original=await archive(bucket,minute())
    const replacement=await archive(bucket,{...minute(),rows:[]})
    expect(replacement).toEqual(original)
    await commit(bucket,original,t+MIN)
    await archive(bucket,minute(1))
    await commit(bucket,minute(2),t+3*MIN)
    const view=await marketReport(bucket)
    expect(view.markets).toHaveLength(35)
    expect(view.totalTrades).toBe(6)
    expect(view.totalSnapshots).toBe(3)
    for(const name of ['tokens','conditionId','observation','weights','outbox']) expect(JSON.stringify(view)).not.toContain(name)
    const lookup=vi.fn(async()=>new Map([[slot.slug,'UP']]))
    await commit(bucket,minute(4),t+5*MIN,lookup)
    await commit(bucket,minute(4),t+5*MIN,lookup)
    const result=await marketReport(bucket)
    expect(result.markets[0].slug).toBe(slot.slug)
    expect(result.resolved).toBe(1)
    expect(result.models[0].trained).toBe(1)
    expect(lookup).toHaveBeenCalledTimes(1)
    expect([...bucket.objects.keys()].some(key=>key.startsWith(PREFIX+'results/'))).toBe(true)
    expect((await (await bucket.get(KEY)).json()).rows[slot.slug]).toBeUndefined()
  })
  it('never retires a market early when the scheduler is delayed',async()=>{
    const bucket=memory()
    const lookup=vi.fn(async()=>new Map([[slot.slug,'UP']]))
    await commit(bucket,minute(3),t+6*MIN,lookup)
    expect(lookup).not.toHaveBeenCalled()
    await commit(bucket,minute(4),t+6*MIN,lookup)
    expect(lookup).toHaveBeenCalledTimes(1)
    expect((await marketReport(bucket)).resolved).toBe(1)
  })
  it('retries unavailable outcomes and never treats unresolved data as a loss',async()=>{
    const state=initial(t)
    applyMinute(state,minute())
    const empty=vi.fn(async()=>new Map())
    await resolveDue(state,t+4*MIN,empty)
    expect(empty).not.toHaveBeenCalled()
    await resolveDue(state,t+5*MIN,empty)
    await resolveDue(state,t+5*MIN+10,empty)
    expect(empty).toHaveBeenCalledTimes(1)
    expect(state.resolved).toBe(0)
    expect(publicView(state).models[0].trained).toBe(0)
  })
  it('collects an independent minute with a single multicast subscription and both REST books',async()=>{
    vi.useFakeTimers()
    try {
      vi.setSystemTime(t-12000)
      const ws=new EventTarget()
      ws.close=()=>{}
      ws.send=vi.fn(msg=>{
        if(msg==='PING')return
        for(const id of JSON.parse(msg).assets_ids) ws.dispatchEvent(new MessageEvent('message',{
          data:JSON.stringify({event_type:'book',market:'condition',asset_id:id,bids:[],asks:[]})}))
      })
      const fetcher=async()=>Response.json(market.tokens.map(asset_id=>({
        asset_id,market:'condition',timestamp:Date.now(),bids:[],asks:[]})))
      const p=collectGroups([market],t,async()=>ws,fetcher)
      for(let i=0;i<15;i++) {
        await vi.advanceTimersByTimeAsync(5000)
        ws.dispatchEvent(new MessageEvent('message',{data:'PONG'}))
      }
      const chunk=await p
      expect(chunk.rows[0]).toMatchObject({complete:true,eligible:true,trades:[]})
      expect(chunk.rows[0].books.every(Boolean)).toBe(true)
    }finally{vi.useRealTimers()}
  })
})
