/**
 * Capture and replay contracts.
 *
 * A capture is deliberately a plain JSON document: it can be produced by the
 * future read-only collector, checked into a research folder, or attached by
 * hand. The replay engine is a pure function over this document.
 */

export const CAPTURE_SCHEMA_VERSION = '0.1' as const
export const ENGINE_VERSION = '0.2.0' as const

export type Side = 'UP' | 'DOWN'
export type Outcome = 'UP' | 'DOWN'
export type WindowHealthStatus = 'ok' | 'uncertain'
export type ReplayRunKind = 'base' | 'conservative'
export type WindowClass = 'paired' | 'one-sided' | 'none' | 'excluded'

export type Provenance = 'verified' | 'measured' | 'assumption' | 'modelled' | 'unknown'

export interface DepthLevel {
  price: number
  size: number
}

export interface Trade {
  /** Milliseconds after the window opens. */
  atMs: number
  /** The outcome token on which this trade printed. */
  side: Side
  /** Reported trade direction. Older recordings may omit it. */
  direction?: 'BUY' | 'SELL' | null
  price: number
  size: number
}

export interface WindowHealth {
  status: WindowHealthStatus
  reconnects: number
  sequenceGap: boolean
  feedGapMs: number
  note?: string
}

export interface WindowBook {
  tickSize: number
  /** Gamma orderMinSize is a minimum USDC notional, not a share count. */
  minOrderSizeUsdc: number
  /** Taker coefficient for this market. BTC 5m and 15m are 0.05 today. */
  feeRate: number
}

export interface WindowExit {
  /** The moment the strategy begins to unwind, ms after the open. */
  atMs: number
  upBids: DepthLevel[]
  downBids: DepthLevel[]
  /**
   * The executable bid ladder sampled after the configured exit delay.
   * Required whenever exitDelayMs > 0, because a delayed exit can get a
   * different price. The engine refuses to guess it.
   */
  afterDelay?: {
    upBids: DepthLevel[]
    downBids: DepthLevel[]
  }
}

export interface CaptureWindow {
  id: string
  slug: string
  startsAt: string
  endsAt: string
  outcome: Outcome | null
  /** Quote placement time, ms after the open. */
  quoteAtMs: number
  quote: {
    upBid: number
    downBid: number
    size: number
  }
  trades: Trade[]
  exit: WindowExit
  health: WindowHealth
  book: WindowBook
}

export interface CaptureConfig {
  quoteAfterOpenSec: number
  stopQuotingBeforeCloseSec: number
  exitBeforeCloseSec: number
  quoteSizeShares: number
  quoteOffsetTicks: number
  tickSize: number
  minOrderSizeUsdc: number
  feeRate: number
}

export interface CapturePlatform {
  feed: 'clob-market'
  protocol: 'ctf-v1' | 'v2' | 'mixed'
  /** Delay in force during the capture, not the delay at replay time. */
  takerDelayMs: number
  note?: string
}

export interface Capture {
  schemaVersion: typeof CAPTURE_SCHEMA_VERSION
  kind: 'polymarket-paper-capture'
  source: 'synthetic' | 'recorded'
  notice: string
  capturedAt: string
  start: string
  end: string
  family: 'btc-5m'
  expectedWindows: number
  config: CaptureConfig
  platform: CapturePlatform
  windows: CaptureWindow[]
}

export interface ReplaySettings {
  /** Estimated shares ahead of us at the quote price. */
  queueAheadShares: number
  /**
   * Strategy assumption: how long the second side is allowed to complete the
   * pair after the first fill, before a cancel is sent.
   */
  pairGraceMs: number
  /** Exchange cancellation latency after the cancel is sent. */
  cancelLatencyMs: number
  /** Taker delay applied before sampling executable exit depth. */
  exitDelayMs: number
  allowPartialFills: boolean
}

export interface Fill {
  side: Side
  atMs: number
  size: number
  price: number
}

export interface ExitLeg {
  side: Side
  requestedShares: number
  soldShares: number
  avgPrice: number | null
  notional: number
  fee: number
  unsoldShares: number
  settlementPayout: number
  levelsUsed: number
}

export interface WindowResult {
  id: string
  slug: string
  startsAt: string
  endsAt: string
  outcome: Outcome | null
  windowClass: WindowClass
  excludedReason: string | null
  upFilled: number
  downFilled: number
  pairs: number
  residualUp: number
  residualDown: number
  reservedCash: number
  entryCost: number
  pairSpread: number
  exitProceeds: number
  exitFees: number
  settlementProceeds: number
  oneSidedNet: number
  net: number
  breakEvenCompletionRate: number | null
  fills: Fill[]
  exits: ExitLeg[]
  health: WindowHealth
}

export interface ReplaySummary {
  runKind: ReplayRunKind
  engineVersion: typeof ENGINE_VERSION
  settings: ReplaySettings
  generatedAt: string
  windowsExpected: number
  windowsPresent: number
  windowsScored: number
  windowsExcluded: number
  windowsMissing: number
  paired: number
  oneSided: number
  noFills: number
  excluded: number
  completedPairs: number
  residualShares: number
  filledAttempts: number
  completionRate: number | null
  pairSpread: number
  exitProceeds: number
  exitFees: number
  settlementProceeds: number
  oneSidedNet: number
  net: number
  peakReservedCash: number
  breakEvenCompletionRate: number | null
  results: WindowResult[]
}

export interface CaptureHealth {
  expectedWindows: number
  presentWindows: number
  missingWindows: number
  uncertainWindows: number
  reconnects: number
  sequenceGaps: number
  maxFeedGapMs: number
  coverage: number
  uncertainShare: number
  usable: boolean
}

export type GateState = 'pending' | 'sample' | 'inconclusive' | 'stop' | 'advance'

export interface GateCheck {
  id: string
  label: string
  detail: string
  state: 'pass' | 'fail' | 'pending'
}

export interface GateResult {
  state: GateState
  headline: string
  detail: string
  checks: GateCheck[]
}

export const DEFAULT_REPLAY_SETTINGS: ReplaySettings = {
  queueAheadShares: 18,
  pairGraceMs: 10_000,
  cancelLatencyMs: 250,
  exitDelayMs: 150,
  allowPartialFills: true,
}

/** Project gate defaults. These are assumptions, not findings. */
export const GATE = {
  minCoverage: 0.95,
  maxUncertainShare: 0.05,
  minFilledAttempts: 30,
} as const

/**
 * Single-axis stress presets. Each changes ONE assumption from the defaults
 * and is tagged with its direction. They apply settings only (never a run
 * kind), so they cannot collide with the base/conservative run concept.
 * "Low queue" is optimistic: the public book exposes price and size only,
 * with no queue rank, so a low queue-ahead is an assumption, not a regime.
 */
export interface ScenarioPreset {
  id: string
  label: string
  direction: 'optimistic' | 'pessimistic'
  hint: string
  patch: Partial<ReplaySettings>
}

export const SCENARIO_PRESETS: ScenarioPreset[] = [
  {
    id: 'low-queue',
    label: 'Low queue',
    direction: 'optimistic',
    hint: 'Assumption: only 4 shares ahead. Optimistic. The public book has no queue rank.',
    patch: { queueAheadShares: 4 },
  },
  {
    id: 'slow-cancel',
    label: 'Slow cancel',
    direction: 'pessimistic',
    hint: 'Assumption: 1000 ms cancellation latency. Pessimistic stress on the one-sided exit.',
    patch: { cancelLatencyMs: 1_000 },
  },
]

/** True when settings equal the defaults (no preset, no manual edit). */
export function isDefaultSettings(s: ReplaySettings): boolean {
  return (
    s.queueAheadShares === DEFAULT_REPLAY_SETTINGS.queueAheadShares &&
    s.pairGraceMs === DEFAULT_REPLAY_SETTINGS.pairGraceMs &&
    s.cancelLatencyMs === DEFAULT_REPLAY_SETTINGS.cancelLatencyMs &&
    s.exitDelayMs === DEFAULT_REPLAY_SETTINGS.exitDelayMs &&
    s.allowPartialFills === DEFAULT_REPLAY_SETTINGS.allowPartialFills
  )
}

/** The preset whose patch fully matches the current settings, if any. */
export function activePreset(s: ReplaySettings): ScenarioPreset | null {
  for (const p of SCENARIO_PRESETS) {
    const merged = { ...DEFAULT_REPLAY_SETTINGS, ...p.patch }
    if (
      merged.queueAheadShares === s.queueAheadShares &&
      merged.pairGraceMs === s.pairGraceMs &&
      merged.cancelLatencyMs === s.cancelLatencyMs &&
      merged.exitDelayMs === s.exitDelayMs &&
      merged.allowPartialFills === s.allowPartialFills
    ) {
      return p
    }
  }
  return null
}
