/**
 * Polymarket fee formula, verified against the official fee page on
 * 2026-12-10: fee = C x feeRate x p x (1 - p). Makers pay zero trading fees.
 * The fee page specifies fees are rounded to 5 decimal places (min 0.00001
 * USDC; anything smaller rounds to zero), so the charged fee is rounded here.
 */
export function takerFee(shares: number, price: number, rate: number): number {
  if (shares <= 0 || price <= 0 || price >= 1 || rate <= 0) return 0
  const raw = shares * rate * price * (1 - price)
  return Math.round((raw + Number.EPSILON) * 1e5) / 1e5
}

/**
 * Unrounded per-share fee rate at a price, for display in the explainer.
 * The charged fee for a quantity uses takerFee (which rounds to 5 dp).
 */
export function feePerShare(price: number, rate: number): number {
  if (price <= 0 || price >= 1 || rate <= 0) return 0
  return rate * price * (1 - price)
}

/** Round money-like values to avoid binary floating point dust in displays. */
export function roundMoney(value: number, places = 8): number {
  const factor = 10 ** places
  return Math.round((value + Number.EPSILON) * factor) / factor
}
