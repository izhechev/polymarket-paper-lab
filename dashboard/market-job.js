import { schedule, discover } from './universe.js'
import { MIN, collectGroups } from './market-stream.js'
import { observe, learn, modelReport } from './market-ml.js'
import { winners } from './market-outcomes.js'

// Finish the next complete BTC weekly target set. Leave time to settle
// partially observed daily markets without opening a new collection.
export const END_MS = Date.parse('2026-12-21T05:00:00Z')
const STOP = END_MS + 36*60*MIN
export const PREFIX='market-monitor/20261213-v1/'
export const KEY=PREFIX+'state.json'
const rawKey=time=>PREFIX+'minutes/'+time+'.json.gz'
const wait = until => new Promise(resolve=>setTimeout(resolve,Math.max(0,until-Date.now())))
const unique = () => new Headers({'If-None-Match':'*'})
const json = {contentType:'application/json'}

export function initial(time) {
  return {version:1,startedAt:time,asOf:time,rows:{},models:{},current:[],settledWeekly:[],
    totalTrades:0,totalSnapshots:0,resolved:0,gaps:0,skippedMinutes:0,trained:0}
}

function updateVolume(row,trade) {
  row.trades++
  row.lastTradeMs=Math.max(row.lastTradeMs??0,trade.at)
  if(trade.index===0) row.upVolume+=trade.size
  else row.downVolume+=trade.size
}

function aggregate(state,m,time) {
  const {slug,coin,frame,startMs,endMs,conditionId,tokens,labels,question}=m
  const row=state.rows[slug]??={slug,coin,frame,startMs,endMs,conditionId,tokens,labels,question,
    trades:0,snapshots:0,upVolume:0,downVolume:0,lastTradeMs:null,minutes:0,gaps:0}
  if(row.conditionId!==conditionId || row.tokens.some((v,i)=>v!==tokens[i]) ||
      row.startMs!==startMs || row.endMs!==endMs) throw Error('Market identity changed')
  const book=m.books[0]
  const [bid,bidSize]=book?.bids[0]??[null,null]
  const [ask,askSize]=book?.asks[0]??[null,null]
  // No event received after the snapshot (even with an earlier exchange
  // timestamp) may become a predictor. Ignore later health when forecasting.
  const before = t=>t.at<m.atMs && t.received<m.atMs
  for (const trade of m.trades) if(before(trade)) updateVolume(row,trade)
  if(!row.observation && row.minutes*MIN===time-startMs && row.gaps===0 &&
      m.eligible && (state.learnedAt??0)<=m.atMs) {
    const {upVolume,downVolume,trades}=row
    const frozen=observe(state.models,row,{atMs:m.atMs,bid,bidSize,ask,askSize,upVolume,downVolume,trades})
    if(frozen) row.observation=frozen
  }
  for(const trade of m.trades) if(!before(trade)) updateVolume(row,trade)
  state.totalTrades+=m.trades.length
  if(m.books.every(Boolean)){row.snapshots++;state.totalSnapshots++}
  row.minutes++
  if(!m.complete){row.gaps++;state.gaps++}
  row.bid=bid
  row.ask=ask
  row.status=m.complete ? 'ok' : 'partial'
  return row
}

// Monotonic, idempotent application of a private immutable minute. A missing
// minute is counted even when an entire trigger is absent.
export function applyMinute(state,chunk) {
  const {time,rows}=chunk
  if(time<state.asOf) return false
  if(!Number.isSafeInteger(time) || time%MIN || time>=END_MS) throw Error('Invalid capture time')
  const expected=schedule(time)
  const skipped=(time-state.asOf)/MIN
  state.skippedMinutes+=skipped
  state.gaps+=skipped*expected.length
  const seen=new Set()
  state.current=[]
  state.missing=[]
  for(const m of rows) {
    if(seen.has(m.slug) || time<m.startMs || time>=m.endMs ||
        (m.frame!=='1w' && !expected.some(s=>s.slug===m.slug && s.coin===m.coin && s.frame===m.frame &&
          s.startMs===m.startMs && s.endMs===m.endMs))) throw Error('Unexpected capture market')
    seen.add(m.slug)
    if(state.settledWeekly.includes(m.slug)) continue
    aggregate(state,m,time)
    state.current.push(m.slug)
  }
  for(const slot of expected) if(!seen.has(slot.slug)) {
    state.gaps++
    const prior=state.rows[slot.slug]
    if(prior) prior.gaps++
    state.missing.push(slot)
  }
  for(const row of Object.values(state.rows)){
    if(row.frame==='1w' && !seen.has(row.slug) && !state.settledWeekly.includes(row.slug) &&
       row.endMs>time && !row.absent) {
      row.absent=true
      row.next=time
    }
    if(seen.has(row.slug)) row.absent=false
  }
  state.asOf=time+MIN
  state.health=chunk.health
  return true
}

export async function resolveDue(state,now,lookup=winners) {
  const due=Object.values(state.rows).filter(r=>r.endMs<=now || (r.frame==='1w' && r.absent))
    .filter(r=>(r.next??0)<=now)
    .sort((a,b)=>(a.next??a.endMs)-(b.next??b.endMs) || a.slug.localeCompare(b.slug)).slice(0,24)
  const results=due.length?await lookup(due):new Map()
  const settled=[]
  for(const r of due) {
    const outcome=results.get(r.slug)
    if(!outcome || !(r.frame==='1w'?['YES','NO']:['UP','DOWN']).includes(outcome)){
      r.attempts=(r.attempts??0)+1
      r.next=now+MIN*Math.min(60,2**Math.min(6,r.attempts-1))
      continue
    }
    const trained=learn(state.models,r,r.observation,outcome)
    if(trained) {state.trained++;state.learnedAt=Date.now()}
    if(r.frame==='1w') state.settledWeekly.push(r.slug)
    state.resolved++
    settled.push({...r,outcome,trained,resolvedAt:Date.now()})
    delete state.rows[r.slug]
  }
  return settled
}

// Only the projected fields below cross the public API boundary.
export function publicView(state) {
  if(!state) return {waiting:true}
  if(state.version!==1) throw Error('Unknown monitor version')
  const recent=new Map((state.outbox??[]).map(r=>[r.slug,r]))
  const rows=state.current.map(slug=>state.rows[slug]??recent.get(slug)).filter(Boolean)
  const missing=(state.missing??[]).map(s=>({...s,question:'',status:'missing',bid:null,ask:null,
    trades:0,snapshots:0,lastTradeMs:null}))
  const active=rows.concat(missing)
  const {asOf,startedAt,totalTrades,totalSnapshots,resolved,gaps}=state
  return {paperOnly:true,asOf,startedAt,endMs:END_MS,totalTrades,totalSnapshots,resolved,gaps,
    markets:active.map(({coin,frame,slug,startMs,endMs,question,status,bid,ask,trades,snapshots,lastTradeMs})=>
      ({coin,frame,slug,startMs,endMs,question,status,bid,ask,trades,snapshots,lastTradeMs})),
    models:modelReport(state.models,active)}
}

export async function marketReport(bucket) {
  const obj=await bucket.get(KEY)
  const state=obj && await obj.json()
  return state?.report ?? publicView(state)
}

async function unpack(obj) {
  return new Response(obj.body.pipeThrough(new DecompressionStream('gzip'))).json()
}

export async function archive(bucket,chunk) {
  const gz=new Response(JSON.stringify(chunk)).body.pipeThrough(new CompressionStream('gzip'))
  const data=await new Response(gz).arrayBuffer()
  const key=rawKey(chunk.time)
  const saved=await bucket.put(key,data,{onlyIf:unique(),httpMetadata:{contentType:'application/gzip'}})
  if(!saved) return unpack(await bucket.get(key))
  if(saved.size!==data.byteLength) throw Error('Incomplete minute upload')
  return chunk
}

async function flush(bucket,state) {
  if(!state.outbox?.length) return
  const key=PREFIX+'results/'+state.revision+'.json'
  await bucket.put(key,JSON.stringify(state.outbox),{httpMetadata:json})
}

export async function commit(bucket,chunk,now,lookup=winners) {
  for(let tries=0; tries<3; tries++) {
    const old=await bucket.get(KEY)
    if(!old && !chunk) return
    const state=old?await old.json():initial(chunk.time)
    if(state.version!==1) throw Error('Wrong monitor state')
    await flush(bucket,state)
    if(chunk) {
      if(chunk.time<state.asOf) return
      // Recover interrupted uploads before scoring the latest observation.
      for(let t=Math.max(state.asOf,chunk.time-5*MIN);t<chunk.time;t+=MIN) {
        const previous=await bucket.get(rawKey(t))
        if(previous) applyMinute(state,await unpack(previous))
      }
      applyMinute(state,chunk)
    }
    state.revision=(state.revision??0)+1
    // A delayed job must not retire an open accumulator before we ingest
    // its last minute. Settlement-only jobs start after the run has closed.
    state.outbox=await resolveDue(state,chunk?Math.min(now,state.asOf):now,lookup)
    if(chunk) state.report=publicView(state)
    else if(state.report) {
      state.report.resolved=state.resolved
      state.report.models=modelReport(state.models,state.report.markets)
    }
    const onlyIf=old?{etagMatches:old.etag}:unique()
    if(await bucket.put(KEY,JSON.stringify(state),{onlyIf,httpMetadata:json})) {
      await flush(bucket,state)
      return
    }
  }
  throw Error('Concurrent monitor checkpoint')
}

// A partial Gamma response before open must not cancel the successful
// subscriptions. Retry once within the lead time and keep the richer set.
export async function listings(time,lookup=discover) {
  let best=[]
  const expected=schedule(time).length
  for(let i=0;i<2;i++){
    try {
      const current=(await lookup(time)).filter(r=>r.startMs<=time && time<r.endMs)
      const main=current.filter(r=>r.frame!=='1w')
      const weekly=current.filter(r=>r.frame==='1w')
      const prior=best.filter(r=>r.frame!=='1w')
      const targets=best.filter(r=>r.frame==='1w')
      best=(main.length>=prior.length?main:prior).concat(weekly.length?weekly:targets)
      if(main.length===expected) break
    } catch { /* retain verified listings from the other attempt */ }
    if(i===0 && Date.now()+10000<time) await wait(Date.now()+1200)
    else break
  }
  return best
}

export async function runMinute(bucket,scheduledTime) {
  const time=Math.floor(scheduledTime/MIN)*MIN+MIN
  if(time>=END_MS) {
    if(time>=END_MS+3*MIN && time<=STOP && time%(5*MIN)===0) await commit(bucket,null,Date.now())
    return
  }
  // Start before the minute. Never replay a stale cron event as fresh data.
  if(Date.now()>=time+MIN) return
  await wait(time-35000)
  const markets=await listings(time)
  // Even a total metadata outage must not publish future gaps or advance
  // the checkpoint ahead of a still-running previous minute.
  if(!markets.length) await wait(time+MIN)
  const chunk=await archive(bucket,await collectGroups(markets,time))
  await commit(bucket,chunk,Date.now())
}
