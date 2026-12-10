import { describe, expect, it } from 'vitest'
import { parseCapture, parseCaptureText } from './validate'
import { makeCapture, makeWindow } from './test-helpers'

describe('parseCapture', () => {
  it('accepts a well-formed capture', () => {
    const result = parseCapture(makeCapture([makeWindow()]))
    expect(result.ok).toBe(true)
  })

  it('rejects a wrong schema version', () => {
    const result = parseCapture({ ...makeCapture([makeWindow()]), schemaVersion: '9.9' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('schemaVersion')
  })

  it('rejects duplicate window ids', () => {
    const a = makeWindow({ id: 'dup' })
    const b = makeWindow({ id: 'dup' })
    const result = parseCapture(makeCapture([a, b]))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('duplicate')
  })

  it('rejects an expected count smaller than the window list', () => {
    const result = parseCapture(makeCapture([makeWindow(), makeWindow({ id: 'b' })], { expectedWindows: 1 }))
    expect(result.ok).toBe(false)
  })

  it('rejects an out-of-range price', () => {
    const w = makeWindow({ quote: { upBid: 1.5, downBid: 0.49, size: 10 } })
    const result = parseCapture(makeCapture([w]))
    expect(result.ok).toBe(false)
  })

  it('rejects a non-object', () => {
    expect(parseCapture(null).ok).toBe(false)
    expect(parseCapture([]).ok).toBe(false)
    expect(parseCapture('x').ok).toBe(false)
  })
})

describe('parseCaptureText', () => {
  it('reports invalid JSON distinctly from invalid schema', () => {
    const bad = parseCaptureText('{not json')
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error).toContain('not valid JSON')
  })

  it('parses a serialized capture', () => {
    const text = JSON.stringify(makeCapture([makeWindow()]))
    expect(parseCaptureText(text).ok).toBe(true)
  })
})