import { FILL_MODEL, SHORT_START_MS, HOURLY_START_MS } from './active.js'

export function coordinatorId(hourly) {
  return FILL_MODEL + '-' + (hourly ? HOURLY_START_MS : SHORT_START_MS)/1000
}

export const MINUTE = 60_000
export const WEEK = 7 * 24 * 60 * MINUTE
export const LEAD = 90_000
const BLOCK = 15 * MINUTE

export function createPlan(now,shortStartMs=null,scheduledStart=null) {
  // Leave time for discovery and a successful subscription even if creation
  // races the first alarm. Never count partial markets.
  const hourly=shortStartMs!==null
  const interval=hourly?60*MINUTE:BLOCK
  const earliest = Math.ceil((now + LEAD + 15_000) / interval) * interval
  const startMs = scheduledStart ?? earliest
  if (!Number.isSafeInteger(startMs) || startMs%interval || startMs<earliest)
    throw Error('Start must allow pre-subscription before a full market')
  if(hourly && (!Number.isSafeInteger(shortStartMs)||shortStartMs%BLOCK||shortStartMs>startMs||
    shortStartMs+WEEK<startMs+interval)) throw Error('Missing or unrelated short-arm schedule')
  return {
    paperOnly:true, fillModel:FILL_MODEL, createdAt: new Date(now).toISOString(),
    startMs, endMs: startMs + WEEK,
    prefix: (hourly?'btc-hourly/':'btc-week/') + startMs / 1000, state: 'scheduled',
    ...(hourly?{shortStartMs}:{}),
    expected: hourly?{'1h':168}:{ '5m': 2016, '15m': 672 },
    settings: { quoteSize: 10, quoteAtMs: 5000, exitBeforeEndMs: 15000,
      pairGraceMs: 10000, cancelLatencyMs: 250, exitDelayMs: 150,
      allowPartialFills: true, baseQueue: 18, conservativeQueue: 36 },
  }
}

export function* schedule(run) {
  const hourly=Boolean(run.expected['1h'])
  for (let t = run.startMs; t < run.endMs; t += (hourly?60:5) * MINUTE) {
    for (const minutes of hourly?[60]:[5,15]) {
      if ((t - run.startMs) % (minutes * MINUTE)) continue
      const slug = 'btc-updown-' + (hourly?'1h':minutes+'m') + '-' + t / 1000
      yield { startMs: t, endMs: t + minutes * MINUTE, minutes, slug,
              key: run.prefix + '/windows/' + slug + '.json' }
    }
  }
}

export function reportState(run,rows,now) {
  const counts = {}
  for(const [family,total] of Object.entries(run.expected)){
    const minutes = family==='1h'?60:parseInt(family,10)
    const these = rows.filter(r=>r.minutes===minutes)
    const captured = these.filter(r=>r.captured)
    counts[family] = {
      expected: total, ended: Math.max(0,Math.floor((Math.min(now,run.endMs) - run.startMs)/(minutes*MINUTE))),
      captured: captured.length, scored: captured.filter(r=>r.score).length,
      excluded: captured.filter(r=>r.phase==='excluded').length,
      pendingOutcomes: captured.filter(r=>r.phase==='pending').length,
      missed: these.filter(r=>r.phase==='missed').length,
    }
  }
  return counts
}
