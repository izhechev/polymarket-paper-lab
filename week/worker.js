import { DurableObject } from 'cloudflare:workers'
import { record, probe } from './feed.js'
import { FILL_MODEL, SHORT_START_MS, HOURLY_START_MS } from './active.js'
import { coordinatorId, createPlan, schedule, reportState, MINUTE, LEAD } from './plan.js'
import { scoreWindow, summarize } from './score.js'
import { outcomeFromGammaMarket, parseGammaArray } from './outcome.js'
import { SEGMENT, syncSegments, finishHour, hourlyReport, needsPeers, loadPeers } from './hourly.js'

const json = (body,status=200) => Response.json(body,{status,headers:{'cache-control':'private, no-store'}})
const message = e => String(e?.message || e).slice(0,320)
const sleep = n => new Promise(resolve=>setTimeout(resolve,n))
const stamp = t => new Date(t).toISOString()
const headers = {httpMetadata:{contentType:'application/json'}}
const put = (bucket,key,value) => bucket.put(key,JSON.stringify(value),headers)
const endpoint = slug => 'https://gamma-api.polymarket.com/markets/slug/'+encodeURIComponent(slug)
const TICK = 30_000

// MarketWindow owns just one subscription. Alarm handlers never wait for the
// market to close. The coordinator refreshes a live subscription every tick.
export class MarketWindow extends DurableObject {
  async sync(job) {
    if (this.task) {
      this.ctx.waitUntil(this.task)
      return this.progress
    }
    if(this.progress?.phase==='saved') return this.progress
    if(Date.now()>=job.startMs+(job.segment??0)*SEGMENT) return this.progress ?? {phase:'inactive'}
    this.progress = {phase:'connecting'}
    this.task = this.capture(job).catch(e=>{
      this.progress={phase:'error',error:message(e)}
    }).finally(()=>{ this.task = null })
    this.ctx.waitUntil(this.task)
    return this.progress
  }

  async capture(job) {
    const w=await record({...job,onProgress:s=>{this.progress={...this.progress,error:null,...s}}})
    if(w.slug!==job.slug||w.segment!==job.segment||Date.parse(w.startsAt)!==job.startMs||Date.parse(w.endsAt)!==job.endMs)
      throw Error('Capture schedule mismatch')
    this.progress={phase:'uploading',trades:w.trades.length}
    const raw=JSON.stringify(w)
    for(let i=0;i<4;i++){
      try {
        const receipt=await this.env.CAPTURES.put(job.key,raw,{...headers,customMetadata:{health:w.health.status}})
        if (!receipt || !receipt.size) throw Error('Empty R2 write')
        this.progress={phase:'saved',trades:w.trades.length,bytes:receipt.size,health:w.health.status}
        return
      }catch(e){if(i===3)throw e;await sleep(1000*2**i)}
    }
  }
}

async function settle(env,row) {
  const {slug,key} = row
  const res=await fetch(endpoint(slug), {signal:AbortSignal.timeout(7000),cache:'no-store'})
  if(!res.ok) throw Error('Gamma returned '+res.status)
  const market=await res.json()
  const prices=parseGammaArray(market.outcomePrices)
  if(prices?.length!==2||!prices.every(p=>p==='0'||p==='1'||p===0||p===1))throw Error('Pending terminal prices')
  const {outcome,reason}=outcomeFromGammaMarket(market,slug)
  if(!outcome) throw Error(reason)
  const obj=await env.CAPTURES.get(key)
  if(!obj) throw Error('Missing capture in R2')
  const win=await obj.json()
  if(win.slug!==slug || Date.parse(win.startsAt)!==row.startMs || Date.parse(win.endsAt)!==row.endMs)
    throw Error('Mismatched market')
  const score=scoreWindow({...win,outcome})
  const result={...row,fillModel:FILL_MODEL,phase:score?'scored':'excluded',outcome,score,reason,
    resolvedAt:stamp(Date.now()),lastError:null}
  await put(env.CAPTURES,key.replace('/windows/','/scores/'),result)
  return result
}

export class Week extends DurableObject {
  constructor(ctx,env) {
    super(ctx,env)
    this.sql=ctx.storage.sql
    this.sql.exec('CREATE TABLE IF NOT EXISTS meta (id INTEGER PRIMARY KEY, body TEXT NOT NULL)')
    this.sql.exec('CREATE TABLE IF NOT EXISTS windows (slug TEXT PRIMARY KEY, body TEXT NOT NULL)')
    this.rows = new Map(this.sql.exec('SELECT slug,body FROM windows').toArray().map(r=>[r.slug,JSON.parse(r.body)]))
    const row=this.sql.exec('SELECT body FROM meta WHERE id=1').toArray()[0]
    this.plan = row ? JSON.parse(row.body) : null
    if(this.plan)this.jobs=Array.from(schedule(this.plan))
  }
  savePlan(plan){
    this.sql.exec('INSERT OR REPLACE INTO meta VALUES (1,?)',JSON.stringify(plan))
    this.plan=plan
  }
  save(row){
    this.sql.exec('INSERT OR REPLACE INTO windows VALUES (?,?)',row.slug,JSON.stringify(row))
    this.rows.set(row.slug,row)
  }
  async start(){
    if(this.plan)return {started:false,status:this.status()}
    const hourly = this.env.ARM==='hourly'
    const plan=createPlan(Date.now(),hourly ? SHORT_START_MS : null,hourly ? HOURLY_START_MS : SHORT_START_MS)
    this.jobs=Array.from(schedule(plan))
    this.savePlan(plan)
    await this.ctx.storage.setAlarm(Date.now()+1000)
    return {started:true,status:this.status()}
  }
  async stop(){
    if(!this.plan)return {state:'idle'}
    if(!this.plan.finishedAt)this.savePlan({...this.plan,state:'stopped',finishedAt:stamp(Date.now())})
    await this.ctx.storage.deleteAlarm()
    await this.exportReport()
    return this.status()
  }
  status(){
    if(!this.plan)return {state:'idle'}
    const rows=[...this.rows.values()]
    const plan=this.plan
    return {...plan,start:stamp(plan.startMs),end:stamp(plan.endMs),
      counts:reportState(plan,rows,Date.now()),
      live:rows.filter(r=>!r.captured&&r.phase!=='missed').map(({slug,phase,detail,lastError})=>({slug,phase,detail,lastError})),
      issues:rows.filter(r=>r.phase==='missed'||r.phase==='excluded'||r.lastError).slice(-5)
         .map(r=>({slug:r.slug,phase:r.phase,reason:r.lastError??r.health})),
      reportKey:plan.prefix+'/report.json'}
  }
  report(){
    if(!this.plan)return {state:'idle'}
    const all=[...this.rows.values()]
    return {status:this.status(),
      missed:all.filter(r=>r.phase==='missed').map(r=>r.slug),
      pending:all.filter(r=>r.phase==='pending').map(r=>r.slug),
      excluded:all.filter(r=>r.phase==='excluded').map(r=>r.slug),
      ...(this.plan.expected['1h']?hourlyReport(all,this.plan,Date.now()):
        summarize(all.filter(r=>r.captured),this.plan.startMs,Date.now()))}
  }
  async exportReport(){
    await put(this.env.CAPTURES,this.plan.prefix+'/report.json',this.report())
  }
  async step(job) {
    const now=Date.now()
    const old=this.rows.get(job.slug)
    if(old?.captured||old?.phase==='missed')return
    const row={...job,captured:false,phase:'starting',...old}
    try {
      if(now>=job.endMs){
        let obj=await this.env.CAPTURES.head(job.key)
        if(!obj&&job.minutes===60&&now>=job.endMs+2000)
          obj=await finishHour(this.env,job)
        if(obj){
          this.save({...row,phase:'pending',captured:true,bytes:obj.size,health:obj.customMetadata?.health,
            next:job.endMs+90_000,tries:0,lastError:null})
          return
        }
        if(now>job.endMs+90_000){
          this.save({...row,phase:'missed',lastError:row.lastError||'No per-window upload by deadline'})
          return
        }
      }
      const detail=job.minutes===60?await syncSegments(this.env,job,now):
        await this.env.WINDOWS.getByName(job.slug).sync(job)
      this.save({...row,phase:detail.phase,detail,lastError:detail.error??(detail.phase==='inactive'?row.lastError:null)})
    }catch(e){
      this.save({...row,phase:now>job.endMs+150_000?'missed':'retrying',lastError:message(e)})
    }
  }
  async resolve(row){
    try{
      this.save(await settle(this.env,row))
    }catch(e){
      const tries=row.tries+1
      const next=Date.now()+Math.min(30*MINUTE,TICK*2**Math.min(tries,6))
      this.save({...row,tries,next,lastError:message(e)})
    }
  }
  async alarm(){
    if(!this.plan||this.plan.finishedAt)return
    // A previous coordinator can still receive an alarm after a deployment.
    // Archive its totals without ever rescoring its outstanding markets.
    if(this.plan.fillModel!==FILL_MODEL || this.plan.startMs!==(this.env.ARM==='hourly'?HOURLY_START_MS:SHORT_START_MS)){
      await this.stop()
      return
    }
    const now=Date.now()
    // Set the next alarm first. A restart during an RPC cannot orphan the run.
    await this.ctx.storage.setAlarm(now+TICK)
    try{
      const jobs=this.jobs.filter(j=>j.startMs<=now+LEAD&&!this.rows.get(j.slug)?.captured&&
        this.rows.get(j.slug)?.phase!=='missed')
      jobs.sort((a,b)=>b.startMs-a.startMs)
      await Promise.all(jobs.slice(0,8).map(j=>this.step(j)))
      const todo=[...this.rows.values()].filter(r=>r.phase==='pending'&&r.next<=now)
        .sort((a,b)=>a.next-b.next)
      await Promise.all(todo.slice(0,3).map(row=>this.resolve(row)))
      if(this.plan.finishedAt)return
      const peerJob=[...this.rows.values()].find(r=>needsPeers(this.plan,r)&&(r.nextPeers??0)<=now)
      if(peerJob){
        try{this.save(await loadPeers(this.env.CAPTURES,this.plan,peerJob,now))}
        catch(e){this.save({...peerJob,peerError:message(e),nextPeers:now+5*MINUTE})}
      }
      if(this.plan.finishedAt)return
      const all=[...this.rows.values()]
      const finished=now>=this.plan.endMs && (
        (all.length===this.jobs.length&&all.every(r=>['missed','excluded','scored'].includes(r.phase)&&!needsPeers(this.plan,r)))||
        now>=this.plan.endMs+6*60*MINUTE)
      const state=finished?(all.length===this.jobs.length&&all.every(r=>r.phase==='scored')?'done':'done-with-gaps')
        :now>=this.plan.endMs?'resolving':now>=this.plan.startMs?'recording':'scheduled'
      this.savePlan({...this.plan,state,lastPollAt:stamp(now),lastError:null})
      if(finished||!this.plan.lastExport||now-this.plan.lastExport>=5*MINUTE||todo.length||peerJob){
        await this.exportReport()
        if(this.plan.finishedAt)return
        this.savePlan({...this.plan,lastExport:now,...(finished?{finishedAt:stamp(now)}:{})})
      }
      if(finished)await this.ctx.storage.deleteAlarm()
    }catch(e){
      const err={...this.plan,lastError:message(e),lastPollAt:stamp(now)}
      if(now>this.plan.endMs+7*60*MINUTE){
        err.state='failed';err.finishedAt=stamp(now)
        await this.ctx.storage.deleteAlarm()
      }
      this.savePlan(err)
    }
  }
}

function authorized(req,secret) {
  if(!secret || secret.length<32)return false
  const encode = s=>new TextEncoder().encode(s)
  const got=encode(req.headers.get('authorization')??'')
  const want=encode('Bearer '+secret)
  return got.length===want.length && crypto.subtle.timingSafeEqual(got,want)
}
export default {
  async fetch(req,env){
    if(!authorized(req,env.WEEK_SECRET))return json({error:'unauthorized'},401)
    const p=new URL(req.url).pathname
    const stub=env.WEEK.getByName(coordinatorId(env.ARM==='hourly'))
    try{
      if(req.method==='GET'&&p==='/status')return json(await stub.status())
      if(req.method==='GET'&&p==='/report')return json(await stub.report())
      if(req.method==='POST'&&p==='/probe'){
        return json(await Promise.all((env.ARM==='hourly'?[60]:[5,15]).map(async minutes=>{
          try{return await probe(minutes)}catch(e){return {minutes,ok:false,error:message(e)}}
        })))
      }
      if(req.method==='POST'&&p==='/start'){
        const result=await stub.start()
        return json(result,result.started?202:409)
      }
      if(req.method==='POST'&&p==='/stop')return json(await stub.stop())
      return json({error:'not found'},404)
    }catch(e){return json({error:message(e)},500)}
  }
}
