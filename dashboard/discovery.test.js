import { expect, it, vi } from 'vitest'
import { HOURLY_START_MS, FILL_MODEL, SHORT_START_MS } from '../week/active.js'
import { MINUTE, schedule } from '../week/plan.js'
import { DISCOVERY_KEY, RUNS } from './runs.js'
import { advance, DAY, END, FIT_END, learn, observe, rank, reportArm, sale, SCREEN_END } from './discovery.js'
import { ML_VERSION, SEED_KEY } from './ml.js'
import { dailyCheck, discoveryReport, drift, scan } from './discovery-job.js'

const HOUR=60*MINUTE
const [job]=schedule({...RUNS[0],endMs:SHORT_START_MS+5*MINUTE})
const sample={source:'rest',count:1,timestamp:String(job.startMs+5010)}
const raw={
  slug:job.slug, startsAt:new Date(job.startMs).toISOString(),endsAt:new Date(job.endMs).toISOString(),
  health:{status:'ok'},book:{feeRate:0.05,minOrderSizeUsdc:5},
  quoteAtMs:5000,quote:{upBid:0.53,downBid:0.46},
  quoteDepth:{upBids:[{price:0.53,size:10}],downBids:[{price:0.46,size:100}]},
  samples:{quote:{requestedMs:5000,receivedMs:5050,up:sample,down:sample}},
  trades:[{side:'UP',price:0.48,size:2,atMs:1999},{side:'DOWN',price:0.45,size:10,atMs:2000},
    {side:'UP',price:0.01,size:1e6,atMs:4000}],
}
const result=observe(raw,job,'UP',-1)
const find=(scores,id)=>scores.find(s=>s.id===id)
const series=(at,n)=>Array.from({length:n},(_,i)=>({...result,minutes:60,at:at+i*HOUR}))

it('walks actual depth with fees on each level and on worse prices',()=>{
  expect(sale([{price:0.50,size:4},{price:0.45,size:6}],0.05)).toEqual([4.57575,4.4761])
  expect(sale([{price:0.5,size:9}],0.05)).toBeNull()
  expect(sale([{price:0.4,size:4},{price:0.5,size:6}],0.05)).toBeNull()
  expect(sale([{price:0.5,size:10}],NaN)).toBeNull()
})

it('uses only early trade timestamps and learns nothing from the winner at entry',()=>{
  expect(result).toMatchObject({favourite:1,move:1,spot:-1})
  const lost=observe({...raw,trades:raw.trades.slice(0,2)},job,'DOWN',-1)
  expect(lost).toEqual({...result,result:-1})
  const scores=rank([result,lost],null,job.startMs,job.endMs)
  expect(find(scores,0)).toMatchObject({wins:1,trades:2,net:-1.0484,drawdown:5.5242})
  expect(find(scores,5).wins).toBe(1)
  expect(find(rank([{...result,spot:null}],null,job.startMs,job.endMs),4).net).toBeNull()
})

it('rejects stale books, mismatched identities, missing depth and unknown outcomes',()=>{
  for (const patch of [{slug:'other'},{samples:{}},{quoteDepth:{}},{health:{status:'uncertain'}},
    {samples:{quote:{...raw.samples.quote,up:{...sample,timestamp:job.startMs+3500}}}}]) {
    expect(observe({...raw,...patch},job,'UP',0)).toBeNull()
  }
  expect(observe(raw,job,null,0)).toBeNull()
})

it('consumes only the exact contiguous Coinbase candles, ignoring future prices',()=>{
  const candles=[[120,0,0,90,1],[60,0,0,99,110],[0,0,0,100,99]]
  expect(drift(candles,0,2)).toBe(1)
  expect(drift(candles,0,4)).toBeNull()
  expect(drift([...candles,candles[1]],0,2)).toBeNull()
})

it('fits on the first period only, shrinks estimates and skips low estimated returns',()=>{
  const fit=series(HOURLY_START_MS,24)
  expect(learn(fit.slice(0,19))[0]).toBeNull()
  const rates=learn(fit.concat(series(FIT_END,48).map(r=>({...r,result:-1}))))
  expect(rates[0]).toBeCloseTo(34/44)
  const cheap=series(FIT_END,1)[0]
  const expensive={...cheap,at:cheap.at+HOUR,up:[2.5,2.4]}
  const scores=rank([cheap,expensive],rates,FIT_END,SCREEN_END)
  expect(scores).toHaveLength(12)
  expect(find(scores,0).trades).toBe(2)
  expect(find(scores,6).trades).toBe(1)
})

it('does not qualify sparse data, a single lucky trade, or a losing second half',()=>{
  const wins=series(FIT_END,24)
  const check=rows=>find(rank(rows,null,FIT_END,SCREEN_END),0).passes
  expect(check(wins.slice(0,19))).toBe(false)
  expect(check(wins.map((r,i)=>i<12?r:{...r,result:-1}))).toBe(false)
  // Both halves positive, but a single exceptional trade drives the total.
  const fragile=wins.map((r,i)=>({...r,result:i%2?-1:1,up:i===0?[9.6,9.5]:i<12?[4.9,4.8]:[5.2,5.1]}))
  expect(find(rank(fragile,null,FIT_END,SCREEN_END),0).stress).toBeCloseTo(3.5)
  expect(check(fragile)).toBe(false)
  expect(check(wins)).toBe(true)
})

it('locks qualification before future opens, with a settlement buffer and no re-selection',()=>{
  const state={}
  const rows=series(HOURLY_START_MS,48)
  const tick=now=>advance(state,rows,60,HOURLY_START_MS,now)
  tick(FIT_END+44*MINUTE)
  expect(state.fit).toBeUndefined()
  tick(FIT_END+45*MINUTE)
  expect(state.fit.from).toBe(FIT_END+HOUR)
  tick(SCREEN_END+45*MINUTE)
  expect(state.lock.pick).toBe(0)
  expect(state.lock.screen.used).toBe(23)
  const saved=structuredClone(state)
  rows.forEach(r=>{r.result=-1})
  rows.push(...series(SCREEN_END,4).map(r=>({...r,result:-1})))
  tick(SCREEN_END+4*HOUR)
  expect(state).toEqual(saved)
  const arm=reportArm(state,rows,60,HOURLY_START_MS,END,SCREEN_END+4*HOUR)
  expect(arm.forward.used).toBe(3)
  expect(find(arm.forward.scores,0).net).toBeLessThan(0)
  expect(arm.pick).toBe(0)
})

it('returns no selection if coverage is too low or the fit ran too late',()=>{
  for(const delayed of [false,true]){
    const state={}, rows=series(HOURLY_START_MS,48).slice(delayed?0:10)
    if(!delayed) advance(state,rows,60,HOURLY_START_MS,FIT_END+45*MINUTE)
    advance(state,rows,60,HOURLY_START_MS,SCREEN_END+45*MINUTE)
    expect(state.lock.pick).toBeNull()
  }
})

it('records daily prices once at minute five and waits for a verified settlement',async()=>{
  const at=HOURLY_START_MS+DAY-4*HOUR
  const days={}
  const meta={slug:'btc-updown-1d-'+at/1000,eventStartTime:new Date(at).toISOString(),
    endDate:new Date(at+DAY).toISOString(),outcomes:['Down','Up'],clobTokenIds:['42','51'],
    orderMinSize:5,acceptingOrders:true,feeSchedule:{takerOnly:true,exponent:1,rate:0.01}}
  const read=vi.fn(async url=>{
    if(url.includes('candles')) return Array.from({length:4},(_,i)=>[at/1000+i*60,0,0,100,105])
    if(url.includes('gamma-api')) return meta
    expect(url).toContain('token_id=42')
    return {asset_id:'42',timestamp:at+5*MINUTE,bids:[{size:'10',price:'0.45'}]}
  })
  const check=now=>dailyCheck(days,now,read,()=>now)
  await check(at+4*MINUTE)
  expect(read).not.toHaveBeenCalled()
  await check(at+5*MINUTE)
  expect(days[at].side).toBe(1)
  await check(at+DAY)
  expect(days[at].outcome).toBeUndefined()
  Object.assign(meta,{resolutionStatus:'resolved',outcomePrices:['0','1']})
  await check(at+DAY+10*MINUTE)
  expect(days[at].outcome).toBe('UP')
  expect(days[at+DAY]).toBeUndefined()
})

it('retries missing scores, deduplicates results and writes only the study key conditionally',async()=>{
  let now=job.endMs+MINUTE, score, state
  const bucket={
    get:vi.fn(async key=>{
      const data=key===DISCOVERY_KEY ? state : key===job.key ? raw : score
      return data ? {etag:'previous',json:async()=>structuredClone(data)} : null
    }),
    put:vi.fn(async(key,body,options)=>{
      expect(key).toBe(DISCOVERY_KEY)
      if(state) expect(options.onlyIf).toEqual({etagMatches:'previous'})
      else expect(options.onlyIf.get('If-None-Match')).toBe('*')
      state=JSON.parse(body)
      return true
    }),
  }
  const clock=()=>now
  const read=async()=>{throw Error('offline')}
  await scan(bucket,clock,read)
  expect(state.records).toEqual({})
  score={...job,phase:'scored',score:{base:{net:0}},captured:true,outcome:'UP',
    fillModel:FILL_MODEL,resolvedAt:new Date(now).toISOString()}
  now+=5*MINUTE
  await scan(bucket,clock,read)
  expect(Object.keys(state.records)).toEqual([job.slug])
  state.records[job.slug].privateValue='DO NOT EXPOSE'
  now+=5*MINUTE
  await scan(bucket,clock,read)
  const data=await discoveryReport(bucket)
  expect(data.arms['5m'].fit).toMatchObject({used:1,spot:0})
  expect(JSON.stringify(data)).not.toMatch(/DO NOT EXPOSE|btc-week|btc-updown|records/)
  expect(bucket.get.mock.calls.filter(([key])=>key===job.key)).toHaveLength(1)
  await scan(bucket,()=>END+DAY,read)
  expect(bucket.put).toHaveBeenCalledTimes(3)
})

it('leaves a concurrent writer intact on an R2 precondition failure',async()=>{
  const bucket={get:async()=>null,put:vi.fn(async()=>null)}
  expect(await scan(bucket,()=>SHORT_START_MS)).toBe(false)
  expect(bucket.put).toHaveBeenCalledTimes(1)
})

it('excludes the entire settlement buffer and starts later if the lock is delayed',()=>{
  const rows=series(HOURLY_START_MS,72)
  const state={}
  advance(state,rows,60,HOURLY_START_MS,FIT_END+HOUR+MINUTE)
  expect(state.fit.from).toBe(FIT_END+2*HOUR)
  advance(state,rows,60,HOURLY_START_MS,SCREEN_END+3*HOUR)
  expect(state.lock.screen.used).toBe(22)
  expect(state.lock.from).toBe(SCREEN_END+4*HOUR)
  expect(reportArm(state,rows,60,HOURLY_START_MS,END,SCREEN_END+5*HOUR).forward.start).toBe(SCREEN_END+4*HOUR)
})

it('does not select a BTC rule when the exchange feed is missing on too many openings',()=>{
  const rows=series(HOURLY_START_MS,48).map((r,i)=>({...r,
    spot:i<24 && i%2===0 ? null : 1, favourite:0, move:0}))
  const state={}
  advance(state,rows,60,HOURLY_START_MS,FIT_END+45*MINUTE)
  advance(state,rows,60,HOURLY_START_MS,SCREEN_END+45*MINUTE)
  expect(find(state.lock.screen.scores,4).passes).toBe(true)
  expect(state.lock.pick).toBeNull()
})

it('keeps the previous run and future-dated official outcomes out of the report',async()=>{
  for (const patch of [{fillModel:'old'},{resolvedAt:new Date(job.endMs+2*MINUTE).toISOString()},
    {slug:'btc-updown-15m-'+job.startMs/1000},{phase:'pending',outcome:null}]) {
    const score={...job,phase:'scored',score:{base:{net:0}},captured:true,outcome:'UP',
      fillModel:FILL_MODEL,resolvedAt:new Date(job.endMs).toISOString(),...patch}
    const bucket={
      get:vi.fn(async key=>key===DISCOVERY_KEY ? null : {json:async()=>score}),
      put:vi.fn(async(_,body)=>{expect(JSON.parse(body).records).toEqual({});return true}),
    }
    await scan(bucket,()=>job.endMs+MINUTE)
    expect(bucket.get).toHaveBeenCalledTimes(3)
    expect(bucket.get).toHaveBeenCalledWith(SEED_KEY)
  }
})

it('migrates only features, locks the pilot, and never forwards the model or training set',async()=>{
  const seed={version:ML_VERSION,rows:Array.from({length:100},(_,i)=>({
    at:job.startMs-(i+1)*5*MINUTE,minutes:5,inputs:[0.5,0,0],result:i%2?1:-1,
  }))}
  const first={...result}
  delete first.inputs
  let state={records:{[job.slug]:first},arms:{},days:{},retry:{},asOf:job.endMs}
  const bucket={
    get:async k=>{
      const data=k===DISCOVERY_KEY?state:k===SEED_KEY?seed:k===job.key?{...raw,
        trades:raw.trades.map(t=>({...t,direction:'BUY'}))}:null
      return data && {etag:'etag',json:async()=>structuredClone(data)}
    },
    put:async(k,v)=>{
      expect(k).toBe(DISCOVERY_KEY)
      state=JSON.parse(v)
      return true
    },
  }
  await scan(bucket,()=>job.endMs+2*MINUTE)
  expect(state.records[job.slug]).toMatchObject(first)
  expect(state.records[job.slug].inputs).toHaveLength(3)
  const frozen=structuredClone(state.ml.models[5].pilot)
  expect(frozen.n).toBe(100)
  const report=await discoveryReport(bucket)
  expect(report.ml['5m'].pilot.n).toBe(0)
  expect(JSON.stringify(report)).not.toMatch(/weights|inputs|btc-updown|records|\.json/)
  expect(report.arms['5m'].fit.used).toBe(1)
  await scan(bucket,()=>job.endMs+3*MINUTE)
  expect(state.ml.models[5].pilot).toEqual(frozen)
  expect(state.ml.models[15].pilot).toBeUndefined()
})

it('an unavailable training archive cannot stop the independent rule study',async()=>{
  let state
  const bucket={
    get:async k=>{
      if(k===SEED_KEY) throw Error('Training unavailable')
      return k===DISCOVERY_KEY && state ? {json:async()=>state} : null
    },
    put:async(_,v)=>{state=JSON.parse(v);return true},
  }
  await scan(bucket,()=>SHORT_START_MS)
  const report=await discoveryReport(bucket)
  expect(report.arms['5m'].fit.scores).toHaveLength(6)
  expect(report.ml['5m']).toBeNull()
})

it('recovers missing BTC candle inputs after the Worker fix without changing verified data',async()=>{
  const at=job.startMs
  const other='btc-updown-5m-'+(at+5*MINUTE)/1000
  let state={records:{[job.slug]:{...result,spot:null,tries:6},[other]:{...result,at:at+5*MINUTE,spot:1}},
    arms:{},days:{},retry:{},asOf:at}
  const bucket={
    get:async k=>k===DISCOVERY_KEY ? {etag:'old',json:async()=>structuredClone(state)} : null,
    put:async(k,body)=>{expect(k).toBe(DISCOVERY_KEY);state=JSON.parse(body);return true},
  }
  const read=vi.fn(async()=>Array.from({length:5},(_,i)=>[at/1000-(6-i)*60,0,0,100,95]))
  const saved=structuredClone(state.records[other])
  await scan(bucket,()=>at+11*MINUTE,read)
  expect(state.records[job.slug]).toEqual({...result,tries:6,spot:-1,priceAttempts:1})
  expect(state.records[other]).toEqual(saved)
  expect(read).toHaveBeenCalledTimes(1)
})
