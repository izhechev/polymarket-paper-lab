import { expect, it } from 'vitest'
import { MINUTE } from '../week/plan.js'
import { SHORT_START_MS } from '../week/active.js'
import { observe, SCREEN_END } from './discovery.js'
import { choose, evaluate, fit, ML_VERSION, modelReport, predict, trainingSeed, updateModel } from './ml.js'

const step=5*MINUTE
const start=SHORT_START_MS
const row=(i,patch={})=>({
  at:start+i*step,minutes:5,result:i%2 ? -1 : 1,
  inputs:[0.5,0,0],up:[4.8,4.7],down:[4.9,4.8],...patch,
})
const sample=(n=100)=>Array.from({length:n},(_,i)=>row(i))
const model={at:start-MINUTE,cutoff:start-step,from:start,n:100,up:50,weights:[Math.log(3),0,0,0]}

function rawWindow() {
  const job={slug:'btc-updown-5m-'+start/1000,startMs:start,endMs:start+step,minutes:5}
  const book={source:'rest',count:1,timestamp:String(start+5010)}
  const window={
    slug:job.slug, startsAt:new Date(start).toISOString(),endsAt:new Date(job.endMs).toISOString(),
    health:{status:'ok'},book:{feeRate:0.05,minOrderSizeUsdc:5},
    quoteAtMs:5000,quote:{upBid:0.53,downBid:0.46},
    quoteDepth:{upBids:[{price:0.53,size:10}],downBids:[{price:0.46,size:100}]},
    samples:{quote:{requestedMs:5000,receivedMs:5050,up:book,down:book}},
    trades:[
      {side:'UP',direction:'BUY',price:0.4,size:2,atMs:1999},
      {side:'DOWN',direction:'SELL',price:0.5,size:3,atMs:2000},
      {side:'DOWN',direction:'BUY',price:0.3,size:1,atMs:3999},
      {side:'UP',price:0.99,size:1e6,atMs:4000},
    ],
  }
  return {job,window}
}

it('uses only early signed volume and UP-equivalent prices, never depth or settlement',()=>{
  const {job,window}=rawWindow()
  const a=observe(window,job,'UP',1)
  expect(a.inputs[0]).toBeCloseTo(0.55)
  expect(a.inputs[1]).toBeCloseTo(0.15)
  expect(a.inputs[2]).toBeCloseTo(4/6)
  window.trades.pop()
  window.quote.upBid=window.quoteDepth.upBids[0].price=0.25
  const b=observe(window,job,'DOWN',-1)
  expect(b.down).not.toEqual(a.down)
  expect(b.inputs).toEqual(a.inputs)
})

it('preserves a real zero change but excludes missing intervals and unknown direction from ML only',()=>{
  const {job,window}=rawWindow()
  for (const trade of window.trades) trade.price=0.5
  const read=()=>observe(window,job,'UP',null)
  expect(read().inputs[1]).toBe(0)
  window.trades[1].direction=null
  expect(read().inputs).toBeNull()
  window.trades[1].direction='SELL'
  window.trades.shift()
  expect(read().inputs).toBeNull()
})

it('requires 100 distinct completed same-duration observations and at least 20 of each outcome',()=>{
  const rows=sample(), end=start+100*step
  const other=row(0,{minutes:15})
  expect(fit([...rows,other],5,end-1)).toEqual({n:99,up:50,weights:null})
  const imbalanced=rows.map((r,i)=>({...r,result:i<19?1:-1}))
  expect(fit(imbalanced,5,end).weights).toBeNull()
  imbalanced[19].result=1
  expect(fit(imbalanced,5,end).weights).not.toBeNull()
  expect(fit([...rows.slice(0,99),row(99,{inputs:null})],5,end).n).toBe(99)
  expect(()=>fit([...rows,rows[0]],5,end)).toThrow(/duplicate/i)
})

it('returns the market baseline for constant balanced inputs and learns a bounded correction on separable flow',()=>{
  const rows=sample()
  const zero=fit(rows,5,SCREEN_END)
  expect(zero.weights).toEqual([0,0,0,0])
  expect(predict(zero,[0.65,0,0])).toBeCloseTo(0.65)
  const flow=rows.map(r=>({...r,inputs:[0.5,0,r.result]}))
  const trained=fit(flow,5,SCREEN_END)
  const p=predict(trained,[0.5,0,1])
  expect(p).toBeGreaterThan(0.5)
  expect(p).toBeLessThan(0.99)
  expect(predict(trained,[0.5,0,-1])).toBeCloseTo(1-p)
  expect(fit(flow.reverse(),5,SCREEN_END)).toEqual(trained)
})

it('locks each fit before its first test market and cannot learn from later outcomes',()=>{
  const rows=sample(), now=start+100*step, state={}
  updateModel(state,rows,5,now)
  const pilot=structuredClone(state.pilot)
  expect(pilot.from).toBe(now+step)
  rows.push(row(100),row(101),row(102))
  updateModel(state,rows,5,SCREEN_END+44*MINUTE)
  expect(state.pilot).toEqual(pilot)
  expect(state.final).toBeUndefined()
  // Even a delayed refit can use only markets that closed before the fixed cutoff.
  const after=row(0,{at:SCREEN_END})
  updateModel(state,[...rows,after],5,SCREEN_END+65*MINUTE)
  expect(state.final).toMatchObject({n:103,cutoff:SCREEN_END,from:SCREEN_END+120*MINUTE})
  expect(state.final.weights).toEqual(fit(rows,5,SCREEN_END).weights)
  const frozen=structuredClone(state)
  updateModel(state,rows.map(r=>({...r,result:-r.result})),5,SCREEN_END+6*60*MINUTE)
  expect(state).toEqual(frozen)
})

it('keeps a failed final fit unavailable rather than training on its test set',()=>{
  const state={}
  updateModel(state,sample(99),5,SCREEN_END+45*MINUTE)
  updateModel(state,sample(),5,SCREEN_END+90*MINUTE)
  const view=modelReport({models:{5:state}},[],5,SCREEN_END+120*MINUTE,SCREEN_END+100*MINUTE)
  expect(view).toMatchObject({finalLocked:true,final:null,n:99})
})

it('requires a two-cent edge using stressed proceeds, including the exact threshold on either side',()=>{
  const sale=[4.9,4.8]
  expect(choose(0.54,sale,sale)).toBe(1)
  expect(choose(0.46,sale,sale)).toBe(-1)
  expect(choose(0.539,sale,sale)).toBe(0)
})

it('compares Brier error on the same eligible windows, including skips, and books stressed cash flows once',()=>{
  const end=start+6*step
  const rows=[row(-1),row(2,{up:[2.1,2]}),row(1),row(0),row(3,{down:null}),
    row(4,{up:[5.5,5.4]}),row(5),row(6)]
  const r=evaluate(model,rows,5,end,end-1)
  // Two UP outcomes and one DOWN. At p=0.75, two trades and one skip.
  expect(r.n).toBe(3)
  expect(r.ended).toBe(5)
  expect(r.model.brier).toBeCloseTo((2*0.25**2+0.75**2)/3)
  expect(r.market).toMatchObject({brier:0.25,trades:0,net:null,stress:null,drawdown:null})
  expect(r.model).toMatchObject({trades:2,wins:1,net:-0.4,stress:-0.6,drawdown:5.2,withoutBest:-5.3})
  expect(r.bins.filter(b=>b.n)).toEqual([{n:3,forecast:0.75,up:2}])
  expect(evaluate(model,rows,5,end,end+step).n).toBe(4)
})

it('reports no forecast score for an empty holdout or an invalid lock',()=>{
  const r=evaluate(model,[row(-1)],5,start+step,start)
  expect(r.model.brier).toBeNull()
  expect(r.market.net).toBeNull()
  expect(r.bins.every(b=>b.n===0 && b.forecast===null)).toBe(true)
  expect(evaluate({...model,from:model.at},[],5,start,start)).toBeNull()
})

it('accepts only validated pre-run training examples and strips unrelated archive fields',()=>{
  const seed=rows=>trainingSeed({version:ML_VERSION,rows})
  const prior=row(-1,{private:'hidden'})
  const clean=seed([prior])
  expect(clean).toEqual([{at:prior.at,minutes:5,result:-1,inputs:[0.5,0,0]}])
  expect(clean[0].inputs).not.toBe(prior.inputs)
  expect(trainingSeed({version:'other',rows:[prior]})).toBeNull()
  expect(seed([prior,prior])).toBeNull()
  expect(seed([row(0)])).toBeNull()
  expect(seed([row(-200)])).toBeNull()
  for(const patch of [{at:start-1},{inputs:[0.5,0.6,0]},{inputs:[0.5,0,1.1]},
    {inputs:[0.5,0,NaN]},{result:null}]) expect(seed([{...prior,...patch}])).toBeNull()
})

it('keeps pilot and final period outcomes separate for the full recorder schedule',async()=>{
  const {RUNS}=await import('./runs.js')
  const {WEEK,schedule}=await import('../week/plan.js')
  const {END}=await import('./discovery.js')
  const all=RUNS.flatMap(run=>[...schedule({...run,endMs:run.startMs+WEEK})])
  expect(all).toHaveLength(2856)
  const rows=all.map(({startMs,minutes})=>({
    at:startMs,minutes,result:(startMs/(minutes*MINUTE))%2===0?1:-1,
    inputs:[0.5,0,0],up:[4.8,4.7],down:[4.8,4.7],
  }))
  const models={}
  for(const [m,n] of [[5,1419],[15,473],[60,0]]) {
    const end=RUNS[m===60?1:0].startMs+WEEK
    const state=models[m]={}
    updateModel(state,rows,m,SCREEN_END-6*60*MINUTE)
    updateModel(state,rows,m,SCREEN_END+45*MINUTE)
    const result=modelReport({models},rows,m,end,END)
    if(!n) {
      expect(result.finalLocked).toBe(true)
      expect(result.final).toBeNull()
      continue
    }
    expect(result.pilot.end).toBeLessThan(result.final.from)
    expect(result.final.n).toBe(n)
    expect(result.final.ended).toBe(n)
    expect(result.final.model.trades).toBe(0)
    expect(result.final.model.net).toBeNull()
    expect(result.final.market.brier).toBe(0.25)
  }
})
