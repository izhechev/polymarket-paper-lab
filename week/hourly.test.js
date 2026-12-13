import {expect, it} from 'vitest'
import {assemble, SEGMENT} from './hourly.js'
import {schedule, createPlan} from './plan.js'
import {scoreWindow} from './score.js'
const startMs = Date.parse('2026-12-12T10:00Z')
const plan=createPlan(startMs-300000,startMs-2700000)
const job=Array.from(schedule(plan))[0]
function example(){
  return Array.from({length:6},(_,i)=>({
    startsAt:new Date(startMs).toISOString(),endsAt:new Date(job.endMs).toISOString(),
    slug:job.slug,segment:i,book:{feeRate:0.01},tokens:{up:'123',down:'456'},
    firstMessageMs:startMs+i*SEGMENT+50,lastMessageMs:startMs+(i+1)*SEGMENT-30,
    trades:[{atMs:i*SEGMENT+1}],health:{status:'ok',feedGapMs:1000,reconnects:0},
    quote:i===0?{size:10}:undefined,exit:i===5?{afterDelay:{}}:undefined
  }))
}
it('preserves directions across segments and scores only the later seller',()=>{
  const parts=example()
  for(const part of parts)part.trades=[]
  parts[0].quoteAtMs=5000
  parts[0].quote={upBid:0.49,downBid:0.50,size:10}
  const buy={atMs:8000,side:'UP',direction:'BUY',size:46,price:0.49}
  const sell={atMs:5*SEGMENT+8000,side:'DOWN',direction:'SELL',size:46,price:0.50}
  parts[0].trades=[buy]
  parts[5].trades=[sell]
  const bids={upBids:[],downBids:[]}
  parts[5].exit={atMs:6*SEGMENT-15000,...bids,afterDelay:bids}
  const window=assemble(job,parts)
  expect(window.trades).toEqual([buy,sell])
  const score=scoreWindow({...window,outcome:'UP'})
  for(const mode of ['base','conservative']){
    expect(score[mode]).toMatchObject({oneSided:1,paired:0,net:-5,holdNet:-5})
  }
})
it('detects a gap across slices even when the separate parts appear healthy',()=>{
  const parts=example()
  expect(assemble(job,parts).health.status).toBe('ok')
  parts[2].lastMessageMs-=5500
  parts[3].firstMessageMs+=4500
  expect(assemble(job,parts).health).toMatchObject({status:'uncertain',sequenceGap:true,feedGapMs:10080})
})
it('refuses missing, mismatched and out-of-range data',()=>{
  const parts=example()
  expect(()=>assemble(job,parts.slice(1))).toThrow()
  parts[1].trades[0].atMs=SEGMENT-1
  expect(()=>assemble(job,parts)).toThrow()
  parts[1].trades=[]
  parts[1].tokens.up='567'
  expect(()=>assemble(job,parts)).toThrow()
})
