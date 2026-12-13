import { FILL_MODEL } from './active.js'
import { MINUTE, LEAD, WEEK } from './plan.js'
import { matchedHours } from './compare.mjs'
import { aggregate } from './score.js'

export const SEGMENT = 10 * MINUTE
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const partKey = (job,i) => job.key.replace('/windows/','/segments/').replace('.json','/'+i+'.json')

// Each independent recorder subscribes ahead of time. Only trades whose
// exchange timestamp falls inside its half-open segment are stored.
export async function syncSegments(env,job,now){
  const active=[]
  for(let i=0;i<6;i++){
    const start=job.startMs+i*SEGMENT
    if(now<start-LEAD || now>=start+SEGMENT)continue
    const stub=env.WINDOWS.getByName(job.slug+'-'+i)
    active.push(stub.sync({...job,key:partKey(job,i),segment:i}).then(detail=>({segment:i,...detail})))
  }
  const segments=await Promise.all(active)
  return {phase:segments[0]?.phase??'assembling',segments,error:segments.find(d=>d.error)?.error??null}
}

export function assemble(job,parts){
  if(parts.length!==6 || parts.some(p=>!p)) throw Error('Incomplete hour')
  const first=parts[0],last=parts[5],trades=[],problems=[]
  let gap=0,previous=job.startMs,reconnects=0
  for(const [i,w] of parts.entries()){
    if(w.segment!==i||w.slug!==job.slug||Date.parse(w.startsAt)!==job.startMs||
       Date.parse(w.endsAt)!==job.endMs||!w.tokens?.up||!w.tokens.down||
       w.tokens.up!==first.tokens.up||w.tokens.down!==first.tokens.down)throw Error('Mismatched hourly segment '+i)
    if(w.book.feeRate!==first.book.feeRate) problems.push('Fee changed during the hour')
    if(w.health.status!=='ok') problems.push('Segment '+i+' '+w.health.note)
    reconnects+=w.health.reconnects
    gap=Math.max(gap,w.health.feedGapMs)
    if(Number.isFinite(w.firstMessageMs)&&Number.isFinite(w.lastMessageMs)){
      gap=Math.max(gap,w.firstMessageMs-previous)
      previous=w.lastMessageMs
    }else problems.push('No feed messages for segment '+i)
    for(const trade of w.trades){
      if(!Number.isFinite(trade.atMs)||trade.atMs<i*SEGMENT||trade.atMs>=(i+1)*SEGMENT)
        throw Error('Trade outside segment '+i)
      trades.push(trade)
    }
  }
  gap=Math.max(gap,job.endMs-previous)
  if(gap>10000)problems.push('Market feed gap over 10s')
  if(!trades.length)problems.push('No trades')
  if(!first.quote||!last.exit?.afterDelay)problems.push('Missing quote or exit')
  return {
    id:job.slug,slug:job.slug,startsAt:first.startsAt,endsAt:first.endsAt,
    outcome:null,book:first.book,tokens:first.tokens,quoteAtMs:first.quoteAtMs,
    quote:first.quote,quoteDepth:first.quoteDepth,trades,exit:last.exit,
    health:{status:problems.length?'uncertain':'ok',reconnects,sequenceGap:gap>10000,feedGapMs:gap,note:problems.join('; ')},
    samples:{...first.samples,...last.samples},
    subscriptions:parts.map(p=>p.firstSubscription),
  }
}

export async function finishHour(env,job){
  const parts=await Promise.all(Array.from({length:6},async(_,i)=>{
    const part=await env.CAPTURES.get(partKey(job,i))
    return part?part.json():null
  }))
  if(parts.some(p=>!p))return null
  const w=assemble(job,parts)
  return env.CAPTURES.put(job.key,JSON.stringify(w),{
    httpMetadata:{contentType:'application/json'},customMetadata:{health:w.health.status}
  })
}

// Read only completed scores written by the original short-duration Worker.
// Hold pending hours out of the three-way comparison, retry missing files.
export function needsPeers(plan,row){
  return row.minutes===60 && row.phase==='scored' && row.endMs<=plan.shortStartMs+WEEK &&
    !row.peersComplete
}

export async function loadPeers(bucket,plan,row,now){
  const prefix='btc-week/'+plan.shortStartMs/1000+'/scores/'
  const peers=new Map((row.peers??[]).map(r=>[r.slug,r]))
  const missing=[]
  for (const minutes of [5,15]){
    for (let t=row.startMs;t<row.endMs;t+=minutes*MINUTE){
      const slug='btc-updown-'+minutes+'m-'+t/1000
      if(!peers.has(slug))missing.push({slug,minutes,startMs:t})
    }
  }
  for(let i=0;i<missing.length;i+=4){
    await Promise.all(missing.slice(i,i+4).map(async expected=>{
      const obj=await bucket.get(prefix+expected.slug+'.json')
      if(!obj)return
      const record=await obj.json()
      if(record.fillModel!==FILL_MODEL||record.slug!==expected.slug||record.startMs!==expected.startMs||record.minutes!==expected.minutes)
        throw Error('Unexpected short market in R2')
      if(record.phase==='excluded'||(record.phase==='scored'&&record.score))
        peers.set(expected.slug,{...expected,score:record.score})
    }))
  }
  const attempts=(row.peerAttempts??0)+1
  return {...row,peers:[...peers.values()],peersComplete:peers.size===16,peerError:null,
    peerAttempts:attempts,nextPeers:now+MINUTE*Math.min(360,2**Math.min(attempts,9))}
}

export function hourlyReport(rows,plan,now){
  const period=(startMs,endMs)=>{
    const data=rows.filter(r=>r.minutes===60&&r.captured&&r.startMs>=startMs&&r.endMs<=Math.min(endMs,now))
    const ended=Math.max(0,Math.floor((Math.min(now,endMs)-startMs)/HOUR))
    return {startMs,endMs,raw:{'1h':{expected:(endMs-startMs)/HOUR,ended,captured:data.length,
      ...aggregate(data.filter(r=>r.score).map(r=>r.score))}}}
  }
  const {startMs,endMs,shortStartMs}=plan
  return {startMs,endMs,asOfMs:now,total:period(startMs,endMs),
    days:Array.from({length:7},(_,i)=>period(startMs+i*DAY,startMs+(i+1)*DAY)),
    waitingForShortScores:rows.filter(r=>needsPeers(plan,r)).map(r=>({slug:r.slug,received:r.peers?.length??0,error:r.peerError??null})),
    comparison:matchedHours(rows.flatMap(r=>[r,...(r.peers??[])]),
      Math.max(startMs,shortStartMs),Math.min(endMs,shortStartMs+WEEK),now)}
}
