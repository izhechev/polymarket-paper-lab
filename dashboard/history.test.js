import { FILL_MODEL, HOURLY_START_MS, SHORT_START_MS } from '../week/active.js'
import { expect, it } from 'vitest'
import { readHistory } from './history.js'
import { createPlan, reportState, schedule } from '../week/plan.js'
import { scoreWindow, summarize } from '../week/score.js'
import { hourlyReport } from '../week/hourly.js'
import { makeWindow } from '../src/domain/test-helpers.ts'

const short = createPlan(SHORT_START_MS - 200000)
const long = createPlan(HOURLY_START_MS - 200000, short.startMs)

function recording(job) {
  const book = { timestamp: String(job.startMs + 5020) }
  return makeWindow({
    slug: job.slug, startsAt: new Date(job.startMs).toISOString(),
    endsAt: new Date(job.endMs).toISOString(), outcome: null,
    samples: { quote: { receivedMs: 5040, up: book, down: book } },
    trades: [{ direction: 'SELL', side: 'UP', price: 0.49, size: 50, atMs: 20000 }],
  })
}

function record(job, phase = 'scored') {
  return { ...job, fillModel:FILL_MODEL, phase, captured: phase !== 'missed', outcome: 'DOWN',
    score: phase === 'scored' ? scoreWindow({ ...recording(job), outcome: 'DOWN' }) : null,
    privateDetail: 'must not escape' }
}

function report(plan, all, time) {
  const captured = all.filter(x => x.captured)
  const select = phase => all.filter(x => x.phase === phase).map(x => x.slug)
  return {
    status: { ...plan, counts: reportState(plan, all, time), live: [] },
    excluded: select('excluded'), missed: select('missed'), pending: select('pending'),
    ...(plan.expected['1h'] ? hourlyReport(captured, plan, time) : summarize(captured, plan.startMs, time))
  }
}

function fixture(elapsed = 3600000) {
  const now = short.startMs + elapsed
  const windows = plan => [...schedule(plan)].filter(w => w.endMs <= now).map(w => record(w))
  const a = windows(short), b = windows(long)
  const reports = () => [report(short, a, now), report(long, b, now)]
  const store = new Map()
  const calls = []
  const bucket = {
    async get(k) {
      calls.push(k)
      if (!store.has(k)) return null
      return { json: async () => structuredClone(store.get(k)) }
    },
    async put(k, content) {
      expect(k.startsWith('dashboard/')).toBe(true)
      calls.push(k)
      store.set(k, JSON.parse(content))
    },
  }
  const key = row => row.key.replace('/windows/', '/scores/')
  const save = row => {
    store.set(key(row), row)
    store.set(row.key, recording(row))
  }
  a.forEach(save)
  b.forEach(save)
  return { now, a, b, reports, store, bucket, calls, key, save }
}

it('reads each closed window once, strips internal fields, reuses the index and sorts by close', async () => {
  const f = fixture(2 * 3600000)
  const first = await readHistory(f.bucket, f.reports())
  expect(first.rows.filter(row => row.expiry)).toHaveLength(12)
  const second = await readHistory(f.bucket, f.reports())
  expect(second.rows.filter(row => row.expiry)).toHaveLength(24)
  const result = await readHistory(f.bucket, f.reports())
  expect(result.rows.every(row => row.expiry?.base.noFill === 1)).toBe(true)
  expect(f.calls.filter(k => k.includes('/windows/'))).toHaveLength(result.rows.length)
  expect(result.incomplete).toBe(false)
  expect(result.rows).toHaveLength(f.a.length+f.b.length)
  expect(result.rows.filter(r => r.minutes === 60)).toHaveLength(f.b.length)
  expect(result.rows.map(r => r.endMs)).toEqual(result.rows.map(r => r.endMs).sort((a,b) => a-b))
  expect(JSON.stringify(result)).not.toContain('privateDetail')
  expect(JSON.stringify(result)).not.toContain('/windows/')
  f.calls.length = 0
  expect(await readHistory(f.bucket, f.reports())).toEqual(result)
  expect(f.calls).toHaveLength(1)
})

it('deduplicates pending, missed and excluded without scoring them, then indexes a newly resolved window', async () => {
  const f = fixture(900000)
  const resolved = f.a[0]
  for (const [i, phase] of ['pending', 'excluded', 'missed'].entries()) {
    f.a[i] = record(f.a[i], phase)
    f.save(f.a[i])
  }
  const reports = f.reports()
  reports[0].pending.push(resolved.slug)
  const first = await readHistory(f.bucket, reports)
  expect(first.incomplete).toBe(false)
  expect(first.rows).toHaveLength(4)
  expect(first.rows.filter(r => r.score === null)).toHaveLength(3)
  expect(first.rows.find(r => r.phase === 'pending').outcome).toBeNull()
  expect(first.rows.find(r => r.phase === 'excluded').outcome).toBe('DOWN')
  f.a[0] = resolved
  f.save(resolved)
  f.calls.length = 0
  const next = await readHistory(f.bucket, f.reports())
  expect(next.incomplete).toBe(false)
  expect(next.rows[0].phase).toBe('scored')
  expect(f.calls.filter(c=>c.includes('/scores/'))).toEqual([f.key(resolved)])
})

it('returns partial rows for transient missing or corrupt scores and retries without inventing zeros', async () => {
  const f = fixture(900000)
  const [a,b,c] = f.a
  f.store.delete(f.key(a))
  f.store.set(f.key(b), { ...b, slug: c.slug })
  f.store.set(f.key(c), { ...c, score: { ...c.score, base: { ...c.score.base, net: null } } })
  const partial = await readHistory(f.bucket, f.reports())
  expect(partial.incomplete).toBe(true)
  expect(partial.rows).toHaveLength(1)
  expect(partial.rows[0].slug).toBe(f.a[3].slug)
  f.a.forEach(f.save)
  const result = await readHistory(f.bucket, f.reports())
  expect(result.incomplete).toBe(false)
  expect(result.rows).toHaveLength(4)
})

it('restricts reads to the two schedules and can serve one arm when the other source fails',async()=>{
  const f=fixture(2*3600000)
  const reports=f.reports()
  reports[0].status.prefix='unexpected/prefix'
  const first = await readHistory(f.bucket, reports)
  expect(first.incomplete).toBe(true)
  expect(first.rows).toHaveLength(f.b.length)
  expect(first.rows.every(r=>r.minutes===60)).toBe(true)
  expect(f.calls.some(k=>k.includes('unexpected'))).toBe(false)
  const second=await readHistory(f.bucket,[null,reports[1]])
  expect(second).toEqual(first)
  const wrong=f.reports()
  wrong[0].pending=['../../not-a-score']
  expect(await readHistory(f.bucket,wrong)).toEqual(first)
})

it('invalidates a family when its index disagrees with the verified aggregate',async()=>{
  const f=fixture(900000)
  await readHistory(f.bucket,f.reports())
  const cache=f.calls.find(k=>k.startsWith('dashboard/'))
  const row=f.store.get(cache).rows.find(w=>w.minutes===5)
  row.score.base.net+=5
  const bad=await readHistory(f.bucket,f.reports())
  expect(bad.incomplete).toBe(true)
  expect(bad.rows.map(r=>r.minutes)).toEqual([15])
  const fixed=await readHistory(f.bucket,f.reports())
  expect(fixed.incomplete).toBe(false)
  expect(fixed.rows).toHaveLength(4)
})

it('limits backfill to 50 operations and progresses around missing files',async()=>{
  const f=fixture(8*3600000)
  const reports=f.reports()
  const next=async()=>{
    f.calls.length=0
    const result=await readHistory(f.bucket,reports)
    expect(f.calls.length).toBeLessThanOrEqual(50)
    return result
  }
  const last=f.a.at(-1)
  f.store.delete(f.key(last))
  const partial=await next()
  expect(partial.rows).toHaveLength(47)
  expect(partial.incomplete).toBe(true)
  expect((await next()).rows).toHaveLength(95)
  f.save(last)
  const full=await next()
  expect(full.incomplete).toBe(false)
  expect(full.rows).toHaveLength(f.a.length+f.b.length)
  expect(new Set(full.rows.map(x=>x.slug)).size).toBe(full.rows.length)
  let backfilled = full
  for (let i=0; i<12 && backfilled.rows.some(r => !r.expiry); i++) backfilled = await next()
  expect(backfilled.rows.every(r => r.expiry)).toBe(true)
  expect(await next()).toEqual(backfilled)
  expect(f.calls).toHaveLength(1)
})

it('keeps the original when a trial cannot be verified and retries the raw file', async () => {
  const f = fixture(300000)
  const job = f.a[0]
  f.store.delete(job.key)
  const read = async () => (await readHistory(f.bucket, f.reports())).rows[0]
  const first = await read()
  expect(first.score).toEqual(job.score)
  expect(first.expiry).toBeUndefined()
  f.store.set(job.key, { ...recording(job), trades: [] })
  expect((await read()).expiry).toBeUndefined()
  f.store.set(job.key, recording(job))
  expect((await read()).expiry.base).toEqual({ net: 0, paired: 0, oneSided: 0, noFill: 1 })
})

it('never reuses history or score rows from another fill model', async () => {
  const f = fixture(900000)
  const [a,b] = f.a
  const initial = await readHistory(f.bucket, f.reports())
  expect(initial.incomplete).toBe(false)
  const index = f.calls.find(k => k.startsWith('dashboard/'))
  expect(index).toContain([FILL_MODEL, SHORT_START_MS/1000, HOURLY_START_MS/1000].join('-'))
  for (const record of f.store.get(index).rows) record.fillModel = 'old'
  f.save({...a,fillModel:'old'})
  f.save({...b,fillModel:undefined})
  const partial = await readHistory(f.bucket, f.reports())
  expect(partial.incomplete).toBe(true)
  expect(partial.rows.map(r => r.slug)).not.toContain(a.slug)
  expect(partial.rows.map(r => r.slug)).not.toContain(b.slug)
  expect(partial.rows).toHaveLength(2)
})
