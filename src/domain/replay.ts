import { takerFee } from './fees'
import type {
  Capture,
  CaptureHealth,
  CaptureWindow,
  DepthLevel,
  ExitLeg,
  Fill,
  ReplayRunKind,
  ReplaySettings,
  ReplaySummary,
  Side,
  WindowResult,
} from './types'
import { ENGINE_VERSION, GATE } from './types'

const EPSILON = 1e-9

export function captureHealth(capture: Capture): CaptureHealth {
  const expected = capture.expectedWindows
  const present = capture.windows.length
  const missing = Math.max(0, expected - present)
  const uncertain = capture.windows.filter((w) => w.health.status !== 'ok').length
  const reconnects = capture.windows.reduce((sum, w) => sum + w.health.reconnects, 0)
  const sequenceGaps = capture.windows.filter((w) => w.health.sequenceGap).length
  const maxFeedGapMs = capture.windows.reduce(
    (max, w) => Math.max(max, w.health.feedGapMs),
    0,
  )
  const coverage = expected > 0 ? present / expected : 0
  const uncertainShare = present > 0 ? uncertain / present : 0

  return {
    expectedWindows: expected,
    presentWindows: present,
    missingWindows: missing,
    uncertainWindows: uncertain,
    reconnects,
    sequenceGaps,
    maxFeedGapMs,
    coverage,
    uncertainShare,
    usable: coverage >= GATE.minCoverage && uncertainShare <= GATE.maxUncertainShare,
  }
}

interface SideState {
  queue: number
  filled: number
  remaining: number
}

function walkBids(
  levels: DepthLevel[],
  requestedShares: number,
  feeRate: number,
): { sold: number; notional: number; fee: number; levelsUsed: number } {
  const usable = levels
    .filter((level) => level.size > 0 && level.price > 0 && level.price < 1)
    .sort((a, b) => b.price - a.price)

  let remaining = requestedShares
  let notional = 0
  let fee = 0
  let levelsUsed = 0

  for (const level of usable) {
    if (remaining <= EPSILON) break
    const take = Math.min(remaining, level.size)
    if (take <= 0) continue
    notional += take * level.price
    fee += takerFee(take, level.price, feeRate)
    remaining -= take
    levelsUsed += 1
  }

  return {
    sold: requestedShares - Math.max(0, remaining),
    notional,
    fee,
    levelsUsed,
  }
}

function excludedResult(
  window: CaptureWindow,
  reason: string,
  reservedCash: number,
): WindowResult {
  return {
    id: window.id,
    slug: window.slug,
    startsAt: window.startsAt,
    endsAt: window.endsAt,
    outcome: window.outcome,
    windowClass: 'excluded',
    excludedReason: reason,
    upFilled: 0,
    downFilled: 0,
    pairs: 0,
    residualUp: 0,
    residualDown: 0,
    reservedCash,
    entryCost: 0,
    pairSpread: 0,
    exitProceeds: 0,
    exitFees: 0,
    settlementProceeds: 0,
    oneSidedNet: 0,
    net: 0,
    breakEvenCompletionRate: null,
    fills: [],
    exits: [],
    health: window.health,
  }
}

function replayWindow(
  window: CaptureWindow,
  settings: ReplaySettings,
  runKind: ReplayRunKind,
): WindowResult {
  const reservedCash = window.quote.size * (window.quote.upBid + window.quote.downBid)

  if (window.health.status !== 'ok') {
    return excludedResult(window, 'Feed uncertainty inside the window', reservedCash)
  }
  if (window.outcome === null) {
    return excludedResult(window, 'Official outcome missing', reservedCash)
  }
  if (window.quote.size <= 0) {
    return excludedResult(window, 'Quote size is zero', reservedCash)
  }
  if (window.quote.upBid <= 0 || window.quote.downBid <= 0) {
    return excludedResult(window, 'Quote price is invalid', reservedCash)
  }

  const queueMultiplier = runKind === 'conservative' ? 2 : 1
  const queueAhead = Math.max(0, settings.queueAheadShares) * queueMultiplier
  const up: SideState = { queue: queueAhead, filled: 0, remaining: window.quote.size }
  const down: SideState = { queue: queueAhead, filled: 0, remaining: window.quote.size }

  const trades = [...window.trades].sort((a, b) => a.atMs - b.atMs)
  const fills: Fill[] = []

  let firstFillAt: number | null = null
  let firstFillSide: Side | null = null
  let cancelAt = Number.POSITIVE_INFINITY
  let hasUnknownDirection = false
  let hasKnownDirection = false

  for (const trade of trades) {
    if (trade.atMs < window.quoteAtMs || trade.atMs > window.exit.atMs) continue
    if (trade.size <= 0) continue

    const side: Side = trade.side
    const bid = side === 'UP' ? window.quote.upBid : window.quote.downBid
    const state = side === 'UP' ? up : down

    // Model a resting bid using only SELL prints on this exact token.
    // No queue credit for a BUY, missing direction or complementary trade.
    if (trade.price > bid + EPSILON) continue
    if (trade.direction !== 'SELL' && trade.direction !== 'BUY') {
      hasUnknownDirection = true
      continue
    }
    hasKnownDirection = true
    if (trade.direction !== 'SELL') continue
    if (state.remaining <= EPSILON) continue

    // Once one side fills, the other quote is cancelled after the grace period
    // plus exchange latency. Trades at or after that moment cannot fill it.
    if (
      firstFillAt !== null &&
      firstFillSide !== null &&
      side !== firstFillSide &&
      trade.atMs >= cancelAt
    ) {
      continue
    }

    const queueConsumed = Math.min(state.queue, trade.size)
    state.queue -= queueConsumed
    const available = trade.size - queueConsumed
    if (available <= EPSILON) continue

    if (!settings.allowPartialFills && available + EPSILON < state.remaining) {
      continue
    }

    const fillSize = Math.min(available, state.remaining)
    if (fillSize <= EPSILON) continue

    state.filled += fillSize
    state.remaining -= fillSize
    fills.push({ side, atMs: trade.atMs, size: fillSize, price: bid })

    if (firstFillAt === null) {
      firstFillAt = trade.atMs
      firstFillSide = side
      cancelAt = trade.atMs + Math.max(0, settings.pairGraceMs) + Math.max(0, settings.cancelLatencyMs)
    }
  }

  // A legacy recording with no usable directions cannot establish a no-fill.
  if (hasUnknownDirection && !hasKnownDirection) {
    return excludedResult(window, 'Trade direction unavailable at or below the bids', reservedCash)
  }

  const pairs = Math.min(up.filled, down.filled)
  const residualUp = Math.max(0, up.filled - pairs)
  const residualDown = Math.max(0, down.filled - pairs)

  // The matching engine needs a post-delay depth snapshot to price an exit.
  // If it is absent, the window is excluded rather than filled at a guessed price.
  if ((residualUp > EPSILON || residualDown > EPSILON) && settings.exitDelayMs > 0) {
    if (!window.exit.afterDelay) {
      return excludedResult(
        window,
        'Exit depth after the delay is missing; a delayed exit cannot be priced',
        reservedCash,
      )
    }
  }

  const exitLegs: ExitLeg[] = []
  let exitProceeds = 0
  let exitFees = 0
  let settlementProceeds = 0

  const exitSide = (side: Side, shares: number) => {
    if (shares <= EPSILON) return
    const depth =
      settings.exitDelayMs > 0 && window.exit.afterDelay
        ? side === 'UP'
          ? window.exit.afterDelay.upBids
          : window.exit.afterDelay.downBids
        : side === 'UP'
          ? window.exit.upBids
          : window.exit.downBids

    const walked = walkBids(depth, shares, window.book.feeRate)
    const unsold = shares - walked.sold
    const payout = window.outcome === side ? 1 : 0
    const settlement = unsold * payout

    exitProceeds += walked.notional
    exitFees += walked.fee
    settlementProceeds += settlement
    exitLegs.push({
      side,
      requestedShares: shares,
      soldShares: walked.sold,
      avgPrice: walked.sold > 0 ? walked.notional / walked.sold : null,
      notional: walked.notional,
      fee: walked.fee,
      unsoldShares: unsold,
      settlementPayout: settlement,
      levelsUsed: walked.levelsUsed,
    })
  }

  exitSide('UP', residualUp)
  exitSide('DOWN', residualDown)

  const entryCost = up.filled * window.quote.upBid + down.filled * window.quote.downBid
  const pairSpread = pairs * (1 - window.quote.upBid - window.quote.downBid)
  const net = pairs + exitProceeds + settlementProceeds - exitFees - entryCost
  const oneSidedNet = net - pairSpread

  const windowClass =
    up.filled > EPSILON && down.filled > EPSILON
      ? 'paired'
      : up.filled > EPSILON || down.filled > EPSILON
        ? 'one-sided'
        : 'none'

  return {
    id: window.id,
    slug: window.slug,
    startsAt: window.startsAt,
    endsAt: window.endsAt,
    outcome: window.outcome,
    windowClass,
    excludedReason: null,
    upFilled: up.filled,
    downFilled: down.filled,
    pairs,
    residualUp,
    residualDown,
    reservedCash,
    entryCost,
    pairSpread,
    exitProceeds,
    exitFees,
    settlementProceeds,
    oneSidedNet,
    net,
    breakEvenCompletionRate: null,
    fills,
    exits: exitLegs,
    health: window.health,
  }
}

export function replayCapture(
  capture: Capture,
  settings: ReplaySettings,
  runKind: ReplayRunKind,
): ReplaySummary {
  const results = capture.windows.map((window) => replayWindow(window, settings, runKind))

  const scored = results.filter((r) => r.windowClass !== 'excluded')
  const excluded = results.filter((r) => r.windowClass === 'excluded')
  const paired = scored.filter((r) => r.windowClass === 'paired')
  const oneSided = scored.filter((r) => r.windowClass === 'one-sided')
  const noFills = scored.filter((r) => r.windowClass === 'none')

  const completedPairs = scored.reduce((sum, r) => sum + r.pairs, 0)
  const residualShares = scored.reduce((sum, r) => sum + r.residualUp + r.residualDown, 0)
  const filledAttempts = paired.length + oneSided.length
  const completionRate = filledAttempts > 0 ? paired.length / filledAttempts : null

  const pairSpread = scored.reduce((sum, r) => sum + r.pairSpread, 0)
  const exitProceeds = scored.reduce((sum, r) => sum + r.exitProceeds, 0)
  const exitFees = scored.reduce((sum, r) => sum + r.exitFees, 0)
  const settlementProceeds = scored.reduce((sum, r) => sum + r.settlementProceeds, 0)
  const oneSidedNet = scored.reduce((sum, r) => sum + r.oneSidedNet, 0)
  const net = scored.reduce((sum, r) => sum + r.net, 0)
  const peakReservedCash = results.reduce((max, r) => Math.max(max, r.reservedCash), 0)

  // Completion rate is window-level (paired windows / filled attempts), so the
  // break-even compares the average gain per paired window against the average
  // loss per one-sided window, not per individual pair.
  const avgPairGain = paired.length > 0 ? pairSpread / paired.length : null
  const avgOneSidedLoss = oneSided.length > 0 ? -oneSidedNet / oneSided.length : null
  const breakEvenCompletionRate =
    avgPairGain !== null &&
    avgPairGain > 0 &&
    avgOneSidedLoss !== null &&
    avgOneSidedLoss > 0
      ? avgOneSidedLoss / (avgPairGain + avgOneSidedLoss)
      : null

  return {
    runKind,
    engineVersion: ENGINE_VERSION,
    settings: { ...settings },
    generatedAt: new Date().toISOString(),
    windowsExpected: capture.expectedWindows,
    windowsPresent: capture.windows.length,
    windowsScored: scored.length,
    windowsExcluded: excluded.length,
    windowsMissing: Math.max(0, capture.expectedWindows - capture.windows.length),
    paired: paired.length,
    oneSided: oneSided.length,
    noFills: noFills.length,
    excluded: excluded.length,
    completedPairs,
    residualShares,
    filledAttempts,
    completionRate,
    pairSpread,
    exitProceeds,
    exitFees,
    settlementProceeds,
    oneSidedNet,
    net,
    peakReservedCash,
    breakEvenCompletionRate,
    results,
  }
}
