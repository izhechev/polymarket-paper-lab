import type { Capture, CaptureHealth, GateCheck, GateResult, ReplaySummary } from './types'
import { GATE } from './types'
import { formatPct } from './format'

/**
 * The project risk gate. It never declares profitability from one capture.
 * A positive single 24-hour run is, at best, inconclusive: the experiment
 * needs repeated, independent captures before any advance decision.
 */
export function evaluateGate(
  capture: Capture,
  health: CaptureHealth,
  summary: ReplaySummary,
): GateResult {
  const checks: GateCheck[] = []

  const coveragePass = health.coverage >= GATE.minCoverage
  checks.push({
    id: 'coverage',
    label: 'Window coverage',
    detail: `${health.presentWindows}/${health.expectedWindows} windows present (${formatPct(health.coverage)}). Gate needs ${formatPct(GATE.minCoverage, 0)}.`,
    state: coveragePass ? 'pass' : 'fail',
  })

  const uncertaintyPass = health.uncertainShare <= GATE.maxUncertainShare
  checks.push({
    id: 'uncertainty',
    label: 'Feed uncertainty',
    detail: `${health.uncertainWindows} uncertain windows (${formatPct(health.uncertainShare)}). Gate allows ${formatPct(GATE.maxUncertainShare, 0)}.`,
    state: uncertaintyPass ? 'pass' : 'fail',
  })

  const samplePass = summary.filledAttempts >= GATE.minFilledAttempts
  checks.push({
    id: 'sample',
    label: 'Filled attempts',
    detail: `${summary.filledAttempts} windows with at least one fill. Gate needs ${GATE.minFilledAttempts} for a first read.`,
    state: samplePass ? 'pass' : 'pending',
  })

  const netPass = summary.net > 0
  checks.push({
    id: 'net',
    label: 'Net after fees and exits',
    detail:
      summary.net > 0
        ? 'Positive in this capture only. One 24-hour capture cannot establish profitability.'
        : 'Non-positive in this capture after queue, partial fills, exit fees and settlement.',
    state: summary.filledAttempts === 0 ? 'pending' : netPass ? 'pass' : 'fail',
  })

  if (capture.source === 'synthetic') {
    return {
      state: 'sample',
      headline: 'Sample data only',
      detail:
        'This replay runs on a clearly marked synthetic capture. It exercises the engine and the UI; it is not evidence about the market.',
      checks,
    }
  }

  if (!coveragePass || !uncertaintyPass) {
    return {
      state: 'stop',
      headline: 'Capture quality below gate',
      detail:
        'Too many missing or uncertain windows. Fix the collector before trusting any result from this capture.',
      checks,
    }
  }

  if (!samplePass) {
    return {
      state: 'inconclusive',
      headline: 'Too few fills to read',
      detail: `Only ${summary.filledAttempts} filled attempts. Capture longer or loosen the quote before drawing a conclusion.`,
      checks,
    }
  }

  if (!netPass) {
    return {
      state: 'stop',
      headline: 'Negative in this capture',
      detail:
        'The two-sided quote lost money here after realistic fills and exits. Do not advance; revisit the model.',
      checks,
    }
  }

  return {
    state: 'inconclusive',
    headline: 'Positive here, not yet evidence',
    detail:
      'This single capture is positive, but one 24-hour run cannot establish profitability. Repeat across independent days before any advance decision.',
    checks,
  }
}