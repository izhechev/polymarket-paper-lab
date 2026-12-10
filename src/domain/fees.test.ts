import { describe, expect, it } from 'vitest'
import { feePerShare, roundMoney, takerFee } from './fees'

describe('takerFee', () => {
  it('matches the official formula C x rate x p x (1-p)', () => {
    // 10 shares at 0.45 with the BTC 5m rate 0.05.
    expect(takerFee(10, 0.45, 0.05)).toBeCloseTo(10 * 0.05 * 0.45 * 0.55, 10)
  })

  it('is zero for makers (rate 0)', () => {
    expect(takerFee(10, 0.49, 0)).toBe(0)
  })

  it('is zero at the price boundaries and for non-positive size', () => {
    expect(takerFee(10, 0, 0.05)).toBe(0)
    expect(takerFee(10, 1, 0.05)).toBe(0)
    expect(takerFee(0, 0.5, 0.05)).toBe(0)
    expect(takerFee(-5, 0.5, 0.05)).toBe(0)
  })

  it('peaks at p = 0.5', () => {
    expect(feePerShare(0.5, 0.05)).toBeGreaterThan(feePerShare(0.45, 0.05))
    expect(feePerShare(0.5, 0.05)).toBeCloseTo(0.0125, 10)
  })
})

describe('roundMoney', () => {
  it('removes binary floating point dust', () => {
    expect(roundMoney(0.1 + 0.2)).toBe(0.3)
  })
})