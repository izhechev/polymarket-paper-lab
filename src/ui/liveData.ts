import { useCallback, useEffect, useState } from 'react'
import type { ReplayRunKind, Side, WindowResult } from '@/domain/types'

export const markets = ['5m', '15m', '1h'] as const
export type Market = typeof markets[number]
export const minutes = { '5m':5, '15m':15, '1h':60 }
export type Net = {
  net:number; fees:number; paired:number; oneSided:number; noFill:number
  holdNet:number; pairSpread:number; unpairedNet:number
}
type BidResult = Pick<Net, 'net' | 'paired' | 'oneSided' | 'noFill'>
export type TestPeriod = 'earlier' | 'forward'
export type Arm = Record<ReplayRunKind, Net | null> & {
  state:string; asOfMs:number; lastPollMs:number|null; startMs:number; endMs:number
  expected:number; captured:number; scored:number; missed:number; pendingOutcomes:number; excluded:number
  savedReport?:boolean; issue:boolean; baseQueue:number; conservativeQueue:number; quoteSize:number
  snapshots?:Array<{at:number;scored:number;base:number;conservative:number}>
  current:null | {startMs:number; endMs:number; upBid:number|null; downBid:number|null; trades:number|null}
  live:null | {slug:string;phase:string;observedAt:number;quoteAtMs:number;upBid:number|null;downBid:number|null;trades:number|null}
}
export type Row = {
  slug:string; phase:'scored'|'pending'|'excluded'|'missed'; outcome:Side|null
  startMs:number; endMs:number; minutes:number; score:Record<ReplayRunKind,Net>|null
  expiry?:Record<ReplayRunKind,BidResult>
}
export type Data = {
  needsLogin:boolean; arms:Record<Market,Arm|null>; rows:Row[]; incomplete:boolean
  forwardStartMs?:number
  matched:null | (Record<ReplayRunKind,Record<Market,number|null>> & {hours:number})
}
export type Tape = {
  startMs:number; endMs:number; asOfMs:number
  trades:{at:number;side:Side;direction:'BUY'|'SELL'|null;price:number;size:number}[]
}
export type Detail = Record<ReplayRunKind,Pick<WindowResult,'reservedCash'|'entryCost'|'upFilled'|'downFilled'|'pairs'|'net'|'fills'|'exits'|'exitFees'>> & {slug:string}

export function expiryComparison(rows:Row[], mode:ReplayRunKind, expected:number, cutoff:number, selection?:TestPeriod) {
  const scored = rows.filter(row => row.phase === 'scored' && row.score)
  const period = selection ?? (scored.some(row => row.startMs >= cutoff) ? 'forward' : 'earlier')
  const selected = scored.filter(row => (row.startMs >= cutoff) === (period === 'forward'))
  const original:BidResult = {net:0, paired:0, oneSided:0, noFill:0}
  const expiry = {...original}
  let matched = 0
  for (const row of selected) {
    const before = row.score?.[mode]
    const after = row.expiry?.[mode]
    if (!before || !after) continue
    matched++
    for (const key of ['net', 'paired', 'oneSided', 'noFill'] as const) {
      original[key] += before[key]
      expiry[key] += after[key]
    }
  }
  const synced = scored.length === expected
  const complete = synced && matched > 0 && matched === selected.length
  return {period, synced, matched, total:selected.length, totals:complete ? {original, expiry} : null}
}

export function winStats(rows:Row[], mode:ReplayRunKind, expected:number) {
  const settled=rows.flatMap(row=>row.phase==='scored' && row.score ? [{at:row.endMs,...row.score[mode]}] : [])
  if (settled.length!==expected) return null
  const traded=settled.filter(s=>!s.noFill)
  const wins=traded.filter(s=>s.net>1e-9).length
  const losses=traded.filter(s=>s.net< -1e-9).length
  return {points:settled, wins, losses, flat:traded.length-wins-losses, filled:traded.length,
    rate:traded.length ? 100*wins/traded.length : null}
}

// Only use a consecutive, verified prefix for the start of the curve.
// A recorder total is a separate observation, never a made-up trade.
export function reportCurve(rows:Row[], mode:ReplayRunKind, arm:Arm, id:Market) {
  let next=arm.startMs
  let sum=0
  const points:Array<{at:number;net:number;report?:boolean}>=[]
  for(const row of rows) {
    if(row.startMs!==next || row.phase==='pending') break
    next+=minutes[id]*60000
    if(!row.score) continue
    points.push({at:row.endMs,net:row.score[mode].net})
    sum+=row.score[mode].net
  }
  const verified=points.length
  for(const update of arm.snapshots??[]) {
    if(update.scored<=verified || update.at<=(points.at(-1)?.at??arm.startMs)) continue
    points.push({at:update.at,net:update[mode]-sum,report:true})
    sum=update[mode]
  }
  return points
}

export function useRead<T>(url:string, poll=true,intervalMs=30000) {
  const [tick,setTick]=useState(0)
  const [state,setState]=useState<{url:string;data?:T;failed:boolean;busy:boolean}>({url,failed:false,busy:true})
  const refresh=useCallback(()=>setTick(t=>t+1),[])
  useEffect(()=>{
    let active=true
    let controller:AbortController|undefined
    const load=async()=>{
      if(controller || (poll && document.hidden)) return
      controller=new AbortController()
      const timeout=window.setTimeout(()=>controller?.abort(),25000)
      setState(s=>({url,data:s.url===url?s.data:undefined,busy:true,failed:s.url===url && s.failed}))
      try{
        const res=await fetch(url,{signal:controller.signal,cache:'no-store',redirect:'error'})
        if(!res.ok || !res.headers.get('content-type')?.includes('application/json')) throw Error()
        const data=await res.json() as T
        if(active) setState({url,data,busy:false,failed:false})
      }catch{
        if(active) setState(s=>({...s,busy:false,failed:true}))
      }finally{
        clearTimeout(timeout)
        controller=undefined
      }
    }
    void load()
    const timer=poll ? window.setInterval(load,intervalMs) : undefined
    if(poll) document.addEventListener('visibilitychange',load)
    return ()=>{
      active=false
      controller?.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange',load)
    }
  },[url,poll,tick,intervalMs])
  return {...(state.url===url?state:{data:undefined,busy:true,failed:false}),refresh}
}

const vienna=(opts:Intl.DateTimeFormatOptions)=>new Intl.DateTimeFormat('en-GB',{...opts,timeZone:'Europe/Vienna'}).format
export const day=vienna({day:'numeric',month:'short'})
export const clock=vienna({hour:'2-digit',minute:'2-digit'})
export const seconds=vienna({hour:'2-digit',minute:'2-digit',second:'2-digit'})
export const amount=new Intl.NumberFormat('en-US',{maximumFractionDigits:4}).format
export function money(value:number|null|undefined,signed=true){
  if(value==null) return '...'
  const abs=Math.abs(value)
  const sign=value< -1e-9?'−':signed && value>1e-9?'+':''
  return sign+'$'+abs.toFixed(abs>1e-9 && abs<0.005?5:2)
}
export const tone=(n:number)=>n< -1e-9?'loss':n>1e-9?'gain':'flat'
export const cents=(n:number)=>amount(n*100)+'¢'
export const stateLabels:Record<string,string>={scheduled:'Scheduled',recording:'Recording',resolving:'Checking outcomes',done:'Finished','done-with-gaps':'Finished with gaps',stopped:'Stopped',failed:'Failed'}
