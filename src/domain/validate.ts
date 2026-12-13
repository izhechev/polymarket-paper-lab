import type {
  Capture,
  CapturePlatform,
  CaptureWindow,
  DepthLevel,
  Outcome,
  Side,
  Trade,
  WindowBook,
  WindowExit,
  WindowHealth,
} from './types'
import { CAPTURE_SCHEMA_VERSION } from './types'

export type ParseResult =
  | { ok: true; capture: Capture }
  | { ok: false; error: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fail(path: string, message: string): never {
  throw new Error(`${path}: ${message}`)
}

function numberAt(value: unknown, path: string, min = -Infinity, max = Infinity): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(path, 'expected a finite number')
  if (value < min || value > max) fail(path, `expected between ${min} and ${max}`)
  return value
}

function stringAt(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim() === '') fail(path, 'expected a non-empty string')
  return value
}

function booleanAt(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') fail(path, 'expected a boolean')
  return value
}

function dateAt(value: unknown, path: string): string {
  const text = stringAt(value, path)
  if (Number.isNaN(new Date(text).getTime())) fail(path, 'expected an ISO date')
  return text
}

function depthAt(value: unknown, path: string): DepthLevel[] {
  if (!Array.isArray(value)) fail(path, 'expected an array of levels')
  return value.map((level, index) => {
    if (!isRecord(level)) fail(`${path}[${index}]`, 'expected an object')
    return {
      price: numberAt(level.price, `${path}[${index}].price`, 0, 1),
      size: numberAt(level.size, `${path}[${index}].size`, 0),
    }
  })
}

function healthAt(value: unknown, path: string): WindowHealth {
  if (!isRecord(value)) fail(path, 'expected an object')
  const status = stringAt(value.status, `${path}.status`)
  if (status !== 'ok' && status !== 'uncertain') {
    fail(`${path}.status`, 'expected "ok" or "uncertain"')
  }
  return {
    status,
    reconnects: numberAt(value.reconnects, `${path}.reconnects`, 0),
    sequenceGap: booleanAt(value.sequenceGap, `${path}.sequenceGap`),
    feedGapMs: numberAt(value.feedGapMs, `${path}.feedGapMs`, 0),
    ...(typeof value.note === 'string' ? { note: value.note } : {}),
  }
}

function bookAt(value: unknown, path: string): WindowBook {
  if (!isRecord(value)) fail(path, 'expected an object')
  return {
    tickSize: numberAt(value.tickSize, `${path}.tickSize`, 0.00001, 1),
    minOrderSizeUsdc: numberAt(value.minOrderSizeUsdc, `${path}.minOrderSizeUsdc`, 0.00001),
    feeRate: numberAt(value.feeRate, `${path}.feeRate`, 0, 1),
  }
}

function exitAt(value: unknown, path: string): WindowExit {
  if (!isRecord(value)) fail(path, 'expected an object')
  const exit: WindowExit = {
    atMs: numberAt(value.atMs, `${path}.atMs`, 0),
    upBids: depthAt(value.upBids, `${path}.upBids`),
    downBids: depthAt(value.downBids, `${path}.downBids`),
  }
  if (value.afterDelay !== undefined) {
    if (!isRecord(value.afterDelay)) fail(`${path}.afterDelay`, 'expected an object')
    exit.afterDelay = {
      upBids: depthAt(value.afterDelay.upBids, `${path}.afterDelay.upBids`),
      downBids: depthAt(value.afterDelay.downBids, `${path}.afterDelay.downBids`),
    }
  }
  return exit
}

function windowAt(value: unknown, path: string): CaptureWindow {
  if (!isRecord(value)) fail(path, 'expected an object')

  const quote = value.quote
  if (!isRecord(quote)) fail(`${path}.quote`, 'expected an object')

  const outcome = value.outcome
  if (outcome !== 'UP' && outcome !== 'DOWN' && outcome !== null) {
    fail(`${path}.outcome`, 'expected "UP", "DOWN" or null')
  }

  if (!Array.isArray(value.trades)) fail(`${path}.trades`, 'expected an array')
  const trades = value.trades.map((trade, index): Trade => {
    if (!isRecord(trade)) fail(`${path}.trades[${index}]`, 'expected an object')
    const side = stringAt(trade.side, `${path}.trades[${index}].side`)
    if (side !== 'UP' && side !== 'DOWN') {
      fail(`${path}.trades[${index}].side`, 'expected "UP" or "DOWN"')
    }
    return {
      atMs: numberAt(trade.atMs, `${path}.trades[${index}].atMs`, 0),
      side: side as Side,
      direction: trade.direction === 'BUY' || trade.direction === 'SELL' ? trade.direction : null,
      price: numberAt(trade.price, `${path}.trades[${index}].price`, 0, 1),
      size: numberAt(trade.size, `${path}.trades[${index}].size`, 0),
    }
  })

  return {
    id: stringAt(value.id, `${path}.id`),
    slug: stringAt(value.slug, `${path}.slug`),
    startsAt: dateAt(value.startsAt, `${path}.startsAt`),
    endsAt: dateAt(value.endsAt, `${path}.endsAt`),
    outcome: outcome as Outcome | null,
    quoteAtMs: numberAt(value.quoteAtMs, `${path}.quoteAtMs`, 0),
    quote: {
      upBid: numberAt(quote.upBid, `${path}.quote.upBid`, 0, 1),
      downBid: numberAt(quote.downBid, `${path}.quote.downBid`, 0, 1),
      size: numberAt(quote.size, `${path}.quote.size`, 0),
    },
    trades,
    exit: exitAt(value.exit, `${path}.exit`),
    health: healthAt(value.health, `${path}.health`),
    book: bookAt(value.book, `${path}.book`),
  }
}

function platformAt(value: unknown, path: string): CapturePlatform {
  if (!isRecord(value)) fail(path, 'expected an object')
  const feed = stringAt(value.feed, `${path}.feed`)
  if (feed !== 'clob-market') fail(`${path}.feed`, 'expected "clob-market"')
  const protocol = stringAt(value.protocol, `${path}.protocol`)
  if (protocol !== 'ctf-v1' && protocol !== 'v2' && protocol !== 'mixed') {
    fail(`${path}.protocol`, 'expected "ctf-v1", "v2" or "mixed"')
  }
  return {
    feed,
    protocol,
    takerDelayMs: numberAt(value.takerDelayMs, `${path}.takerDelayMs`, 0),
    ...(typeof value.note === 'string' ? { note: value.note } : {}),
  }
}

export function parseCapture(value: unknown): ParseResult {
  try {
    if (!isRecord(value)) fail('capture', 'expected a JSON object')
    if (value.schemaVersion !== CAPTURE_SCHEMA_VERSION) {
      fail('capture.schemaVersion', `expected "${CAPTURE_SCHEMA_VERSION}"`)
    }
    if (value.kind !== 'polymarket-paper-capture') {
      fail('capture.kind', 'expected "polymarket-paper-capture"')
    }
    const source = stringAt(value.source, 'capture.source')
    if (source !== 'synthetic' && source !== 'recorded') {
      fail('capture.source', 'expected "synthetic" or "recorded"')
    }
    if (value.family !== 'btc-5m') fail('capture.family', 'expected "btc-5m"')

    const config = value.config
    if (!isRecord(config)) fail('capture.config', 'expected an object')

    if (!Array.isArray(value.windows)) fail('capture.windows', 'expected an array')
    if (value.windows.length > 5_000) fail('capture.windows', 'more than 5,000 windows')
    const windows = value.windows.map((window, index) => windowAt(window, `capture.windows[${index}]`))

    const ids = new Set<string>()
    for (const window of windows) {
      if (ids.has(window.id)) fail('capture.windows', `duplicate window id "${window.id}"`)
      ids.add(window.id)
    }

    const expectedWindows = numberAt(value.expectedWindows, 'capture.expectedWindows', 1, 5_000)
    if (windows.length > expectedWindows) {
      fail('capture.expectedWindows', 'cannot be smaller than the number of windows')
    }

    const capture: Capture = {
      schemaVersion: CAPTURE_SCHEMA_VERSION,
      kind: 'polymarket-paper-capture',
      source,
      notice: typeof value.notice === 'string' ? value.notice : '',
      capturedAt: dateAt(value.capturedAt, 'capture.capturedAt'),
      start: dateAt(value.start, 'capture.start'),
      end: dateAt(value.end, 'capture.end'),
      family: 'btc-5m',
      expectedWindows,
      config: {
        quoteAfterOpenSec: numberAt(config.quoteAfterOpenSec, 'capture.config.quoteAfterOpenSec', 0),
        stopQuotingBeforeCloseSec: numberAt(
          config.stopQuotingBeforeCloseSec,
          'capture.config.stopQuotingBeforeCloseSec',
          0,
        ),
        exitBeforeCloseSec: numberAt(config.exitBeforeCloseSec, 'capture.config.exitBeforeCloseSec', 0),
        quoteSizeShares: numberAt(config.quoteSizeShares, 'capture.config.quoteSizeShares', 0),
        quoteOffsetTicks: numberAt(config.quoteOffsetTicks, 'capture.config.quoteOffsetTicks', 0),
        tickSize: numberAt(config.tickSize, 'capture.config.tickSize', 0.00001, 1),
        minOrderSizeUsdc: numberAt(config.minOrderSizeUsdc, 'capture.config.minOrderSizeUsdc', 0),
        feeRate: numberAt(config.feeRate, 'capture.config.feeRate', 0, 1),
      },
      platform: platformAt(value.platform, 'capture.platform'),
      windows,
    }

    if (new Date(capture.end).getTime() <= new Date(capture.start).getTime()) {
      fail('capture.end', 'must be after capture.start')
    }

    return { ok: true, capture }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'The file is not a valid capture.',
    }
  }
}

export function parseCaptureText(text: string): ParseResult {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { ok: false, error: 'The file is not valid JSON.' }
  }
  return parseCapture(value)
}
