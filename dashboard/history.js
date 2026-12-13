// Only the two deployed runs can contribute rows or R2 paths. Pending and
// missed windows come from the reports; settled scores are immutable files.
import { schedule, WEEK } from '../week/plan.js'
import { RUNS, matchesRun, HISTORY_KEY } from './runs.js'
import { FILL_MODEL } from '../week/active.js'
import { compactExpiry, replayExpiry } from './expiry.js'

const LIMIT = 48 // Shared between score and raw reads. Reserve two for the index.
const REPLAY_LIMIT = 12
const MODES = ['base', 'conservative']
const FIELDS = ['net', 'holdNet', 'fees', 'paired', 'oneSided', 'noFill', 'pairSpread', 'unpairedNet']
const family = minutes => minutes === 60 ? '1h' : minutes + 'm'
const jobs = new Map()
for (const run of RUNS) {
  for (const { slug, minutes, startMs, endMs } of schedule({ ...run, endMs: run.startMs + WEEK })) {
    jobs.set(slug, { slug, minutes, startMs, endMs })
  }
}

// Reconstruct the public subset. Never forward a raw score file or a cache
// object to the browser: they may carry internal diagnostics and key names.
function clean(row, job) {
  if (!job || row?.fillModel !== FILL_MODEL || row.slug !== job.slug || row.minutes !== job.minutes ||
      row.startMs !== job.startMs || row.endMs !== job.endMs ||
      !['UP', 'DOWN'].includes(row.outcome)) return null
  const { phase, outcome } = row
  if (phase === 'excluded' && row.score === null) return { ...job, fillModel:FILL_MODEL, outcome, phase, score: null }
  if (phase !== 'scored') return null
  const score = {}
  for (const mode of MODES) {
    const s = row.score?.[mode]
    if (!s || !FIELDS.every(k => Number.isFinite(s[k])) || s.fees < 0 ||
        ![s.paired, s.oneSided, s.noFill].every(n => n === 0 || n === 1) ||
        s.paired + s.oneSided + s.noFill !== 1) return null
    score[mode] = Object.fromEntries(FIELDS.map(k => [k, s[k]]))
  }
  return { ...job, fillModel:FILL_MODEL, outcome, phase, score }
}

function matches(rows, totals) {
  if (rows.length !== totals.scored) return false
  if (!rows.length) return MODES.every(mode => totals[mode] === null)
  return MODES.every(mode => FIELDS.every(k => {
    const total = totals[mode]?.[k]
    // The recorder rounds its aggregates to eight decimal places.
    return Number.isFinite(total) &&
      Math.abs(rows.reduce((sum, r) => sum + r.score[mode][k], 0) - total) < 1e-7
  }))
}

function eligible(report, run) {
  const status = report?.status
  if (!matchesRun(status,run) ||
      !Number.isSafeInteger(report.asOfMs) || !report.total?.raw) return null
  const phases = new Map()
  for (const phase of ['missed', 'pending', 'excluded']) {
    if (!Array.isArray(report[phase])) return null
    for (const slug of report[phase]) {
      const job = jobs.get(slug)
      if (!job || !run.expected[family(job.minutes)] || job.endMs > report.asOfMs ||
          (phases.has(slug) && phases.get(slug) !== phase)) return null
      phases.set(slug, phase)
    }
  }
  const live = new Set((status.live ?? []).map(w => w.slug))
  const ready = []
  for (const job of jobs.values()) {
    if (run.expected[family(job.minutes)] && job.endMs <= report.asOfMs && !live.has(job.slug)) {
      ready.push({ job, phase: phases.get(job.slug) ?? 'scored', prefix: run.prefix })
    }
  }
  return ready
}

export async function readHistory(bucket, reports) {
  let incomplete = false
  let dirty = false
  const index = new Map()
  const byFamily = new Map()
  let cached
  try {
    cached = await (await bucket.get(HISTORY_KEY))?.json()
  } catch {
    // An unreadable index can be rebuilt from the authoritative score objects.
    cached = null
  }
  for (const raw of Array.isArray(cached?.rows) ? cached.rows : []) {
    const row = clean(raw, jobs.get(raw?.slug))
    if (row?.phase === 'scored') {
      const expiry = compactExpiry(raw.expiry)
      if (expiry) row.expiry = expiry
    }
    if (row) index.set(row.slug, row)
  }

  const queue = []
  for (const [i, run] of RUNS.entries()) {
    const report = reports[i]
    const ready = eligible(report, run)
    if (!ready) {
      incomplete = true
      continue
    }
    for (const id of Object.keys(run.expected)) {
      const totals = report.total.raw[id]
      const counts = report.status.counts?.[id]
      const slots = ready.filter(r => family(r.job.minutes) === id)
      const scored = slots.filter(r => r.phase === 'scored')
      if (!totals || !counts || scored.length !== totals.scored || counts.scored !== totals.scored ||
          counts.captured !== totals.captured ||
          slots.length !== totals.captured + counts.missed ||
          slots.filter(r => r.phase === 'excluded').length !== counts.excluded ||
          slots.filter(r => r.phase === 'pending').length !== counts.pendingOutcomes ||
          slots.filter(r => r.phase === 'missed').length !== counts.missed) {
        incomplete = true
        continue
      }
      byFamily.set(id, { slots, totals })
      for (const { job, phase } of slots) {
        if (phase === 'scored' || phase === 'excluded') {
          if (index.get(job.slug)?.phase !== phase) {
            index.delete(job.slug)
            queue.push({ job, phase, prefix: run.prefix })
          }
        }
      }
    }
  }

  // Fetch recent results first across all arms. Defer failed keys behind the
  // next batch so missing files never block a large historical backfill.
  const retries = new Set(Array.isArray(cached?.retry) ? cached.retry : [])
  queue.sort((a, b) => Number(retries.has(a.job.slug)) - Number(retries.has(b.job.slug)) ||
    b.job.endMs - a.job.endMs)
  const retry = []
  for (let i = 0; i < Math.min(queue.length, LIMIT); i += 6) {
    await Promise.all(queue.slice(i, i + 6).map(async ({ job, phase, prefix }) => {
      try {
        const obj = await bucket.get(prefix + '/scores/' + job.slug + '.json')
        const row = clean(await obj?.json(), job)
        if (row?.phase === phase) {
          index.set(job.slug, row)
          dirty = true
          return
        }
      } catch {
        // Other immutable scores remain usable if an individual lookup fails.
      }
      retry.push(job.slug)
    }))
  }
  const rows = []
  for (const { slots, totals } of byFamily.values()) {
    const settled = []
    for (const { job, phase } of slots) {
      if (phase === 'missed' || phase === 'pending') {
        rows.push({ ...job, phase, score: null, outcome: null })
      } else {
        const row = index.get(job.slug)
        if (!row) incomplete = true
        if (phase === 'excluded') rows.push(row ?? { ...job, phase, score: null, outcome: null })
        else if (row) settled.push(row)
      }
    }
    if (settled.length === totals.scored && !matches(settled, totals)) {
      // A stale or corrupted index must not drive the chart or win rate.
      for (const row of settled) index.delete(row.slug)
      dirty = true
      incomplete = true
    } else rows.push(...settled)
  }

  // Score files take priority. Load a bounded number of raw recordings only
  // for verified rows. A failed trial stays pending and never becomes a zero.
  const budget = Math.max(0, Math.min(REPLAY_LIMIT, LIMIT - queue.length))
  const pending = rows.filter(row => row.score && !row.expiry)
    .sort((a, b) => Number(retries.has(a.slug)) - Number(retries.has(b.slug)) || b.endMs - a.endMs)
  const batch = pending.slice(0, budget)
  for (let i = 0; i < batch.length; i += 4) {
    await Promise.all(batch.slice(i, i + 4).map(async row => {
      const { prefix } = RUNS[row.minutes === 60 ? 1 : 0]
      try {
        const obj = await bucket.get(prefix + '/windows/' + row.slug + '.json')
        const expiry = replayExpiry(await obj?.json(), row)
        if (expiry) {
          row.expiry = expiry
          dirty = true
          return
        }
      } catch {
        // Keep the original result available even if the raw read fails.
      }
      retry.push(row.slug)
    }))
  }
  if (dirty || (retry.length && (queue.length > LIMIT || pending.length > budget))) {
    try {
      await bucket.put(HISTORY_KEY, JSON.stringify({ rows: [...index.values()], retry }),
        { httpMetadata: { contentType: 'application/json' } })
    } catch {
      // Cache writes never affect the recorder or the verified rows above.
    }
  }
  rows.sort((a, b) => a.endMs - b.endMs || a.minutes - b.minutes)
  return { rows, incomplete }
}
