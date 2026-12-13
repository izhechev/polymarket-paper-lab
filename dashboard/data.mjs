import { readFile } from 'node:fs/promises'
import { buildSnapshot, readReport } from './dashboard-core.mjs'
import { readHistory } from './history.js'
export { detailFor, durations, identify, marketTape, projectArm } from './dashboard-core.mjs'

async function report(source) {
  const { WEEK_SECRET } = JSON.parse(await readFile(new URL('../week/' + source.auth, import.meta.url), 'utf8'))
  return readReport(source, WEEK_SECRET, globalThis)
}

// Keep the report path available even when history is catching up. Keep just
// the in-memory sequence of actual changes during this dashboard session.
const snapshots = new Map()
const loading = new WeakMap()

async function indexed(bucket, reports) {
  let job = loading.get(bucket)
  if (!job) {
    job = readHistory(bucket, reports).finally(() => loading.delete(bucket))
    loading.set(bucket,job)
    let timer
    try {
      const completed = await Promise.race([job, new Promise(done => { timer = setTimeout(done, 2400) })])
      if (completed) return completed
    } finally { clearTimeout(timer) }
  }
  // Serve a validated local subset until the pending batch finishes.
  return readHistory({
    get: key => key.startsWith('dashboard/') ? bucket.get(key) : null,
    put: async () => {},
  }, reports)
}

export async function snapshot(bucket, getReport=report) {
  const load = source => getReport({
    ...source, auth: source.name === 'hourly' ? '.auth-hourly.json' : '.auth.json',
  })
  return buildSnapshot(bucket, load, indexed, snapshots)
}
