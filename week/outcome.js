/** Gamma encodes outcomes/outcomePrices as JSON strings; accept arrays too. */
export function parseGammaArray(value) {
  if (Array.isArray(value)) return value
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value)
      return Array.isArray(parsed) ? parsed : null
    } catch {
      return null
    }
  }
  return null
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Decide the official winner from a Gamma market object.
 * Returns { outcome: 'UP' | 'DOWN' | null, reason }.
 * A non-null outcome requires: exact slug match, a resolved status
 * (v2 `resolutionStatus` or v1 `umaResolutionStatus`), terminal prices
 * (exactly one 1, everything else 0), labels that include Up/Down, and no
 * contradiction with the event finalPrice/priceToBeat cross-check.
 */
export function outcomeFromGammaMarket(market, expectedSlug) {
  if (!isRecord(market)) return { outcome: null, reason: 'malformed market payload' }
  if (market.slug !== expectedSlug) {
    return { outcome: null, reason: `slug mismatch (got ${String(market.slug)})` }
  }

  const resolvedVia =
    market.resolutionStatus === 'resolved'
      ? 'resolutionStatus'
      : market.umaResolutionStatus === 'resolved'
        ? 'umaResolutionStatus'
        : null
  if (resolvedVia === null) {
    const status = market.resolutionStatus ?? market.umaResolutionStatus ?? 'unknown'
    return { outcome: null, reason: `not resolved (status: ${status})` }
  }

  const outcomes = parseGammaArray(market.outcomes)
  const pricesRaw = parseGammaArray(market.outcomePrices)
  if (!outcomes || !pricesRaw || outcomes.length !== pricesRaw.length || outcomes.length < 2) {
    return { outcome: null, reason: 'malformed outcomes/outcomePrices' }
  }

  const labels = outcomes.map((label) => String(label).trim().toLowerCase())
  const upIndex = labels.indexOf('up')
  const downIndex = labels.indexOf('down')
  if (upIndex < 0 || downIndex < 0) {
    return { outcome: null, reason: `unexpected outcome labels: ${outcomes.join(', ')}` }
  }

  const prices = pricesRaw.map((price) => Number(price))
  if (prices.some((price) => !Number.isFinite(price))) {
    return { outcome: null, reason: 'non-numeric outcomePrices' }
  }
  const winners = prices.filter((price) => price === 1).length
  const losers = prices.filter((price) => price === 0).length
  if (winners !== 1 || losers !== prices.length - 1) {
    return { outcome: null, reason: `non-terminal prices: ${pricesRaw.join(', ')}` }
  }

  const winnerIndex = prices.indexOf(1)
  const outcome = winnerIndex === upIndex ? 'UP' : winnerIndex === downIndex ? 'DOWN' : null
  if (outcome === null) {
    return { outcome: null, reason: `unmapped winner label: ${outcomes[winnerIndex]}` }
  }

  // Cross-check against the event's final TWAP prices when present:
  // finalPrice >= priceToBeat resolves Up (ties go Up).
  const meta = market.events?.[0]?.eventMetadata ?? market.eventMetadata
  const finalPrice = Number(meta?.finalPrice)
  const priceToBeat = Number(meta?.priceToBeat)
  if (Number.isFinite(finalPrice) && Number.isFinite(priceToBeat)) {
    const expected = finalPrice >= priceToBeat ? 'UP' : 'DOWN'
    if (expected !== outcome) {
      return {
        outcome: null,
        reason: `eventMetadata contradiction (finalPrice ${finalPrice} vs priceToBeat ${priceToBeat} implies ${expected})`,
      }
    }
  }

  return {
    outcome,
    reason:
      `resolved (${resolvedVia}=resolved), terminal prices [${pricesRaw.join(', ')}] ` +
      `map "${outcomes[winnerIndex]}" -> ${outcome}`,
  }
}
