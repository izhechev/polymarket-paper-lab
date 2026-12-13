import { DEFAULT_REPLAY_SETTINGS } from '../src/domain/types.ts'
import { scoreWindow } from '../week/score.js'

// Lock the split to the first whole hour after choosing this rule. Use market
// open, never resolution time, so a late result cannot enter the forward set.
export const FORWARD_START_MS = Date.parse('2026-12-12T22:00:00Z')
const LIFETIME_MS = 10_000
const modes = ['base', 'conservative']

// The comparison exposes only four numeric fields per queue assumption.
export function compactExpiry(scores) {
  const result = {}
  for (const mode of modes) {
    const s = scores?.[mode]
    if (!Number.isFinite(s?.net)) return null
    const { net, paired, oneSided, noFill } = s
    if (![paired, oneSided, noFill].every(n => n === 0 || n === 1) ||
        paired + oneSided + noFill !== 1 || (noFill && net !== 0)) return null
    result[mode] = { net, paired, oneSided, noFill }
  }
  return result
}

export function replayExpiry(raw, row) {
  if (row.phase !== 'scored' || raw?.slug !== row.slug ||
      Date.parse(raw.startsAt) !== row.startMs || Date.parse(raw.endsAt) !== row.endMs) return null
  const sample = raw.samples?.quote
  if (!Number.isSafeInteger(sample?.receivedMs) || sample.receivedMs < raw.quoteAtMs) return null
  // Both REST books must be available. If a venue timestamp leads the
  // recorder clock, also wait until that timestamp on the trade tape.
  const quoteAtMs = Math.max(sample.receivedMs,
    Number(sample.up?.timestamp ?? 0) - row.startMs, Number(sample.down?.timestamp ?? 0) - row.startMs)
  const cancelAt = quoteAtMs + LIFETIME_MS + DEFAULT_REPLAY_SETTINGS.cancelLatencyMs
  if (!Number.isSafeInteger(quoteAtMs) || cancelAt >= raw.exit?.atMs) return null

  // A raw file must reproduce the published result before it can enter the test.
  const window = { ...raw, outcome: row.outcome }
  const baseline = scoreWindow(window)
  if (!baseline || !modes.every(mode => Object.entries(baseline[mode]).every(
    ([field, value]) => value === row.score?.[mode]?.[field]))) return null

  // The recorder keeps the complete tape. Only fills before cancellation are
  // eligible. Retain all inventory and the original delayed exit/settlement.
  return compactExpiry(scoreWindow({
    ...window, quoteAtMs, trades: raw.trades.filter(trade => trade.atMs < cancelAt),
  }))
}
