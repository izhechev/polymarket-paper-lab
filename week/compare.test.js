import { describe, expect, it } from 'vitest'
import { matchedHours } from './compare.mjs'

const start = Date.parse('2026-12-12T10:00:00Z')
const hour = 3_600_000
const day = 24 * hour
const score = {
  base: { net: -0.2, holdNet: 0.1, fees: 0.0025 },
  conservative: { net: -0.5, holdNet: -0.1, fees: 0.01 },
}

function block(offset = 0) {
  return [5, 15, 60].flatMap(minutes => Array.from({ length: 60 / minutes }, (_, i) => {
    const startMs = start + offset * hour + i * minutes * 60_000
    const family = minutes === 60 ? '1h' : minutes + 'm'
    return { slug: `btc-updown-${family}-${startMs / 1000}`, minutes, startMs, score }
  }))
}

describe('matched hourly comparison', () => {
  it('sums after-fee totals and the hold case across identical hours', () => {
    const rows = [...block(), ...block(1)]
    const { total } = matchedHours(rows, start, start + 3 * hour, start + 2 * hour)
    expect(total).toMatchObject({ expectedHours: 3, endedHours: 2, matched: { hours: 2 } })
    expect(total.matched['5m']).toEqual({
      scored: 24, base: { net: -4.8, holdNet: 2.4, fees: 0.06 },
      conservative: { net: -12, holdNet: -2.4, fees: 0.24 },
    })
    expect(total.matched['15m']).toMatchObject({ scored: 8, base: { net: -1.6 } })
    expect(total.matched['1h']).toMatchObject({ scored: 2, conservative: { fees: 0.02 } })
  })

  it('excludes incomplete hours from every arm, preserving null until there is evidence', () => {
    const rows = block()
    for (const i of [0, 12, 16]) {
      const rest = rows.filter((_, n) => n !== i)
      for (const invalid of [null, { ...rows[i], score: null }, { ...rows[i], minutes: 30 },
        { ...rows[i], score: { base: score.base } }, { ...rows[i], startMs: rows[i].startMs + 1 },
        { ...rows[i], slug: 'btc-updown-60m-' + start / 1000 },
        { ...rows[i], score: { ...score, base: { ...score.base, net: Infinity } } },
        { ...rows[i], score: { ...score, conservative: { ...score.conservative, fees: -1 } } }]) {
        const { matched } = matchedHours([...rest, invalid], start, start + hour, start + hour).total
        expect(matched.hours).toBe(0)
        for (const family of ['5m', '15m', '1h']) {
          expect(matched[family]).toEqual({ scored: 0, base: null, conservative: null })
        }
      }
    }
  })

  it('deduplicates retries, upgrades pending rows and quarantines conflicting scores', () => {
    const a = block()
    const pending = { ...a[0], score: null }
    const rows = [pending, ...a, ...a, pending, ...block(1)]
    const compare = r => matchedHours(r, start, start + 2 * hour, start + 2 * hour)
    expect(compare(rows).total.matched.hours).toBe(2)
    const conflict = { ...a[0], score: { ...score, base: { ...score.base, holdNet: 1.1 } } }
    const result = compare([...rows, conflict, a[0], conflict])
    expect(result.conflicts).toBe(1)
    expect(result.total.matched.hours).toBe(1)
    expect(result.total.matched['5m'].scored).toBe(12)
  })

  it('rounds overlap inward and ignores unfinished or out-of-range hours', () => {
    const rows = [-1, 0, 1, 2, 3].flatMap(block)
    const from = start - 45 * 60_000
    const to = start + 3 * hour + 15 * 60_000
    const r = matchedHours(rows, from, to, start + 2 * hour - 1)
    expect(r.startMs).toBe(start)
    expect(r.endMs).toBe(start + 3 * hour)
    expect(r.total).toMatchObject({ expectedHours: 3, endedHours: 1, matched: { hours: 1 } })
    expect(matchedHours(rows, from, to, start - 1).total.endedHours).toBe(0)
    expect(matchedHours(rows, from, start + 1, to).days).toEqual([])
    expect(() => matchedHours([], to, from, start)).toThrow(RangeError)
    expect(() => matchedHours([], from, to, NaN)).toThrow(RangeError)
  })

  it('caps at seven days with 167 complete overlapping hours for the staggered launch', () => {
    const rows = Array.from({ length: 169 }, (_, i) => block(i)).flat()
    const end = start + 8 * day
    const full = matchedHours(rows, start, end, end)
    expect(full.days).toHaveLength(7)
    expect(full.total.matched.hours).toBe(168)
    expect(full.total.matched['5m'].scored).toBe(2016)
    expect(full.total.matched['15m'].scored).toBe(672)
    expect(full.days.every(d => d.matched.hours === 24)).toBe(true)
    const staggered = matchedHours(rows, start, Date.parse('2026-12-19T09:15:00Z'), end)
    expect(staggered.total.matched.hours).toBe(167)
    expect(staggered.days.at(-1).matched.hours).toBe(23)
    expect(JSON.parse(JSON.stringify(staggered))).toEqual(staggered)
  })
})
