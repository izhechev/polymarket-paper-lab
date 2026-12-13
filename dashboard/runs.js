import { FILL_MODEL, HOURLY_START_MS, SHORT_START_MS } from '../week/active.js'
import { WEEK } from '../week/plan.js'

// The report, R2 allow-list, score index and HTTP cache must switch together.
export const RUNS = [
  { name: 'week', startMs: SHORT_START_MS, prefix: 'btc-week/' + SHORT_START_MS/1000,
    expected: { '5m': 2016, '15m': 672 } },
  { name: 'hourly', startMs: HOURLY_START_MS, prefix: 'btc-hourly/' + HOURLY_START_MS/1000,
    expected: { '1h': 168 } },
]
export const RUN_KEY = [FILL_MODEL, SHORT_START_MS/1000, HOURLY_START_MS/1000].join('-')
export const HISTORY_KEY = 'dashboard/history-' + RUN_KEY + '-expiry-v1.json'

export function matchesRun(status, run) {
  return status?.fillModel === FILL_MODEL && status.paperOnly === true &&
    status.prefix === run.prefix && status.startMs === run.startMs && status.endMs === run.startMs + WEEK &&
    (run.name !== 'hourly' || status.shortStartMs === SHORT_START_MS)
}

export const DISCOVERY_KEY = 'dashboard/discovery-' + RUN_KEY + '-v1.json'
