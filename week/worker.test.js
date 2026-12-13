import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeWindow } from '../src/domain/test-helpers.ts'
import { Week } from './worker.js'
import { FILL_MODEL, SHORT_START_MS, HOURLY_START_MS } from './active.js'
import { coordinatorId } from './plan.js'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(ctx, env) { this.ctx = ctx; this.env = env }
  },
}))

const first=SHORT_START_MS
beforeEach(()=>{ vi.useFakeTimers(); vi.setSystemTime(first - 2*60_000) })
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers()})

function harness(){
  const db=new DatabaseSync(':memory:')
  const ctx={storage:{
    sql:{exec(q,...args){const rows=db.prepare(q).all(...args); return {toArray:()=>rows}}},
    setAlarm(t){this.timer=t},deleteAlarm(){this.timer=null},
  }}
  const objects=new Map()
  const started=new Set()
  const env={
    CAPTURES:{
      async put(k,text){objects.set(k,JSON.parse(text));return {size:text.length}},
      async get(k){return objects.has(k)?{json:()=>objects.get(k)}:null},
      async head(k){return objects.has(k)?{size:JSON.stringify(objects.get(k)).length}:null},
    },
    WINDOWS:{getByName:slug=>({async sync(job){
      expect(slug).toBe(job.slug)
      if(!started.has(slug)){
        expect(Date.now()).toBeLessThan(job.startMs)
        started.add(slug)
        setTimeout(()=>{
          const window=makeWindow({
            id:slug,slug,startsAt:new Date(job.startMs).toISOString(),endsAt:new Date(job.endMs).toISOString(),
            outcome:null,trades:[{side:'UP',direction:'SELL',size:50,atMs:6101,price:0.49}],
          })
          window.exit.atMs=job.endMs-job.startMs-15_000
          objects.set(job.key,window)
        },job.endMs-Date.now()+250)
      }
      return {phase:'subscribed'}
    }})},
  }
  const restart=()=>new Week(ctx,env)
  const advance=async (app,until)=>{
    while(ctx.storage.timer && ctx.storage.timer<=until){
      await vi.advanceTimersByTimeAsync(ctx.storage.timer-Date.now())
      await app.alarm()
    }
  }
  return {ctx,objects,started,restart,advance,close:()=>db.close()}
}

it('keeps schedule after restart, archives verified results and matches corresponding markets',async()=>{
  const h=harness()
  let app=h.restart()
  const initial=await app.start()
  expect(initial.started).toBe(true)
  expect(initial.status.startMs).toBe(first)
  expect(initial.status.fillModel).toBe(FILL_MODEL)
  expect(initial.status.counts['5m'].scored).toBe(0)
  expect((await app.start()).started).toBe(false)
  const seen=new Set()
  vi.stubGlobal('fetch',async url=>{
    const slug=url.split('/').pop()
    const pending=!seen.has(slug)
    seen.add(slug)
    return Response.json({slug,outcomes:['Up','Down'],outcomePrices:['1','0'],resolutionStatus:pending?'active':'resolved'})
  })
  await h.advance(app,first+6*60_000)
  expect(app.status().counts['5m']).toMatchObject({ended:1,captured:1,scored:0,pendingOutcomes:1})
  app=h.restart()
  await h.advance(app,first+18*60_000)
  const r=app.report()
  expect(r.status.lastError).toBe(null)
  expect(r.total.matched.blocks).toBe(1)
  expect(r.total.matched['5m'].scored).toBe(3)
  expect(r.total.matched['15m'].scored).toBe(1)
  expect(r.missed).toEqual([])
  expect(h.objects.get(r.status.reportKey).total.matched).toEqual(r.total.matched)
  expect(h.objects.get(r.status.prefix+'/windows/btc-updown-5m-'+first/1000+'.json').outcome).toBe(null)
  expect(h.objects.get(r.status.prefix+'/scores/btc-updown-5m-'+first/1000+'.json')).toMatchObject({outcome:'UP',fillModel:FILL_MODEL})
  await app.stop()
  expect(h.ctx.storage.timer).toBe(null)
  expect((await app.start()).started).toBe(false)
  h.close()
})

it('counts skipped initial markets once, ignores future windows, and terminates with gaps',async()=>{
  const h=harness()
  const app=h.restart()
  await app.start()
  vi.setSystemTime(first+7*60_000)
  // Simulate recovery after an outage with no saved files.
  app.env.WINDOWS={getByName:()=>({sync:async()=>({phase:'inactive'})})}
  await app.alarm()
  expect(app.report().missed).toEqual(['btc-updown-5m-'+first/1000])
  expect(app.status().counts['15m'].missed).toBe(0)
  vi.setSystemTime(app.plan.endMs+6*3600000)
  await app.alarm()
  expect(app.status().state).toBe('done-with-gaps')
  expect(h.ctx.storage.timer).toBe(null)
  h.close()
})

it('records 168 real hour slots in six slices each and joins only fully scored peer hours',async()=>{
  const h=harness()
  const app=h.restart()
  app.env.ARM='hourly'
  const start=HOURLY_START_MS
  const slug='btc-updown-1h-'+start/1000
  const parts=new Set()
  const width=600000
  app.env.WINDOWS={getByName:name=>({async sync(job){
    const t=job.startMs+width*job.segment
    expect(name).toBe(job.slug+'-'+job.segment)
    if(!parts.has(name)){
      expect(Date.now()).toBeLessThan(t)
      parts.add(name)
      const part=makeWindow({
        id:job.slug,slug:job.slug,startsAt:new Date(job.startMs).toISOString(),
        endsAt:new Date(job.endMs).toISOString(),outcome:null,
        trades:[{side:'UP',direction:job.segment===0?'BUY':'SELL',size:50,atMs:job.segment*width+6101,price:0.49}]
      })
      part.book.feeRate=0.01
      Object.assign(part,{segment:job.segment,tokens:{up:'12',down:'34'},
        firstMessageMs:t+300,lastMessageMs:t+width-100,firstSubscription:Date.now()})
      if(job.segment!==0){delete part.quote;delete part.quoteAtMs}
      if(job.segment!==5)delete part.exit
      else part.exit.atMs=3585000
      setTimeout(()=>h.objects.set(job.key,part),t+width-Date.now()+2000)
    }
    return {phase:'recording'}
  }})}
  vi.stubGlobal('fetch',async url=>Response.json({slug:url.split('/').pop(),
    outcomes:['Up','Down'],outcomePrices:['0','1'],resolutionStatus:'resolved'}))
  const {status}=await app.start()
  expect(status.startMs).toBe(start)
  expect(status.expected).toEqual({'1h':168})
  expect(app.jobs).toHaveLength(168)
  expect(app.jobs[167].endMs).toEqual(start+7*86400000)
  expect(app.jobs[0].slug).toEqual(slug)
  await h.advance(app,start+63*60000)
  const initial=app.report()
  expect(initial.status.lastError).toBe(null)
  expect(initial.total.raw['1h']).toMatchObject({scored:1,captured:1,ended:1})
  expect(initial.comparison.total.matched.hours).toBe(0)
  expect(initial.comparison.total.expectedHours).toBe(Math.floor((first+7*86400000-start)/3600000))
  const win=h.objects.get(status.prefix+'/windows/'+slug+'.json')
  expect(win.trades).toHaveLength(6)
  expect(win.trades.map(t=>t.direction)).toEqual(['BUY','SELL','SELL','SELL','SELL','SELL'])
  expect(win.exit.atMs).toBe(3585000)
  expect(win.book.feeRate).toBe(0.01)
  for(const minutes of [5,15]){
    for(let i=0;i<60;i+=minutes){
      const startMs=start+i*60000
      const peer='btc-updown-'+minutes+'m-'+startMs/1000
      const score={net:-0.02,holdNet:-0.04,fees:0.003}
      h.objects.set('btc-week/'+first/1000+'/scores/'+peer+'.json',{
        minutes,slug:peer,startMs,fillModel:FILL_MODEL,phase:'scored',score:{base:score,conservative:score}
      })
    }
  }
  await h.advance(app,start+66*60000)
  const r=app.report()
  expect(r.comparison.total.matched.hours).toBe(1)
  expect(r.comparison.total.matched['5m'].base.net).toBe(-0.24)
  expect(r.comparison.total.matched['15m'].base.net).toBe(-0.08)
  expect(r.comparison.total.matched['1h'].base.net).toBe(r.total.raw['1h'].base.net)
  expect(h.objects.get(r.status.reportKey).comparison.total.matched.hours).toBe(1)
  await app.stop()
  h.close()
})

it('isolates resets and archives older coordinators without overwriting their data',async()=>{
  const h=harness()
  const old=h.restart()
  old.savePlan({...(await old.start()).status, prefix:'btc-week/1797066900', fillModel:'price-only'})
  await old.alarm()
  expect(old.status().state).toBe('stopped')
  expect(h.ctx.storage.timer).toBeNull()
  expect(h.objects.get('btc-week/1797066900/report.json').status.fillModel).toBe('price-only')
  expect(h.started.size).toBe(0)
  expect(coordinatorId(false)).not.toBe('week-1')
  expect(coordinatorId(true)).toContain(FILL_MODEL)
  h.close()
})

it('rejects a late first start instead of claiming partial markets',async()=>{
  const h=harness()
  vi.setSystemTime(first+1)
  await expect(h.restart().start()).rejects.toThrow('pre-subscription')
  expect(h.restart().status().state).toBe('idle')
  h.close()
})
