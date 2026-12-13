// The BTC recorders and their prediction study never read from this ledger.
import { readMarket } from './public-feed.js'
import { roundMoney } from '../src/domain/fees.ts'
import { MINUTE } from '../week/plan.js'
import { opening, resolve, BETA, THRESHOLD } from './hype-feed.js'
import { END } from './discovery.js'
import { fetchTape } from './tape.js'

export const HYPE_KEY='dashboard/hype-15m-relative-v1-1797116400.json'
const EARLIEST=Date.parse('2026-12-12T23:00:00Z')
const PERIOD=15*MINUTE
const ENTRY=5*MINUTE
const LIMIT=7*MINUTE
const STOP=END+6*60*MINUTE
const number=n=>Number.isFinite(n)?n:null
const validSide=s=>s==='UP' || s==='DOWN'
const block=t=>Math.floor(t/PERIOD)*PERIOD
const first=t=>t-block(t)<LIMIT ? block(t) : block(t)+PERIOD
const skipCodes=['spot','market','book','late','weak','flat','missed']
const metadata={end:END,beta:BETA,threshold:THRESHOLD,stop:STOP}

const json=url=>readMarket(url,9000)

function validLedger(state) {
  return state && state.version===1 && state.start>=EARLIEST && state.start<END &&
    state.start%PERIOD===0 && state.rows && typeof state.rows==='object' &&
    Number.isSafeInteger(state.checked)
}

// The first invocation can signal a market still inside its decision window.
// Never reconstruct a live book for an earlier window. Misses stay visible.
export async function scanHype(bucket,clock=Date.now,read=json) {
  const now=clock()
  if(now<EARLIEST || now>STOP+10*MINUTE) return false
  const previous=await bucket.get(HYPE_KEY)
  if (!previous && first(now)>=END) return false
  const state=previous ? await previous.json() : {version:1,start:first(now),checked:0,rows:{}}
  if (!validLedger(state)) throw Error('Unknown HYPE study')
  if (state.checked>=now || state.checked>=STOP) return false
  const at=block(now)
  if (at>=state.start && at<END && now>=at+ENTRY && now<at+LIMIT && !state.rows[at]) {
    const row=await opening(at,read,clock)
    if (!row.reason && (!(row.observed>=at+ENTRY && row.observed<at+LIMIT) || clock()>=at+LIMIT)) {
      state.rows[at]={reason:'late'}
    } else {
      state.rows[at]=row
    }
  }

  // A bounded queue prevents an outage or slow resolution from starving fresh markets.
  const due=[]
  for(let t=state.start;t<END && now>=t+LIMIT;t+=PERIOD) {
    const row=state.rows[t]??={reason:'missed'}
    if (!row.reason && !row.outcome && t+PERIOD<=now && (row.next??0)<=now) due.push(t)
  }
  due.sort((a,b)=>(state.rows[a].tries??0)-(state.rows[b].tries??0) || a-b)
  await Promise.all(due.slice(0,3).map(async t=>{
    const row=state.rows[t]
    const outcome=await resolve(t,read).catch(()=>null)
    if (validSide(outcome)) {
      row.outcome=outcome
      row.resolvedAt=clock()
    } else {
      row.tries=(row.tries??0)+1
      row.next=now+MINUTE*(Math.min(60,5*2**Math.max(0,row.tries-2))-1)
    }
  }))
  state.checked=clock()
  // Enforce first write wins if two timed invocations overlap.
  const onlyIf=previous ? {etagMatches:previous.etag} : new Headers({'If-None-Match':'*'})
  const {version,start,checked,rows}=state
  return Boolean(await bucket.put(HYPE_KEY,JSON.stringify({version,start,checked,rows}),{
    onlyIf,httpMetadata:{contentType:'application/json'},
  }))
}

const proceeds=pair=>Array.isArray(pair) && pair.length===2 &&
  pair.every(n=>Number.isFinite(n) && n>=0 && n<=10) && pair[1]<=pair[0]
function project(at,r) {
  const base={at,hype:number(r.hype),btc:number(r.btc),adjusted:number(r.adjusted)}
  if (skipCodes.includes(r.reason)) return {...base,reason:r.reason}
  if (r.reason || !validSide(r.side) || !validSide(r.plain) || !proceeds(r.up) || !proceeds(r.down) ||
      !(r.observed>=at+ENTRY && r.observed<at+LIMIT) ||
      base.hype==null || base.btc==null || base.adjusted==null) throw Error('Invalid HYPE observation')
  const outcome=validSide(r.outcome) && r.resolvedAt>=at+PERIOD ? r.outcome : null
  const result=side=>{
    const [sale,stress]=side==='UP' ? r.up : r.down
    const loss=outcome===side?0:10
    return {side,cost:roundMoney(10-sale),net:outcome?roundMoney(sale-loss):null,
      stress:outcome?roundMoney(stress-loss):null}
  }
  return {...base,reason:null,observed:r.observed,outcome,
    signal:result(r.side),plain:result(r.plain)}
}

// Return only fixed, filtered fields. Never expose the R2 document or raw APIs.
export async function hypeReport(bucket) {
  const obj=await bucket.get(HYPE_KEY)
  if (!obj) return {...metadata,start:null,checked:null,rows:[]}
  const state=await obj.json()
  if (!validLedger(state)) throw Error('Invalid HYPE ledger')
  const rows=[]
  for(let at=state.start;at<END && at+ENTRY<=state.checked;at+=PERIOD) {
    if (state.rows[at]) rows.push(project(at,state.rows[at]))
  }
  return {...metadata,start:state.start,checked:state.checked,rows}
}

export async function hypeTape(now=Date.now()) {
  const startMs=block(now)
  const trades=await fetchTape('hype-updown-15m-'+startMs/1000)
  return {startMs,endMs:startMs+PERIOD,trades,asOfMs:Date.now()}
}
