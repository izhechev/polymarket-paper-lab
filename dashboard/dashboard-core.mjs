import { replayCapture } from '../src/domain/replay.ts'
import { DEFAULT_REPLAY_SETTINGS } from '../src/domain/types.ts'
import { readHistory } from './history.js'
import { FORWARD_START_MS } from './expiry.js'
import { fetchTape } from './tape.js'
import { WEEK } from '../week/plan.js'
import { FILL_MODEL } from '../week/active.js'
import { RUNS, matchesRun } from './runs.js'

export const durations = new Map([['5m', 300000], ['15m', 900000], ['1h', 3600000]])
const modes = ['base', 'conservative']
const numeric = (obj, fields) => Object.fromEntries(fields.map(key => [key, Number.isFinite(obj?.[key]) ? obj[key] : null]))
const scoreFields = ['net', 'holdNet', 'paired', 'oneSided', 'noFill', 'fees', 'pairSpread', 'unpairedNet']
const countFields = ['expected', 'ended', 'captured', 'scored', 'pendingOutcomes', 'excluded', 'missed']
const states = ['scheduled', 'recording', 'resolving', 'done', 'done-with-gaps', 'failed', 'stopped']

// Send credentials only to the scheduled recorder over a fixed read endpoint.
// The local adapter passes the global fetch provider. Cloud passes a binding.
export async function readReport(source, secret, service) {
  if (typeof secret !== 'string' || !/^[a-f0-9]{64}$/.test(secret)) throw Error('Recorder credential missing')
  const response = await service.fetch('https://paper-lab-btc-' + source.name + '-261212.smokeweedteam1.workers.dev/report', {
    method: 'GET', headers: { Authorization: 'Bearer ' + secret },
    redirect: 'manual', signal: AbortSignal.timeout(10500),
  })
  if (!response.ok) throw Error('Recorder unavailable')
  return validatedReport(source, await response.json())
}

export function validatedReport(source, r) {
  if (!matchesRun(r?.status, source) || !Number.isSafeInteger(r.asOfMs) ||
      !states.includes(r.status.state)) throw Error('Unknown run')
  return r
}

export function projectArm(r, id) {
  if (!matchesRun(r?.status, RUNS[id==='1h'?1:0])) return null
  const counts = r.status.counts?.[id]
  const totals = r?.total?.raw?.[id]
  if (!counts || !totals || !countFields.every(k => Number.isInteger(counts[k]) && counts[k] >= 0) ||
     counts.scored !== totals.scored || counts.captured !== totals.captured) return null
  const {startMs, endMs, state, lastPollAt, live, settings} = r.status
  const duration = durations.get(id)
  const ended = Math.max(0, Math.floor((Math.min(r.asOfMs, endMs)-startMs)/duration))
  if (counts.captured + counts.missed > ended || counts.scored > counts.captured) return null
  const t = Math.floor(r.asOfMs / duration) * duration
  const slot = t >= startMs && t < endMs ? live?.find(w => w.slug === 'btc-updown-' + id + '-' + t/1000) : null
  const detail = id === '1h' ? slot?.detail?.segments?.find(s => s.segment === Math.floor((r.asOfMs - t)/600000)) : slot?.detail
  const livePreview = slot ? {
    slug:slot.slug,phase:slot.phase,
    observedAt:r.asOfMs,
    trades:Number.isSafeInteger(detail?.trades) && detail.trades>=0 ? detail.trades : null,
    quoteAtMs:t+5000,
    upBid:Number.isFinite(detail?.upBid) ? detail.upBid : null,
    downBid:Number.isFinite(detail?.downBid) ? detail.downBid : null,
  } : null
  const arm = {
    startMs, endMs, state, asOfMs:r.asOfMs, lastPollMs:Date.parse(lastPollAt)||null,
    issue:Boolean(r.status.lastError || slot?.lastError),
    ...numeric(counts, countFields), ...numeric(settings, ['baseQueue', 'conservativeQueue', 'quoteSize']),
    current: detail ? { startMs:t, endMs:t+duration, ...numeric(detail,['trades','upBid','downBid']) } : null,
    live:livePreview,
  }
  for(const mode of modes){
    const s = totals[mode]
    if (counts.scored && (!s || !scoreFields.every(k => Number.isFinite(s[k])) ||
      s.paired+s.oneSided+s.noFill !== counts.scored)) return null
    arm[mode] = counts.scored ? numeric(s,scoreFields) : null
  }
  return arm
}

export async function buildSnapshot(bucket, getReport, historyFor=readHistory, snapshots=new Map()) {
  const reports = await Promise.all(RUNS.map(s => getReport(s).then(r => validatedReport(s,r)).catch(() => null)))
  const arms = Object.fromEntries(Array.from(durations.keys(), id => [id, projectArm(reports[id==='1h'?1:0],id)]))
  if (!Object.values(arms).some(Boolean)) throw Error('No reports')
  const match = arms['1h'] && reports[1]?.comparison?.total?.matched
  const matched = Number.isSafeInteger(match?.hours) && match.hours > 0 && match.hours <= arms['1h'].scored ? {
    hours:match.hours,
    ...Object.fromEntries(modes.map(mode => [mode, Object.fromEntries(Array.from(durations.keys(), id => [id, Number.isFinite(match[id]?.[mode]?.net) ? match[id][mode].net : null]))])),
  } : null
  const history = await historyFor(bucket, reports)
  for (const [id, arm] of Object.entries(arms)) {
    if (!arm?.scored) continue
    const points = snapshots.get(id) ?? []
    const prev = points.at(-1)
    if (!prev || arm.scored > prev.scored) {
      points.push({ at:arm.asOfMs, scored:arm.scored, base:arm.base.net, conservative:arm.conservative.net })
      snapshots.set(id,points)
    }
    const scored=history.rows.filter(r => r.minutes===durations.get(id)/60000 && r.phase==='scored')
    if (scored.length!==arm.scored) arm.snapshots=points
  }
  return {fillModel:FILL_MODEL, forwardStartMs:FORWARD_START_MS, arms, matched, ...history, needsLogin:Boolean(bucket.needsLogin)}
}

export async function marketTape(id, now=Date.now()) {
  const duration=durations.get(id)
  if (!duration) throw Error('Unknown interval')
  const startMs = Math.floor(now/duration)*duration
  const trades=await fetchTape('btc-updown-' + id + '-' + startMs/1000)
  return {startMs, endMs:startMs+duration, trades, asOfMs:Date.now()}
}

export function identify(slug, now=Date.now()){
  const m = typeof slug === 'string' && /^btc-updown-(5m|15m|1h)-(\d{10})$/.exec(slug)
  if (!m) return null
  const duration=durations.get(m[1])
  const startMs=Number(m[2])*1000
  const endMs=startMs+duration
  const {prefix, startMs:start} = RUNS[m[1]==='1h'?1:0]
  if (startMs%duration || startMs<start || endMs>Math.min(now, start+WEEK)) return null
  return {prefix, startMs, endMs}
}

export async function detailFor(bucket,slug){
  const job=identify(slug)
  if (!job) return null
  const [window, row]=await Promise.all(['windows','scores'].map(async dir => {
    const obj=await bucket.get(job.prefix + '/' + dir + '/' + slug + '.json')
    return obj?.json()
  }))
  if (row?.fillModel!==FILL_MODEL || row.phase!=='scored' || row.slug!==slug || !['UP','DOWN'].includes(row.outcome) ||
    row.startMs!==job.startMs || row.endMs!==job.endMs || window?.slug!==slug ||
    Date.parse(window.startsAt)!==job.startMs || Date.parse(window.endsAt)!==job.endMs) return null
  const details = {slug}
  for(const mode of modes){
    const [r]=replayCapture({expectedWindows:1,windows:[{...window,outcome:row.outcome}]}, DEFAULT_REPLAY_SETTINGS, mode).results
    if (r.windowClass==='excluded' || !Number.isFinite(r.net) || r.net!==row.score?.[mode]?.net) return null
    details[mode] = {
      ...numeric(r,['reservedCash','entryCost','upFilled','downFilled','pairs','net','settlementProceeds','exitProceeds','exitFees']),
      fills:r.fills.map(f=>({side:f.side,...numeric(f,['atMs','size','price'])})),
      exits:r.exits.map(e=>({side:e.side,...numeric(e,['soldShares','avgPrice','fee','unsoldShares','settlementPayout'])})),
    }
  }
  return details
}
