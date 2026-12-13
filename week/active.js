// The recorder and dashboard must use the same immutable schedule.
// Each reset selects a fresh coordinator, R2 prefix and history index.
export const SHORT_START_MS = Date.parse('2026-12-12T20:15:00Z')
export const HOURLY_START_MS = Date.parse('2026-12-12T21:00:00Z')
export const FILL_MODEL = 'sell-only-v2'
