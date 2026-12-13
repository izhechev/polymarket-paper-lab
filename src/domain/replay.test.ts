import { describe, expect, it } from 'vitest'
import { captureHealth, replayCapture } from './replay'
import { makeCapture, makeWindow, settings } from './test-helpers'
import type { Trade } from './types'

const through = (atMs: number, side: 'UP' | 'DOWN', size: number, price = 0.49): Trade => ({
  atMs,
  side,
  direction: 'SELL',
  price,
  size,
})

describe('replayCapture: paired fills', () => {
  it('counts the spread once through execution prices when both sides fill', () => {
    const w = makeWindow({
      trades: [through(20_000, 'UP', 40), through(25_000, 'DOWN', 40)],
    })
    const summary = replayCapture(makeCapture([w]), settings({ queueAheadShares: 18 }), 'base')
    const r = summary.results[0]!
    expect(r.windowClass).toBe('paired')
    expect(r.upFilled).toBe(10)
    expect(r.downFilled).toBe(10)
    expect(r.pairs).toBe(10)
    // 10 pairs x (1 - 0.49 - 0.49) = 0.20, no exit because nothing is unmatched.
    expect(r.net).toBeCloseTo(0.2, 8)
    expect(r.exitProceeds).toBe(0)
    expect(summary.net).toBeCloseTo(0.2, 8)
  })

  it('reserves cash for both bids up front', () => {
    const w = makeWindow({ trades: [through(20_000, 'UP', 40), through(25_000, 'DOWN', 40)] })
    const summary = replayCapture(makeCapture([w]), settings(), 'base')
    // 10 x (0.49 + 0.49) = 9.8 reserved regardless of fills.
    expect(summary.peakReservedCash).toBeCloseTo(9.8, 8)
  })
})

describe('replayCapture: one-sided exposure', () => {
  it('merges only equal quantities and exits the unmatched remainder', () => {
    // 10 Up filled, 6 Down filled -> 4 Up exposed, exited against bid depth.
    const w = makeWindow({
      trades: [through(20_000, 'UP', 40), through(25_000, 'DOWN', 24)],
      exit: {
        atMs: 285_000,
        upBids: [{ price: 0.45, size: 20 }],
        downBids: [{ price: 0.45, size: 20 }],
        afterDelay: {
          upBids: [{ price: 0.45, size: 20 }],
          downBids: [{ price: 0.45, size: 20 }],
        },
      },
    })
    const summary = replayCapture(makeCapture([w]), settings({ queueAheadShares: 18, exitDelayMs: 150 }), 'base')
    const r = summary.results[0]!
    expect(r.upFilled).toBe(10)
    expect(r.downFilled).toBe(6)
    expect(r.pairs).toBe(6)
    expect(r.residualUp).toBe(4)
    expect(r.residualDown).toBe(0)
    // 4 Up sold at 0.45 = 1.80 proceeds, fee = 4 x 0.05 x 0.45 x 0.55.
    expect(r.exitProceeds).toBeCloseTo(1.8, 8)
    expect(r.exitFees).toBeCloseTo(4 * 0.05 * 0.45 * 0.55, 8)
    expect(r.windowClass).toBe('paired') // both sides had fills, but unequal
  })

  it('prices a delayed exit from the after-delay depth, not the touch', () => {
    const w = makeWindow({
      trades: [through(20_000, 'UP', 40)], // only Up fills; Down never trades through
      exit: {
        atMs: 285_000,
        upBids: [{ price: 0.47, size: 20 }],
        downBids: [{ price: 0.47, size: 20 }],
        afterDelay: {
          upBids: [{ price: 0.44, size: 20 }],
          downBids: [{ price: 0.44, size: 20 }],
        },
      },
    })
    const summary = replayCapture(makeCapture([w]), settings({ exitDelayMs: 150 }), 'base')
    const r = summary.results[0]!
    expect(r.windowClass).toBe('one-sided')
    expect(r.residualUp).toBe(10)
    // Uses 0.44 (after delay), not 0.47.
    expect(r.exitProceeds).toBeCloseTo(10 * 0.44, 8)
  })

  it('carries unsold residual to official settlement', () => {
    const w = makeWindow({
      outcome: 'UP',
      trades: [through(20_000, 'UP', 40)],
      exit: {
        atMs: 285_000,
        upBids: [{ price: 0.45, size: 3 }], // only 3 of 10 can sell
        downBids: [{ price: 0.45, size: 3 }],
        afterDelay: {
          upBids: [{ price: 0.45, size: 3 }],
          downBids: [{ price: 0.45, size: 3 }],
        },
      },
    })
    const summary = replayCapture(makeCapture([w]), settings({ exitDelayMs: 150 }), 'base')
    const r = summary.results[0]!
    expect(r.residualUp).toBe(10)
    const leg = r.exits.find((e) => e.side === 'UP')!
    expect(leg.soldShares).toBe(3)
    expect(leg.unsoldShares).toBe(7)
    // outcome UP -> 7 unsold Up shares settle at 1 each.
    expect(leg.settlementPayout).toBe(7)
    expect(r.settlementProceeds).toBe(7)
  })

  it('excludes a delayed exit when after-delay depth is missing', () => {
    const w = makeWindow({
      trades: [through(20_000, 'UP', 40)],
      exit: {
        atMs: 285_000,
        upBids: [{ price: 0.47, size: 20 }],
        downBids: [{ price: 0.47, size: 20 }],
      },
    })
    const summary = replayCapture(makeCapture([w]), settings({ exitDelayMs: 150 }), 'base')
    expect(summary.results[0]!.windowClass).toBe('excluded')
    expect(summary.excluded).toBe(1)
  })
})

describe('replayCapture: fill rules', () => {
  it('ignores buys at and below the bid on both tokens, even with no queue', () => {
    const w = makeWindow({
      trades: [
        { ...through(10_000, 'UP', 200), direction: 'BUY' },
        { ...through(12_000, 'DOWN', 200, 0.47), direction: 'BUY' },
      ],
    })
    const summary = replayCapture(makeCapture([w]), settings({ queueAheadShares: 0 }), 'base')
    expect(summary.results[0]).toMatchObject({ windowClass: 'none', fills: [], entryCost: 0, net: 0 })
  })

  it('only same-token sales deplete the queue or add to partial fills', () => {
    const w = makeWindow({
      trades: [
        { ...through(10_000, 'UP', 15), direction: 'BUY' },
        { ...through(11_000, 'UP', 15), direction: null },
        through(12_000, 'UP', 20, 0.48),
        { ...through(13_000, 'UP', 60), direction: 'BUY' },
        through(14_000, 'UP', 3),
      ],
    })
    const capture = makeCapture([w])
    const base = replayCapture(capture, settings(), 'base').results[0]!
    expect(base.fills).toEqual([
      { atMs: 12_000, side: 'UP', size: 2, price: 0.49 },
      { atMs: 14_000, side: 'UP', size: 3, price: 0.49 },
    ])
    expect(base.downFilled).toBe(0)
    expect(replayCapture(capture, settings(), 'conservative').noFills).toBe(1)
  })

  it('starts cancellation only at the first qualifying sale that fills the bid', () => {
    const w = makeWindow({
      trades: [
        { ...through(6_000, 'UP', 100), direction: 'BUY' },
        { ...through(7_000, 'UP', 100), direction: null },
        through(20_000, 'DOWN', 28),
        through(30_249, 'UP', 20),
        through(30_250, 'UP', 8),
      ],
    })
    const result = replayCapture(makeCapture([w]), settings(), 'base').results[0]!
    expect(result.fills).toEqual([
      { atMs: 20_000, side: 'DOWN', size: 10, price: 0.49 },
      { atMs: 30_249, side: 'UP', size: 2, price: 0.49 },
    ])
  })

  it('excludes trades missing all usable directions without counting them as no-fills', () => {
    const w = makeWindow({
      trades: [
        through(1_000, 'UP', 60), // before quote
        through(6_000, 'DOWN', 60, 0.50), // above bid
        { atMs: 8_000, side: 'UP', price: 0.49, size: 60 }, // legacy trade
        { ...through(9_000, 'DOWN', 60), direction: null },
      ],
    })
    const summary = replayCapture(makeCapture([w]), settings(), 'base')
    expect(summary).toMatchObject({ excluded: 1, noFills: 0, windowsScored: 0, net: 0 })
    expect(summary.results[0]!.excludedReason).toMatch(/direction unavailable/)
  })

  it('keeps no-fill windows when no trades can reach an active bid', () => {
    const w = makeWindow({
      trades: [{ atMs: 290_000, side: 'DOWN', price: 0.40, size: 100 }],
    })
    expect(replayCapture(makeCapture([w]), settings(), 'base').noFills).toBe(1)
  })

  it('treats a price touch as not a fill', () => {
    const w = makeWindow({ trades: [through(20_000, 'UP', 40, 0.5)] }) // above the 0.49 bid
    const summary = replayCapture(makeCapture([w]), settings(), 'base')
    expect(summary.results[0]!.windowClass).toBe('none')
    expect(summary.noFills).toBe(1)
  })

  it('consumes the estimated queue before filling', () => {
    // Queue 18, trade 25 -> only 7 available, fills 7 of 10.
    const w = makeWindow({ trades: [through(20_000, 'UP', 25)] })
    const summary = replayCapture(makeCapture([w]), settings({ queueAheadShares: 18 }), 'base')
    expect(summary.results[0]!.upFilled).toBe(7)
  })

  it('doubles the queue in the conservative run', () => {
    const w = makeWindow({ trades: [through(20_000, 'UP', 25)] })
    const base = replayCapture(makeCapture([w]), settings({ queueAheadShares: 18 }), 'base')
    const cons = replayCapture(makeCapture([w]), settings({ queueAheadShares: 18 }), 'conservative')
    expect(base.results[0]!.upFilled).toBe(7)
    // Conservative queue 36 > trade 25 -> no fill.
    expect(cons.results[0]!.upFilled).toBe(0)
  })

  it('rejects partial fills when disabled', () => {
    const w = makeWindow({ trades: [through(20_000, 'UP', 25)] }) // 7 available < 10 requested
    const summary = replayCapture(makeCapture([w]), settings({ queueAheadShares: 18, allowPartialFills: false }), 'base')
    expect(summary.results[0]!.upFilled).toBe(0)
  })

  it('stops the other side filling after grace plus cancel latency', () => {
    // Up fills at 20s. Grace 10s + cancel 250ms -> cancel lands at 30.25s.
    // A Down print at 31s must not fill.
    const w = makeWindow({
      trades: [through(20_000, 'UP', 40), through(31_000, 'DOWN', 40)],
    })
    const summary = replayCapture(
      makeCapture([w]),
      settings({ pairGraceMs: 10_000, cancelLatencyMs: 250 }),
      'base',
    )
    const r = summary.results[0]!
    expect(r.upFilled).toBe(10)
    expect(r.downFilled).toBe(0)
    expect(r.windowClass).toBe('one-sided')
  })

  it('ignores prints before the quote is placed and after the exit', () => {
    const w = makeWindow({
      trades: [through(1_000, 'UP', 40), through(290_000, 'DOWN', 40)],
    })
    const summary = replayCapture(makeCapture([w]), settings(), 'base')
    expect(summary.results[0]!.windowClass).toBe('none')
  })
})

describe('replayCapture: exclusions and health', () => {
  it('excludes uncertain windows and missing outcomes', () => {
    const uncertain = makeWindow({
      id: 'u',
      health: { status: 'uncertain', reconnects: 1, sequenceGap: true, feedGapMs: 2_000 },
      trades: [through(20_000, 'UP', 40), through(25_000, 'DOWN', 40)],
    })
    const noOutcome = makeWindow({ id: 'n', outcome: null, trades: [through(20_000, 'UP', 40)] })
    const summary = replayCapture(makeCapture([uncertain, noOutcome]), settings(), 'base')
    expect(summary.excluded).toBe(2)
    expect(summary.windowsScored).toBe(0)
  })

  it('reports missing windows against the expected count', () => {
    const capture = makeCapture([makeWindow()], { expectedWindows: 288 })
    const health = captureHealth(capture)
    expect(health.missingWindows).toBe(287)
    expect(health.coverage).toBeCloseTo(1 / 288, 8)
    expect(health.usable).toBe(false)
  })
})

describe('replayCapture: break-even completion', () => {
  it('derives the break-even completion rate from average gain and loss', () => {
    // One paired window (+0.20) and one one-sided window with a known loss.
    const paired = makeWindow({
      id: 'p',
      trades: [through(20_000, 'UP', 40), through(25_000, 'DOWN', 40)],
    })
    const oneSided = makeWindow({
      id: 'o',
      outcome: 'DOWN',
      trades: [through(20_000, 'UP', 40)],
      exit: {
        atMs: 285_000,
        upBids: [{ price: 0.45, size: 20 }],
        downBids: [{ price: 0.45, size: 20 }],
        afterDelay: {
          upBids: [{ price: 0.45, size: 20 }],
          downBids: [{ price: 0.45, size: 20 }],
        },
      },
    })
    const summary = replayCapture(makeCapture([paired, oneSided]), settings({ exitDelayMs: 150 }), 'base')
    expect(summary.paired).toBe(1)
    expect(summary.oneSided).toBe(1)
    expect(summary.completionRate).toBeCloseTo(0.5, 8)
    // avgPairGain = 0.20; avgOneSidedLoss = -(oneSidedNet).
    const loss = -summary.oneSidedNet
    const expected = loss / (0.2 + loss)
    expect(summary.breakEvenCompletionRate).toBeCloseTo(expected, 8)
  })
})
