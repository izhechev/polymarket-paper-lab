/**
 * The illustrative worked example, derived from the replay engine itself so
 * the UI, the docs and the tests share one tested source of truth (no
 * hard-coded +0.20 / -0.52 drifting apart). This is arithmetic, not data.
 */
import { replayCapture } from './replay'
import type { Capture, CaptureWindow } from './types'
import { DEFAULT_REPLAY_SETTINGS } from './types'

const UP_BID = 0.49
const DOWN_BID = 0.49
const SIZE = 10
const EXIT_PRICE = 0.45
const FEE_RATE = 0.05

function window(id: string, overrides: Partial<CaptureWindow>): CaptureWindow {
  return {
    id,
    slug: id,
    startsAt: '2026-12-09T00:00:00.000Z',
    endsAt: '2026-12-09T00:05:00.000Z',
    outcome: 'UP',
    quoteAtMs: 5_000,
    quote: { upBid: UP_BID, downBid: DOWN_BID, size: SIZE },
    trades: [],
    exit: {
      atMs: 285_000,
      upBids: [{ price: EXIT_PRICE, size: 20 }],
      downBids: [{ price: EXIT_PRICE, size: 20 }],
      afterDelay: {
        upBids: [{ price: EXIT_PRICE, size: 20 }],
        downBids: [{ price: EXIT_PRICE, size: 20 }],
      },
    },
    health: { status: 'ok', reconnects: 0, sequenceGap: false, feedGapMs: 0 },
    book: { tickSize: 0.01, minOrderSizeUsdc: 1, feeRate: FEE_RATE },
    ...overrides,
  }
}

const paired = window('example-paired', {
  trades: [
    { atMs: 20_000, side: 'UP', direction: 'SELL', price: UP_BID, size: 40 },
    { atMs: 25_000, side: 'DOWN', direction: 'SELL', price: DOWN_BID, size: 40 },
  ],
})

const oneSided = window('example-one-sided', {
  outcome: 'DOWN',
  trades: [{ atMs: 20_000, side: 'UP', direction: 'SELL', price: UP_BID, size: 40 }],
})

const capture: Capture = {
  schemaVersion: '0.1',
  kind: 'polymarket-paper-capture',
  source: 'synthetic',
  notice: 'Illustrative arithmetic, not market data.',
  capturedAt: '2026-12-10T00:00:00.000Z',
  start: '2026-12-09T00:00:00.000Z',
  end: '2026-12-10T00:00:00.000Z',
  family: 'btc-5m',
  expectedWindows: 2,
  config: {
    quoteAfterOpenSec: 5,
    stopQuotingBeforeCloseSec: 20,
    exitBeforeCloseSec: 15,
    quoteSizeShares: SIZE,
    quoteOffsetTicks: 1,
    tickSize: 0.01,
    minOrderSizeUsdc: 1,
    feeRate: FEE_RATE,
  },
  platform: { feed: 'clob-market', protocol: 'v2', takerDelayMs: 150 },
  windows: [paired, oneSided],
}

const summary = replayCapture(capture, { ...DEFAULT_REPLAY_SETTINGS, exitDelayMs: 150 }, 'base')
const pairedResult = summary.results.find((r) => r.id === 'example-paired')!
const oneSidedResult = summary.results.find((r) => r.id === 'example-one-sided')!

export const WORKED_EXAMPLE = {
  upBid: UP_BID,
  downBid: DOWN_BID,
  size: SIZE,
  exitPrice: EXIT_PRICE,
  feeRate: FEE_RATE,
  /** Net when both sides fill and merge: +0.20 for 10 pairs. */
  pairGain: pairedResult.net,
  /** Net when one side exits at 0.45: -0.52375 for 10 shares. */
  oneSidedLoss: oneSidedResult.net,
  /** Break-even completion derived from the two windows above (~72.4%). */
  breakEvenCompletion: summary.breakEvenCompletionRate,
  /** How many pair gains one loss consumes. */
  gainsPerLoss: oneSidedResult.net !== 0 ? Math.abs(oneSidedResult.net / pairedResult.net) : null,
} as const
