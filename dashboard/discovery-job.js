// Only the scheduled handler writes discovery state. It has no trading or
// recorder control paths. Rebuild public numbers from an explicit allow-list.
import { roundMoney } from '../src/domain/fees.ts'
import { readMarket } from './public-feed.js'
import { FILL_MODEL, HOURLY_START_MS } from '../week/active.js'
import { MINUTE, WEEK, schedule } from '../week/plan.js'
import { outcomeFromGammaMarket, parseGammaArray } from '../week/outcome.js'
import { ML_VERSION, SEED_KEY, modelReport, trainingSeed, updateModel } from './ml.js'
import { DISCOVERY_KEY, RUNS } from './runs.js'
import { advance, DAY, END, NAMES, observe, reportArm, sale, SCREEN_END } from './discovery.js'

const ALL = RUNS.flatMap(run=>[...schedule({...run,endMs:run.startMs+WEEK})])
const FAMILIES = [['5m',5],['15m',15],['1h',60]]
const DAILY_START = HOURLY_START_MS+DAY-4*60*MINUTE // noon Eastern in December
const GRACE = 6*60*MINUTE
const gamma = 'https://gamma-api.polymarket.com/markets/slug/'
const coinbase = 'https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60'
const positive = n => Number.isFinite(n) && n>0
const iso = ms => new Date(ms).toISOString()

const json=url=>readMarket(url,6000)

// Coinbase candles are timestamped by START. Ignore extra buckets outside
// the exact requested minutes, even if the historical API returns them.
export function drift(candles,start,count) {
  if (!Array.isArray(candles)) return null
  let open, close
  for (let i=0;i<count;i++) {
    const matches = candles.filter(c=>Array.isArray(c) && c[0]*1000===start+i*MINUTE)
    if (matches.length!==1 || !positive(matches[0][3]) || !positive(matches[0][4])) return null
    if (i===0) open=matches[0][3]
    close=matches[0][4]
  }
  return Math.sign(close-open)
}

const prices = (read,start,end) => read(coinbase+'&start='+iso(start)+'&end='+iso(end))
async function dailyEntry(at,read,clock) {
  const slug='btc-updown-1d-'+at/1000
  const [candles,market] = await Promise.all([prices(read,at,at+4*MINUTE),read(gamma+slug)])
  const side = drift(candles,at,4)
  const labels=parseGammaArray(market.outcomes), tokens=parseGammaArray(market.clobTokenIds)
  const fee=market.feeSchedule
  if (!side || market.slug!==slug || Date.parse(market.eventStartTime)!==at ||
      Date.parse(market.endDate)!==at+DAY || market.closed || !market.acceptingOrders ||
      labels?.length!==2 || !labels.includes('Up') || !labels.includes('Down') ||
      tokens?.length!==2 || tokens[0]===tokens[1] || !tokens.every(x=>typeof x==='string' && /^\d+$/.test(x)) ||
      !positive(market.orderMinSize) || market.orderMinSize>10 || fee?.exponent!==1 || fee.takerOnly!==true) return null
  const token=tokens[labels.indexOf(side===1?'Down':'Up')]
  const book=await read('https://clob.polymarket.com/book?token_id='+token)
  const observed=clock()
  if (book.asset_id!==token || !Array.isArray(book.bids) || !Number.isFinite(Number(book.timestamp)) ||
      Math.abs(Number(book.timestamp)-observed)>30000 || observed<at+5*MINUTE || observed>=at+7*MINUTE) return null
  const fill=sale(book.bids.map(b=>({price:Number(b.price),size:Number(b.size)}))
    .sort((a,b)=>b.price-a.price),fee.rate)
  return fill && {side,fill,observed}
}

// Six separate real daily markets. Do not manufacture a daily result from
// intraday outcomes, backfill a missed quote or feed this tiny set into fitting.
export async function dailyCheck(days,now,read,clock) {
  for (let at=DAILY_START;at+DAY<=END;at+=DAY) {
    if (now<at+5*MINUTE) continue
    const key=String(at)
    if (!days[key] && now<at+7*MINUTE) {
      days[key]=await dailyEntry(at,read,clock).catch(()=>null)
    } else if (days[key] && !days[key].outcome && now>=at+DAY && now<=at+DAY+GRACE) {
      const slug='btc-updown-1d-'+at/1000
      const market=await read(gamma+slug).catch(()=>null)
      if (Date.parse(market?.eventStartTime)!==at || Date.parse(market.endDate)!==at+DAY ||
          parseGammaArray(market.outcomes)?.length!==2) continue
      const {outcome}=outcomeFromGammaMarket(market,slug)
      if (outcome) days[key].outcome=outcome
    }
  }
}

function dailyReport(days,now) {
  const result={total:0,opened:0,settled:0,missed:0,next:null,net:null,stress:null}
  for (let at=DAILY_START;at+DAY<=END;at+=DAY) {
    result.total++
    const d=days[at]
    if (!d) {
      if (now>=at+7*MINUTE) result.missed++
      else if (!result.next) result.next=at+5*MINUTE
      continue
    }
    result.opened++
    if (!['UP','DOWN'].includes(d.outcome)) continue
    result.settled++
    const cost=(d.side===1?'UP':'DOWN')===d.outcome ? 0 : 10
    result.net=(result.net??0)+Number(d.fill[0])-cost
    result.stress=(result.stress??0)+Number(d.fill[1])-cost
  }
  return result
}

function dailyTrades(days) {
  return Object.entries(days).flatMap(([key, trade]) => {
    const at = Number(key)
    if (!Number.isSafeInteger(at) || at < DAILY_START || at + DAY > END ||
        (at - DAILY_START) % DAY !== 0 || ![1, -1].includes(trade?.side) ||
        !Number.isFinite(trade.fill?.[0]) || trade.fill[0] < 0 || trade.fill[0] > 10 ||
        !(trade.observed >= at + 5 * MINUTE && trade.observed < at + 7 * MINUTE)) return []
    const side = trade.side === 1 ? 'UP' : 'DOWN'
    const outcome = ['UP', 'DOWN'].includes(trade.outcome) ? trade.outcome : null
    return [{ at, observed: trade.observed, side, cost: roundMoney(10 - trade.fill[0]), outcome,
      net: outcome ? roundMoney(trade.fill[0] - (outcome === side ? 0 : 10)) : null }]
  })
}

async function ingest(bucket,job,now) {
  const score=await (await bucket.get(job.key.replace('/windows/','/scores/')))?.json()
  if (!score || score.fillModel!==FILL_MODEL || score.slug!==job.slug ||
      score.startMs!==job.startMs || score.endMs!==job.endMs || score.minutes!==job.minutes ||
      !['UP','DOWN'].includes(score.outcome) || !score.captured ||
      !(Date.parse(score.resolvedAt)>=job.endMs && Date.parse(score.resolvedAt)<=now)) return undefined
  if (score.phase==='excluded') return null
  if (score.phase!=='scored' || !Number.isFinite(score.score?.base?.net)) return undefined
  const raw=await (await bucket.get(job.key))?.json()
  return raw ? observe(raw,job,score.outcome,null) : undefined
}

async function augment(rows,read) {
  // At most two 4-hour batches per tick. The last minute before opening
  // is deliberately left out, allowing time for publication.
  // Earlier retries could fail before sending the request on Workers.
  // Allow the same bounded retry budget for missing prices after the fix.
  const missing=rows.filter(r=>r.spot==null && (r.priceAttempts??0)<6).sort((a,b)=>b.at-a.at)
  for (let i=0; i<2 && missing.length; i++) {
    const end=missing[0].at-MINUTE
    const start=end-240*MINUTE
    const candles=await prices(read,start,end).catch(()=>null)
    while (missing.length && missing[0].at-6*MINUTE>=start) {
      const row=missing.shift()
      row.spot=drift(candles,row.at-6*MINUTE,5)
      row.priceAttempts=(row.priceAttempts??0)+1
    }
  }
}

// Only older discovery rows need extra reads. Never change their original
// signals, prices or outcomes. Failed reads leave the row available for retry.
async function enrichOpenings(bucket,state,now) {
  const backlog=ALL.filter(j=>{
    const row=state.records[j.slug]
    return row && !('inputs' in row) && (row.retryInputs??0)<=now
  }).slice(0,8)
  for(const job of backlog) {
    const row=state.records[job.slug]
    try {
      const raw=await (await bucket.get(job.key))?.json()
      const current=observe(raw,job,row.result===1?'UP':'DOWN',null)
      if (current && current.favourite===row.favourite && current.move===row.move &&
          current.up.every((v,i)=>v===row.up[i]) && current.down.every((v,i)=>v===row.down[i])) {
        row.inputs=current.inputs
        delete row.retryInputs
        continue
      }
    } catch { /* Leave the original rule experiment available. */ }
    row.retryInputs=now+15*MINUTE
  }
}

async function prepareModels(bucket,state,now) {
  if (!state.ml) state.ml={version:ML_VERSION,models:{}}
  if (state.ml.version!==ML_VERSION) return
  if (!state.ml.archive) {
    const seed=await (await bucket.get(SEED_KEY))?.json()
    const archive=seed ? trainingSeed(seed) : []
    if (!archive) return
    state.ml.archive=archive
  }
  await enrichOpenings(bucket,state,now)
}

export async function scan(bucket,clock=Date.now,read=json) {
  const now=clock()
  if (now<RUNS[0].startMs || now>END+GRACE+60*MINUTE) return
  const previous=await bucket.get(DISCOVERY_KEY)
  const state=previous ? await previous.json() : {records:{},arms:{},days:{},retry:{}}
  if (state.asOf>=now) return
  await dailyCheck(state.days,now,read,clock)
  const queue=ALL.filter(j=>j.endMs+MINUTE<=now && !(j.slug in state.records) &&
    (state.retry[j.slug]?.next??0)<=now)
    .sort((a,b)=>(state.retry[a.slug]?.count??0)-(state.retry[b.slug]?.count??0) || b.endMs-a.endMs)
    .slice(0,12)
  // Limit concurrent JSON decoding, especially for full-hour raw books.
  for (let i=0;i<queue.length;i+=2) {
    await Promise.all(queue.slice(i,i+2).map(async job=>{
      const row=await ingest(bucket,job,now).catch(()=>undefined)
      if (row!==undefined) {
        state.records[job.slug]=row
        delete state.retry[job.slug]
      } else {
        const count=(state.retry[job.slug]?.count??0)+1
        state.retry[job.slug]={count,next:now+MINUTE*(Math.min(360,5*2**(count-1))-1)}
      }
    }))
  }
  const rows=Object.values(state.records).filter(Boolean)
  await augment(rows,read)
  // ML is a separate experiment. Transient archive failures cannot block
  // the existing study. Inputs always come from the same raw observation.
  let ready=false
  try {
    await prepareModels(bucket,state,now)
    ready=state.ml.version===ML_VERSION && Array.isArray(state.ml.archive)
  } catch { /* Retry at the next scheduled check. */ }
  const asOf=clock()
  for (const [id,minutes] of FAMILIES) {
    const run=RUNS[minutes===60?1:0]
    advance(state.arms[id]??={},rows,minutes,run.startMs,asOf)
    if (ready) {
      const model=state.ml.models[minutes]??={}
      // The first trial uses just the archive when it is sufficient. A
      // duration with less history must wait for more completed examples.
      const prior=state.ml.archive
      try {
        if (!model.pilot && asOf<SCREEN_END) updateModel(model,prior,minutes,asOf)
        updateModel(model,[...prior,...rows],minutes,asOf)
      } catch {
        // A bad fit must not take down the original strategy study.
        model.failed=true
        continue
      }
      delete model.failed
    }
  }
  state.asOf=asOf
  // An overlapping cron invocation may not overwrite newer locks or rows.
  const onlyIf=previous ? {etagMatches:previous.etag} : new Headers({'If-None-Match':'*'})
  const result=await bucket.put(DISCOVERY_KEY,JSON.stringify(state),{
    onlyIf,httpMetadata:{contentType:'application/json'},
  })
  return Boolean(result)
}

// Only numeric aggregates, fixed identifiers and booleans go to the browser.
function project(p) {
  if (!p) return null
  const number=n=>Number.isFinite(n)?n:null
  return {start:number(p.start),end:number(p.end),expected:number(p.expected),used:number(p.used),
    spot:number(p.spot),scores:p.scores.map(s=>({id:number(s.id),available:s.available===true,
      trades:number(s.trades),wins:number(s.wins),net:number(s.net),stress:number(s.stress),
      drawdown:number(s.drawdown),passes:s.passes===true}))}
}

export async function discoveryReport(bucket) {
  const obj=await bucket.get(DISCOVERY_KEY)
  if (!obj) return {waiting:true}
  const state=await obj.json()
  if (!Number.isSafeInteger(state.asOf)) throw Error('Invalid study')
  const rows=Object.values(state.records).filter(Boolean)
  const arms={}
  for (const [id,minutes] of FAMILIES) {
    const run=RUNS[minutes===60?1:0]
    const arm=reportArm(state.arms[id],rows,minutes,run.startMs,run.startMs+WEEK,state.asOf)
    arms[id]={fit:project(arm.fit),screen:project(arm.screen),forward:project(arm.forward),
      pick:Number.isInteger(arm.pick)?arm.pick:null,lockedAt:Number.isSafeInteger(arm.lockedAt)?arm.lockedAt:null}
  }
  const ml={}
  if (state.ml?.version===ML_VERSION) {
    for (const [id,minutes] of FAMILIES) {
      const end=RUNS[minutes===60?1:0].startMs+WEEK
      if (!state.ml.models?.[minutes]?.failed) {
        ml[id]=modelReport(state.ml,rows,minutes,end,state.asOf)
      }
    }
  }
  return {asOf:state.asOf,end:END,screenEnd:SCREEN_END,names:NAMES,arms,ml,daily:dailyReport(state.days,state.asOf),dailyTrades:dailyTrades(state.days)}
}
