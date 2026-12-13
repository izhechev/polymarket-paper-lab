import { FILL_MODEL, HOURLY_START_MS, SHORT_START_MS } from '../week/active.js'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { identify, detailFor, projectArm, snapshot } from './data.mjs'
import { reportCurve, winStats } from '../src/ui/liveData.ts'
import { makeWindow } from '../src/domain/test-helpers.ts'
import { scoreWindow } from '../week/score.js'
import { createPlan, WEEK, reportState } from '../week/plan.js'
import { hourlyReport } from '../week/hourly.js'

const t=SHORT_START_MS
const step=300000
const slug='btc-updown-5m-'+t/1000
const window=makeWindow({
  slug,startsAt:new Date(t).toISOString(),endsAt:new Date(t+step).toISOString(),
  trades:[{side:'UP',direction:'SELL',price:.49,size:28,atMs:6000},{side:'DOWN',direction:'SELL',price:.49,size:23,atMs:7000}],
})
const score=scoreWindow(window)
const row={slug,fillModel:FILL_MODEL,phase:'scored',score,startMs:t,endMs:t+step,outcome:window.outcome}
const bucket={get:async k=>({json:async()=> k.includes('/scores/') ? {...row,private:'PRIVATE'} : {...window,outcome:null}})}

describe('live paper data',()=>{
  beforeEach(()=>{ vi.useFakeTimers(); vi.setSystemTime(t+step) })
  afterEach(()=>{ vi.useRealTimers() })
  it('only accepts closed BTC windows in their real schedules',()=>{
    expect(identify(slug,t+step)).toMatchObject({startMs:t,endMs:t+step})
    for(const bad of [slug+'?',slug+'/../../', 'btc-updown-1h-'+(HOURLY_START_MS-3600000)/1000, 'btc-updown-5m-'+(t-step)/1000,
      'btc-updown-5m-'+(t+WEEK)/1000,'btc-updown-5m-'+(t+1)/1000]) expect(identify(bad,t+WEEK+step)).toBeNull()
    expect(identify(slug,t+step-1)).toBeNull()
  })
  it('replays official outcomes under both fill assumptions without leaking raw data',async()=>{
    const result=await detailFor(bucket,slug)
    expect(result.base.net).toBeCloseTo(score.base.net)
    expect(result.base.fills).toHaveLength(2)
    expect(result.conservative.fills).toEqual([])
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|trades|tokens|reconnects|lastError/)
  })
  it('refuses mismatched scores and unknown winners',async()=>{
    for(const patch of [{fillModel:undefined},{fillModel:'old'},{outcome:null},{phase:'pending'},{score:null},{startMs:0},{slug:'other'}]){
      const fake={get:async k=>k.includes('/scores/')?{json:()=>({...row,...patch})}:bucket.get(k)}
      expect(await detailFor(fake,slug)).toBeNull()
    }
  })
  it('counts wins per filled market, separating no fills, flat results and missing records',()=>{
    const entry=(net,noFill=0)=>({...row,score:{base:{net,noFill}}})
    const rows=[entry(1),entry(0),entry(-5),entry(0,1),{phase:'pending',score:null},{phase:'excluded',score:null}]
    const stats=winStats(rows,'base',4)
    expect(stats).toMatchObject({wins:1,losses:1,flat:1,filled:3})
    expect(stats.rate).toBeCloseTo(100/3)
    expect(winStats(rows,'base',5)).toBeNull()
    expect(winStats([row],'conservative',1).rate).toBeNull()
  })
  it('uses only the verified prefix and real report totals for an incomplete curve',()=>{
    const gap={...row,startMs:t+2*step,endMs:t+3*step}
    const arm={startMs:t,snapshots:[{at:t+4*step,base:0.73,scored:3},{at:t+6*step,base:-1.55,scored:4}]}
    const curve=reportCurve([row,gap],'base',arm,'5m')
    expect(curve.map(p=>p.at)).toEqual([t+step,t+4*step,t+6*step])
    expect(curve.filter(p=>p.report)).toHaveLength(2)
    expect(curve.reduce((sum,p)=>sum+p.net,0)).toBeCloseTo(-1.55)
  })
  it('keeps scheduled hourly data separate when the short recorder is unavailable',async()=>{
    const plan=createPlan(HOURLY_START_MS-200000,t)
    const hourly={...hourlyReport([],plan,t),status:{...plan,live:[],counts:reportState(plan,[],t),lastError:'PRIVATE'},
       pending:[],missed:[],excluded:[]}
    expect(projectArm(hourly,'5m')).toBeNull()
    const result=await snapshot({get:async()=>null},async source=>{
      if(source.name==='week') throw Error('PRIVATE')
      return hourly
    })
    expect(result.arms['1h']).toMatchObject({state:'scheduled',base:null,scored:0,expected:168})
    expect(result.arms['5m']).toBeNull()
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|\/scores|btc-hourly\//)
  })
})
