/**
 * Polymarket fee formula, verified against the official fee page on
 * 2026-12-10: fee = C x feeRate x p x (1 - p). Makers pay zero trading fees.
 */
export function takerFee(shares: number, price: number, rate: number): number {
  if (shares <= 0 || price <= 0 || price >= 1 || rate <= 0) return 0
  return shares * rate * price * (1 - price)
}

/** Dollar fee at a given price for one share, used in the UI explainer. */
export function feePerShare(price: number, rate: number): number {
  return takerFee(1, price, rate)
}

/** Round money-like values to avoid binary floating point dust in displays. */
export function roundMoney(value: number, places = 8): number {
  const factor = 10 ** places
  return Math.round((value + Number.EPSILON) * factor) / factor
}
