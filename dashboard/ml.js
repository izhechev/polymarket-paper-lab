// A small, fixed family of probability forecasts, independent of rule selection.
// Only the first four seconds of prints are observable to the model. The bid
// depth, realised winner and late health checks never enter its input vector.
import { MINUTE } from '../week/plan.js'
import { SCREEN_END } from './discovery.js'
import { RUNS, RUN_KEY } from './runs.js'
import { roundMoney } from '../src/domain/fees.ts'

export const ML_VERSION = 'opening-logit-v1'
export const SEED_KEY = 'dashboard/' + ML_VERSION + '-' + RUN_KEY + '-training.json'
export const MIN_COUNT = 100
export const MIN_CLASS = 20
const BUFFER = 45*MINUTE
const EDGE = 0.02
const SIZE = 10
const HOUR = 60*MINUTE
const clamp = x => Math.max(-1,Math.min(x,1))

export function validInputs(x) {
  return Array.isArray(x) && x.length===3 && x.every(Number.isFinite) &&
    x[0]>0 && x[0]<1 && x[0]-x[1]>0 && x[0]-x[1]<1 && Math.abs(x[2])<=1+1e-8
}

function example(row) {
  return [5,15,60].includes(row?.minutes) && Number.isSafeInteger(row.at) &&
    row.at%(row.minutes*MINUTE)===0 && (row.result===1 || row.result===-1) && validInputs(row.inputs)
}

// Static scales (no statistics from later markets), bounded features and
// L2 shrinkage towards the market forecast, including for the intercept.
// The log-odds of the traded UP price are an offset with coefficient one.
function design([price,change,flow]) {
  return {offset:Math.log(price/(1-price)), x:[1,clamp(4*(price-0.5)),clamp(12*change),clamp(flow)]}
}

function logistic({offset,x},weights) {
  let z=offset
  for (let j=0;j<x.length;j++) z+=weights[j]*x[j]
  return 1/(1+Math.exp(-z))
}

export function predict(model, inputs) {
  return logistic(design(inputs),model.weights)
}

function latest(rows,minutes,cutoff) {
  const keys=new Set()
  const data=[]
  for(const row of rows) {
    if (!example(row) || row.minutes!==minutes || row.at+minutes*MINUTE>cutoff) continue
    if (keys.has(row.at)) throw Error('Duplicate ML window')
    keys.add(row.at)
    data.push(row)
  }
  return data.sort((a,b)=>a.at-b.at)
}

export function fit(rows,minutes,cutoff) {
  const data=latest(rows,minutes,cutoff)
  const up=data.filter(r=>r.result===1).length
  const n=data.length
  if (n<MIN_COUNT || Math.min(up,n-up)<MIN_CLASS) return {n,up,weights:null}
  const batch=data.map(r=>({...design(r.inputs),y:Number(r.result===1)}))
  const weights=[0,0,0,0]
  // Minimise mean log loss + 0.1/2 * ||weights||^2. The maximum
  // squared feature norm is four, so 0.8 is a conservative step size.
  for(let iter=0;iter<160;iter++) {
    const grad=[0,0,0,0]
    for(const a of batch) {
      const error=logistic(a,weights)-a.y
      for(let j=0;j<4;j++) grad[j]+=error*a.x[j]
    }
    let largest=0
    for(let j=0;j<4;j++) {
      const step=0.8*(grad[j]/n+0.1*weights[j])
      weights[j]-=step
      largest=Math.max(largest,Math.abs(step))
    }
    if(largest<1e-9) break
  }
  if (!weights.every(Number.isFinite)) throw Error('Invalid ML fit')
  return {n,up,weights}
}

// Historical data may contribute only fitting examples. Old fill models,
// exits, raw payloads and private metadata are never reused for scoring.
export function trainingSeed(data) {
  if (data?.version!==ML_VERSION || !Array.isArray(data.rows) || data.rows.length>240) return null
  const keys=new Set(), rows=[]
  for(const r of data.rows) {
    if (!example(r) || r.at<Date.parse('2026-12-12T09:15:00Z') ||
        r.at+r.minutes*MINUTE>RUNS[0].startMs) return null
    const key=r.minutes+'-'+r.at
    if(keys.has(key)) return null
    keys.add(key)
    rows.push({at:r.at,minutes:r.minutes,result:r.result,inputs:[...r.inputs]})
  }
  return rows
}

// Initial fits can start as soon as the minimum sample exists. The final
// fit happens once, independently of preliminary profit, at the same time
// as the rule study freezes its choice. Nothing in the final test can refit it.
export function updateModel(state,rows,minutes,now) {
  if (state.final) return
  const final=now>=SCREEN_END+BUFFER
  if (!final && state.pilot) return
  const cutoff=Math.min(now,SCREEN_END)
  const trained=fit(rows,minutes,cutoff)
  state.count={n:trained.n,up:trained.up}
  const duration=minutes*MINUTE
  const from=final ? (Math.floor(now/HOUR)+1)*HOUR :
    Math.ceil((now+MINUTE)/duration)*duration
  const snapshot={...trained,cutoff,at:now,from}
  if (final) state.final=snapshot
  else if (trained.weights && from<SCREEN_END) state.pilot=snapshot
}

const stats=()=>({error:0,trades:0,wins:0,net:0,stress:0,peak:0,drawdown:0,best:0})
const tradable=pair=>Array.isArray(pair) && pair.length===2 && pair.every(Number.isFinite) &&
  pair[1]>=0 && pair[0]>=pair[1] && pair[0]<SIZE

// Set both minimum acceptable sale proceeds from the forecast first.
// At second 5 at most one side can clear the hurdle on an uncrossed book.
export function choose(p,up,down) {
  if (p+up[1]/SIZE-1>=EDGE-1e-9) return 1
  if (1-p+down[1]/SIZE-1>=EDGE-1e-9) return -1
  return 0
}

function record(s,p,r) {
  s.error+=(p-Number(r.result===1))**2
  const side=choose(p,r.up,r.down)
  if(!side) return
  const [normal,stress]=side===1?r.up:r.down
  const win=side===r.result
  const cost=win?0:SIZE
  s.trades++
  s.wins+=Number(win)
  s.net+=normal-cost
  s.stress+=stress-cost
  s.best=Math.max(s.best,stress-cost)
  s.peak=Math.max(s.peak,s.net)
  s.drawdown=Math.max(s.drawdown,s.peak-s.net)
}

function metrics(s,n) {
  return {brier:n ? roundMoney(s.error/n) : null, trades:s.trades, wins:s.wins,
    net:s.trades?roundMoney(s.net):null, stress:s.trades?roundMoney(s.stress):null,
    drawdown:s.trades?roundMoney(s.drawdown):null, withoutBest:s.trades?roundMoney(s.stress-s.best):null}
}

export function evaluate(model,rows,minutes,end,now) {
  if (!model?.weights || !model.weights.every(Number.isFinite) || model.weights.length!==4 ||
      !(model.from>model.at && model.at>=model.cutoff)) return null
  const stop=Math.min(end,now)
  const ml=stats(), market=stats()
  const bins=Array.from({length:5},()=>({n:0,sum:0,up:0}))
  let n=0
  for(const r of latest(rows,minutes,stop)) {
    if (r.at<model.from || !tradable(r.up) || !tradable(r.down) || r.up[0]+r.down[0]>=SIZE) continue
    const p=predict(model,r.inputs)
    record(ml,p,r)
    record(market,r.inputs[0],r)
    n++
    const bin=bins[Math.min(4,Math.floor(p*5))]
    bin.n++
    bin.sum+=p
    bin.up+=Number(r.result===1)
  }
  return {trained:model.n,up:model.up,from:model.from,locked:model.at,end,n,
    ended:Math.max(0,Math.floor((stop-model.from)/(minutes*MINUTE))),
    model:metrics(ml,n),market:metrics(market,n),
    bins:bins.map(b=>({n:b.n,forecast:b.n?roundMoney(b.sum/b.n):null,up:b.up}))}
}

export function modelReport(state,rows,minutes,end,now) {
  const archived=state?.archive?.filter(r=>r.minutes===minutes).length??0
  const arm=state?.models?.[minutes]
  if (!arm) return null
  const count=arm.count
  return {minimum:MIN_COUNT,perClass:MIN_CLASS,archived,n:count.n,up:count.up,
    finalLocked:Boolean(arm.final),cutoff:SCREEN_END,
    pilot:evaluate(arm.pilot,rows,minutes,SCREEN_END,now),
    final:evaluate(arm.final,rows,minutes,end,now)}
}
