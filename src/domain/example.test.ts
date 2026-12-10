import { describe, expect, it } from 'vitest'
import { WORKED_EXAMPLE } from './example'

describe('WORKED_EXAMPLE (single source of truth)', () => {
  it('derives +0.20 when both sides fill and merge', () => {
    expect(WORKED_EXAMPLE.pairGain).toBeCloseTo(0.2, 8)
  })

  it('derives -0.52375 when one side exits at 0.45', () => {
    expect(WORKED_EXAMPLE.oneSidedLoss).toBeCloseTo(-0.52375, 8)
  })

  it('derives a break-even completion near 72.4%', () => {
    expect(WORKED_EXAMPLE.breakEvenCompletion).toBeCloseTo(0.7237, 3)
  })

  it('shows one loss consumes about 2.62 pair gains', () => {
    expect(WORKED_EXAMPLE.gainsPerLoss).toBeCloseTo(2.61875, 4)
  })
})