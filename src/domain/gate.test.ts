import { describe, expect, it } from 'vitest'
import { evaluateGate } from './gate'
import { captureHealth, replayCapture } from './replay'
import { makeCapture, makeWindow, settings } from './test-helpers'
import type { Trade } from './types'

const through = (atMs: number, side: 'UP' | 'DOWN', size: number): Trade => ({
  atMs,
  side,
  direction: 'SELL',
  price: 0.49,
  size,
})

function pairedWindow(id: string) {
  return makeWindow({ id, trades: [through(20_000, 'UP', 40), through(25_000, 'DOWN', 40)] })
}

describe('evaluateGate', () => {
  it('labels a synthetic capture as sample regardless of result', () => {
    const capture = makeCapture([pairedWindow('a')], { source: 'synthetic' })
    const summary = replayCapture(capture, settings(), 'base')
    const gate = evaluateGate(capture, captureHealth(capture), summary)
    expect(gate.state).toBe('sample')
  })

  it('stops when coverage is below the gate', () => {
    const capture = makeCapture([pairedWindow('a')], { expectedWindows: 288 })
    const summary = replayCapture(capture, settings(), 'base')
    const gate = evaluateGate(capture, captureHealth(capture), summary)
    expect(gate.state).toBe('stop')
  })

  it('is inconclusive with too few filled attempts', () => {
    const capture = makeCapture([pairedWindow('a')])
    const summary = replayCapture(capture, settings(), 'base')
    const gate = evaluateGate(capture, captureHealth(capture), summary)
    expect(gate.state).toBe('inconclusive')
  })

  it('never advances on a single positive capture', () => {
    const windows = Array.from({ length: 40 }, (_, i) => pairedWindow(`w${i}`))
    const capture = makeCapture(windows)
    const summary = replayCapture(capture, settings(), 'base')
    expect(summary.net).toBeGreaterThan(0)
    const gate = evaluateGate(capture, captureHealth(capture), summary)
    expect(gate.state).toBe('inconclusive')
    expect(gate.state).not.toBe('advance')
  })
})
