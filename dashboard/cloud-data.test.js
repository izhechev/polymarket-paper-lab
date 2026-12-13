import { FILL_MODEL, HOURLY_START_MS, SHORT_START_MS } from '../week/active.js'
import { describe, expect, it, vi } from 'vitest'
import { createPlan, reportState, schedule } from '../week/plan.js'
import { summarize } from '../week/score.js'
import { hourlyReport } from '../week/hourly.js'
import { liveData } from './cloud-data.mjs'

const week = createPlan(SHORT_START_MS - 200000)
const hourly = createPlan(HOURLY_START_MS - 200000, week.startMs)

function fixture(n = 1) {
  const values = { paired: 0, oneSided: 1, noFill: 0, net: -2, holdNet: -3, fees: 0.01,
    pairSpread: 0, unpairedNet: -2 }
  const now = week.startMs + n * 300000
  const rows = [...schedule(week)].filter(job => job.endMs <= now).map(job => ({
    ...job, fillModel:FILL_MODEL, captured: true, outcome: 'UP', phase: 'scored',
    score: { base: values, conservative: values }, internalNote: 'DO-NOT-EXPOSE',
  }))
  const status = (plan, entries) => ({
    status: { ...plan, counts: reportState(plan, entries, now), live: [], lastError: 'DO-NOT-EXPOSE' },
    excluded: [], pending: [], missed: [],
  })
  const reports = {
    week: { ...status(week, rows), ...summarize(rows, week.startMs, now) },
    hourly: { ...status(hourly, []), ...hourlyReport([], hourly, now) },
  }
  const calls = []
  function service(id, expected) {
    return {
      async fetch(url, opts) {
        calls.push({ id, path: new URL(url).pathname, method: opts.method, redirect: opts.redirect,
          correctAuth: opts.headers.Authorization === 'Bearer ' + expected })
        return Response.json(reports[id])
      },
    }
  }
  const shortToken = 'a'.repeat(64)
  const longToken = 'b'.repeat(64)
  const objects = new Map(rows.map(row => [row.key.replace('/windows/', '/scores/'), row]))
  const writes = []
  const env = {
    SHORT_TOKEN: shortToken, HOURLY_TOKEN: longToken,
    SHORT: service('week', shortToken), HOURLY: service('hourly', longToken),
    CAPTURES: {
      async get(key) {
        const data = objects.get(key)
        return data ? { json: async () => structuredClone(data) } : null
      },
      async put(key, body) {
        writes.push(key)
        objects.set(key, JSON.parse(body))
      },
    },
  }
  return { env, reports, calls, objects, writes }
}

describe('Cloudflare live dashboard', () => {
  it('uses the right service bindings for GET /report and writes only the sanitized R2 index', async () => {
    const { env, calls, writes, objects } = fixture()
    const first = await liveData(env)
    expect(calls).toEqual(['week', 'hourly'].map(id =>
      ({ id, method: 'GET', path: '/report', redirect: 'manual', correctAuth: true })))
    expect(first).toMatchObject({ incomplete: false, needsLogin: false, arms: {
      '5m': { scored: 1, base: { net: -2 } }, '15m': { scored: 0 }, '1h': { state: 'scheduled' },
    } })
    expect(first.rows).toHaveLength(1)
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatch(/^dashboard\/history-.*\.json$/)
    for (const body of [first, objects.get(writes[0])]) {
      expect(JSON.stringify(body)).not.toMatch(/DO-NOT-EXPOSE|btc-week\/|btc-hourly\/|[ab]{64}/)
    }
    expect(await liveData(env)).toEqual(first)
    expect(writes).toHaveLength(1)
  })

  it('awaits the remote history write before returning', async () => {
    const { env } = fixture()
    const gate = Promise.withResolvers()
    const started = Promise.withResolvers()
    env.CAPTURES.put = async () => { started.resolve(); await gate.promise }
    const settled = vi.fn()
    const result = liveData(env).then(settled)
    await started.promise
    await Promise.resolve()
    expect(settled).not.toHaveBeenCalled()
    gate.resolve()
    await result
    expect(settled).toHaveBeenCalledTimes(1)
  })

  it('does not send credentials to a different destination if bindings are missing', async () => {
    const { env, calls } = fixture()
    delete env.SHORT
    delete env.HOURLY_TOKEN
    await expect(liveData(env)).rejects.toThrow('No reports')
    expect(calls).toHaveLength(0)
  })

  it('rejects unrecognized or non-paper schedules while preserving the other report', async () => {
    const { env, reports } = fixture()
    reports.week.status.prefix = 'unrelated'
    const partial = await liveData(env)
    expect(partial.arms['5m']).toBeNull()
    expect(partial.arms['1h'].expected).toBe(168)
    expect(partial.incomplete).toBe(true)
    reports.hourly.status.paperOnly = false
    await expect(liveData(env)).rejects.toThrow('No reports')
  })

  it('keeps fallback snapshots isolated across requests', async () => {
    for (const n of [1, 2]) {
      const { env, objects } = fixture(n)
      objects.clear()
      const partial = await liveData(env)
      expect(partial.incomplete).toBe(true)
      expect(partial.arms['5m'].snapshots.map(s => s.scored)).toEqual([n])
    }
  })
})

it('labels saved fallback data and checks the period before using a backup report', async () => {
  const { env, reports, objects } = fixture()
  env.SHORT.fetch = async () => new Response(null, { status: 503 })
  objects.set(week.prefix+'/report.json',reports.week)
  const data = await liveData(env)
  expect(data.arms['5m'].savedReport).toBe(true)
  expect(data.arms['5m'].scored).toBe(1)
  expect(data.arms['1h'].savedReport).toBeUndefined()
  objects.set(week.prefix+'/report.json',reports.hourly)
  expect((await liveData(env)).arms['5m']).toBeNull()
})

it('opens a new run with no results and refuses previous model reports, including saved ones', async () => {
  const { env, reports, objects } = fixture(0)
  const data = await liveData(env)
  expect(data).toMatchObject({fillModel:FILL_MODEL,matched:null,rows:[],incomplete:false})
  for (const arm of Object.values(data.arms)) {
    expect(arm).toMatchObject({scored:0,captured:0,base:null,conservative:null})
  }
  reports.week.status.fillModel='old'
  delete reports.hourly.status.fillModel
  await expect(liveData(env)).rejects.toThrow('No reports')
  objects.set(week.prefix+'/report.json',reports.week)
  objects.set(hourly.prefix+'/report.json',reports.hourly)
  env.SHORT.fetch = env.HOURLY.fetch = async () => new Response(null,{status:503})
  await expect(liveData(env)).rejects.toThrow('No reports')
})

it('rejects pre-start results and comparisons against a previous short run', async () => {
  const { env, reports } = fixture()
  reports.week.asOfMs = SHORT_START_MS-1
  reports.hourly.status.shortStartMs -= 900000
  const data = await liveData(env)
  expect(data.arms['5m']).toBeNull()
  expect(data.arms['1h']).toBeNull()
  expect(data.rows).toEqual([])
  expect(data.matched).toBeNull()
})
