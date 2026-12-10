import type { Capture, CaptureWindow, ReplaySettings } from './types'
import { DEFAULT_REPLAY_SETTINGS } from './types'

export function makeWindow(overrides: Partial<CaptureWindow> = {}): CaptureWindow {
  const base: CaptureWindow = {
    id: 'btc-updown-5m-1',
    slug: 'btc-updown-5m-1',
    startsAt: '2026-12-09T00:00:00.000Z',
    endsAt: '2026-12-09T00:05:00.000Z',
    outcome: 'UP',
    quoteAtMs: 5_000,
    quote: { upBid: 0.49, downBid: 0.49, size: 10 },
    trades: [],
    exit: {
      atMs: 285_000,
      upBids: [{ price: 0.46, size: 20 }],
      downBids: [{ price: 0.46, size: 20 }],
      afterDelay: {
        upBids: [{ price: 0.44, size: 20 }],
        downBids: [{ price: 0.44, size: 20 }],
      },
    },
    health: { status: 'ok', reconnects: 0, sequenceGap: false, feedGapMs: 0 },
    book: { tickSize: 0.01, minOrderSizeUsdc: 1, feeRate: 0.05 },
  }
  return { ...base, ...overrides }
}

export function makeCapture(windows: CaptureWindow[], overrides: Partial<Capture> = {}): Capture {
  const base: Capture = {
    schemaVersion: '0.1',
    kind: 'polymarket-paper-capture',
    source: 'recorded',
    notice: '',
    capturedAt: '2026-12-10T00:00:00.000Z',
    start: '2026-12-09T00:00:00.000Z',
    end: '2026-12-10T00:00:00.000Z',
    family: 'btc-5m',
    expectedWindows: windows.length,
    config: {
      quoteAfterOpenSec: 5,
      stopQuotingBeforeCloseSec: 20,
      exitBeforeCloseSec: 15,
      quoteSizeShares: 10,
      quoteOffsetTicks: 1,
      tickSize: 0.01,
      minOrderSizeUsdc: 1,
      feeRate: 0.05,
    },
    platform: { feed: 'clob-market', protocol: 'v2', takerDelayMs: 150 },
    windows,
  }
  return { ...base, ...overrides }
}

export function settings(overrides: Partial<ReplaySettings> = {}): ReplaySettings {
  return { ...DEFAULT_REPLAY_SETTINGS, ...overrides }
}