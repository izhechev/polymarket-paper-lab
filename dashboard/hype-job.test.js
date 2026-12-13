import { beforeEach, describe, it, expect, vi } from 'vitest'
import { compareHype } from '../src/ui/hypeData'
import { HYPE_KEY, scanHype, hypeReport } from './hype-job.js'
import { opening, resolve } from './hype-feed.js'
import { END } from './discovery.js'

const t=Date.parse('2026-12-12T23:00:00Z')
const minute=60000
vi.mock('./hype-feed.js',()=>({
  BETA:0.77678, THRESHOLD:0.05, opening:vi.fn(), resolve:vi.fn(),
}))

const pick=at=>({hype:-0.1,btc:-0.4,adjusted:0.210712,observed:at+5*minute,
  reason:null,side:'UP',plain:'DOWN',up:[4.975,4.87501],down:[4.1,4.001],
  inputs:{hype:[100,99.9],btc:[100,99.6],readAt:at+5*minute},privateNote:'do not expose', token:'do not expose'})
function storage() {
  let body=null, rev=0
  return {
    get:vi.fn(async key=>{
      expect(key).toBe(HYPE_KEY)
      const snapshot=body
      return snapshot?{etag:String(rev),json:async()=>JSON.parse(snapshot)}:null
    }),
    put:vi.fn(async (key,value,{onlyIf})=>{
      expect(key).toBe(HYPE_KEY)
      if(!body) expect(onlyIf.get('If-None-Match')).toBe('*')
      if(body && onlyIf.etagMatches!==String(rev)) return null
      body=value
      rev++
      return {etag:String(rev)}
    }),
  }
}
beforeEach(()=>{
  vi.resetAllMocks()
  opening.mockImplementation(async at=>pick(at))
  resolve.mockResolvedValue(null)
})

describe('independent forward HYPE market study',()=>{
  it('only records at the fixed time and scores both choices on identical settled markets',async()=>{
    const db=storage()
    const run=minutes=>scanHype(db,()=>t+minutes*minute)
    expect(await run(-1)).toBe(false)
    expect(await run(0)).toBe(true)
    await run(4)
    expect(opening).not.toHaveBeenCalled()
    await run(5)
    expect(await run(5)).toBe(false)
    await run(6)
    expect(opening).toHaveBeenCalledTimes(1)
    expect(resolve).not.toHaveBeenCalled()
    await run(15)
    expect(resolve).toHaveBeenCalledTimes(1)
    const pending=await hypeReport(db)
    expect(pending.rows[0]).toMatchObject({at:t,signal:{cost:5.025,net:null},plain:{cost:5.9,net:null}})
    expect(compareHype(pending.rows)).toMatchObject({settled:0,pending:1,signal:{net:null}})
    expect(JSON.stringify(pending)).not.toMatch(/do not expose|token|privateNote|inputs|readAt/)
    resolve.mockResolvedValue('UP')
    await run(20)
    const publicRows=(await hypeReport(db)).rows
    expect(publicRows).toHaveLength(2)
    expect(publicRows[0]).toMatchObject({
      outcome:'UP',signal:{side:'UP',net:4.975,stress:4.87501},plain:{side:'DOWN',net:-5.9,stress:-5.999},
    })
    expect(compareHype(publicRows)).toMatchObject({
      settled:1,pending:1,changed:1,changedWins:1,signal:{wins:1,net:4.975},plain:{wins:0,net:-5.9},
    })
    resolve.mockResolvedValue('DOWN')
    await run(30)
    expect((await hypeReport(db)).rows[0]).toEqual(publicRows[0])
    expect(compareHype((await hypeReport(db)).rows)).toMatchObject({settled:2,pending:0,changedWins:1})
  })

  it('keeps missed openings, skips and delayed results separate, never backfills',async()=>{
    const db=storage()
    await scanHype(db,()=>t+8*minute)
    expect((await hypeReport(db)).start).toBe(t+15*minute)
    opening.mockResolvedValueOnce({...pick(t),reason:'weak'})
    await scanHype(db,()=>t+35*minute)
    await scanHype(db,()=>t+47*minute)
    expect(opening).toHaveBeenCalledTimes(1)
    expect(resolve).not.toHaveBeenCalled()
    const {rows}=await hypeReport(db)
    expect(rows.map(r=>r.reason)).toEqual(['missed','weak'])
    expect(rows[1]).not.toHaveProperty('signal')
    expect(compareHype(rows)).toMatchObject({settled:0,skipped:2,missed:1})
  })

  it('prevents overlapping jobs from replacing the first observation',async()=>{
    const db=storage()
    const run=()=>scanHype(db,()=>t+5*minute)
    expect((await Promise.all([run(),run()])).sort()).toEqual([false,true])
    expect((await hypeReport(db)).rows).toHaveLength(1)
  })

  it('rejects late fills even if a response was delayed in transit',async()=>{
    const db=storage()
    let now=t+5*minute
    opening.mockImplementationOnce(async at=>{now+=2*minute;return pick(at)})
    await scanHype(db,()=>now)
    expect((await hypeReport(db)).rows[0].reason).toBe('late')
  })

  it('limits settlement retries, keeps data from the final slot, and stops on schedule',async()=>{
    const db=storage()
    const run=at=>scanHype(db,()=>at)
    resolve.mockRejectedValue(new Error('Offline'))
    for(let i=0;i<5;i++) await run(END-(5-i)*15*minute+5*minute)
    resolve.mockClear()
    await run(END)
    expect(resolve.mock.calls.length).toBeLessThanOrEqual(3)
    expect(compareHype((await hypeReport(db)).rows)).toMatchObject({pending:5,settled:0})
    resolve.mockResolvedValue('DOWN')
    await run(END+65*minute)
    await run(END+70*minute)
    expect(compareHype((await hypeReport(db)).rows)).toMatchObject({pending:0,settled:5,plain:{wins:5}})
    await run(END+6*60*minute)
    expect(await run(END+6*60*minute+1)).toBe(false)
    expect(opening).toHaveBeenCalledTimes(5)
  })
})

it('retains the first skipped observation and stores only ledger fields after a feed recovery',async()=>{
  const db=storage()
  const previous={version:1,start:t,checked:t+5*minute,rows:{[t]:{reason:'spot'}},transient:'test'}
  await db.put(HYPE_KEY,JSON.stringify(previous),{onlyIf:new Headers({'If-None-Match':'*'})})
  await scanHype(db,()=>t+20*minute)
  const saved=await (await db.get(HYPE_KEY)).json()
  expect(Object.keys(saved).sort()).toEqual(['checked','rows','start','version'])
  const {rows}=await hypeReport(db)
  expect(rows).toHaveLength(2)
  expect(rows[0]).toMatchObject({at:t,reason:'spot'})
  expect(rows[1]).toMatchObject({at:t+15*minute,reason:null,signal:{side:'UP',net:null}})
  expect(opening).toHaveBeenCalledTimes(1)
})
