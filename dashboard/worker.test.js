import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SHORT_START_MS } from '../week/active.js'
import { RUN_KEY } from './runs.js'
import { detailFor, identify, liveData, marketTape } from './cloud-data.mjs'
import worker from './worker.mjs'

vi.mock('./cloud-data.mjs', () => ({
  durations: new Map([['5m', 300000], ['15m', 900000], ['1h', 3600000]]),
  identify: vi.fn(),
  liveData: vi.fn(async () => ({ rows: [] })),
  marketTape: vi.fn(async market => ({ market, trades: [] })),
  detailFor: vi.fn(async (_bucket, slug) => ({ slug })),
}))

const origin = 'https://paper-lab-live.smokeweedteam1.workers.dev'
const slug = 'btc-updown-5m-' + SHORT_START_MS/1000
function fixture() {
  const env = {
    READS: { limit: vi.fn(async () => ({ success: true })) },
    ASSETS: { fetch: vi.fn(async () => new Response('paper app')) },
    CAPTURES: { get: vi.fn() },
  }
  const request = (path, init) => worker.fetch(new Request(origin + path, init), env, { waitUntil: vi.fn() })
  return { env, request }
}

describe('Public read-only dashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    identify.mockImplementation(s => s === slug)
  })

  it('serves the app to a new visitor and strips credentials from asset requests', async () => {
    const { env, request } = fixture()
    const home = await request('/')
    expect(home.status).toBe(200)
    expect(await home.text()).toBe('paper app')
    expect(home.headers.has('set-cookie')).toBe(false)
    const asset = await request('/assets/file.js', { headers: { Cookie: 'old=1', Authorization: 'test' } })
    expect(asset.status).toBe(200)
    const [forwarded] = env.ASSETS.fetch.mock.calls.at(-1)
    expect(forwarded.headers.has('cookie')).toBe(false)
    expect(forwarded.headers.has('authorization')).toBe(false)
  })

  it('redirects old login links and form submissions to the dashboard', async () => {
    const { request } = fixture()
    for (const path of ['/login', '/logout']) {
      for (const method of ['GET', 'POST']) {
        const response = await request(path, { method, headers: { Origin: origin } })
        expect(response.status).toBe(303)
        expect(new URL(response.headers.get('location'), origin).href).toBe(origin + '/')
      }
    }
  })

  it('exposes only the filtered data views without login', async () => {
    const { request } = fixture()
    for (const [path, data] of [
      ['/api/live', { rows: [] }],
      ['/api/discovery', { waiting:true }],
      ['/api/tape?market=5m', { market: '5m', trades: [] }],
      ['/api/window?slug=' + slug, { slug }],
    ]) {
      const response = await request(path, { headers: { 'Sec-Fetch-Site': 'same-origin' } })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual(data)
    }
  })

  it('rejects recorder commands, private files and arbitrary reads', async () => {
    const { env, request } = fixture()
    for (const path of ['/start', '/record-24h', '/api/stop', '/api/hype', '/api/hype/tape', '/api/live', '/api/discovery']) {
      expect((await request(path, { method: 'POST' })).status).toBe(405)
    }
    for (const path of ['/status', '/report', '/captures/raw.json', '/week/.auth.json', '/api/live?key=raw', '/api/discovery?run=1', '/api/hype?slug=private', '/api/hype/tape?market=5m',
      '/api/tape?market=other', '/api/window?slug=private', '/api/window?slug=' + slug + '&key=raw']) {
      expect((await request(path)).status).toBe(404)
    }
    for (const read of [env.CAPTURES.get, env.ASSETS.fetch, liveData, detailFor, marketTape]) {
      expect(read).not.toHaveBeenCalled()
    }
  })

  it('rejects cross-site and rate-limited requests before reading data', async () => {
    const { env, request } = fixture()
    expect((await request('/api/live', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403)
    env.READS.limit.mockResolvedValue({ success: false })
    expect((await request('/api/live')).status).toBe(429)
    expect(liveData).not.toHaveBeenCalled()
  })
})

it('reads and writes cached paper data only under the active schedule and fill model', async () => {
  const cache = { match: vi.fn(async () => null), put: vi.fn(async () => {}) }
  vi.stubGlobal('caches',{ default: cache })
  try {
    const { request } = fixture()
    const result = await request('/api/live')
    expect(result.status).toBe(200)
    for (const method of [cache.match, cache.put]) {
      expect(method.mock.calls[0][0].url).toBe(origin+'/paper-read-'+RUN_KEY+'/api/live')
    }
  } finally { vi.unstubAllGlobals() }
})

it('serves a read-only HYPE status without revealing arbitrary objects', async () => {
  const {request,env}=fixture()
  const res=await request('/api/hype')
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({checked:null,start:null,rows:[]})
  expect(env.CAPTURES.get).toHaveBeenCalledTimes(1)
  expect(env.CAPTURES.get.mock.calls[0][0]).toMatch(/^dashboard\/hype-15m-/)
})

it('keeps the existing BTC strategy scan and HYPE scan independent on a failure',async()=>{
  const results=[]
  vi.useFakeTimers()
  try {
    vi.setSystemTime(new Date('2026-12-13T04:00:15Z'))
    const CAPTURES={
      get:async k=>{
        if(k.includes('discovery-')) throw Error('BTC read failure')
        return null
      },
      put:async k=>{results.push(k);return true},
    }
    await expect(worker.scheduled({}, {CAPTURES})).rejects.toThrow('Study update failed')
    expect(results).toHaveLength(1)
    expect(results[0]).toMatch(/^dashboard\/hype-15m-/)
  } finally {vi.useRealTimers()}
})

it('only reads the fixed market monitor report and rejects user-supplied paths',async()=>{
  const {request,env}=fixture()
  env.CAPTURES.get.mockResolvedValue(null)
  expect((await request('/api/markets?key=private')).status).toBe(404)
  expect((await request('/api/markets',{method:'POST'})).status).toBe(405)
  expect(env.CAPTURES.get).not.toHaveBeenCalled()
  const response=await request('/api/markets')
  expect(await response.json()).toEqual({waiting:true})
  expect(env.CAPTURES.get).toHaveBeenCalledWith('market-monitor/20261213-v1/state.json')
})
