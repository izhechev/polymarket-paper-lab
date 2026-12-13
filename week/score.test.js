// Run with node_modules/.bin/vitest run --config vite.config.ts week/score.test.js
import { describe, expect, it } from 'vitest'
import { makeWindow } from '../src/domain/test-helpers.ts'
import { scoreWindow, summarize } from './score.js'

const start = Date.parse('2026-12-10T19:15:00Z')
const minute = 60_000
const day = 1440 * minute
const up = { side: 'UP', direction: 'SELL', price: 0.49, size: 28, atMs: 6_000 }
const down = { ...up, side: 'DOWN', size: 23, atMs: 7_000 }
const example = makeWindow({ trades: [up, down] })
const score = scoreWindow(example)

describe('market replay', () => {
  it('does not count buys as sales, queue consumption or a cancellation trigger', () => {
    const buy = { ...up, direction: 'BUY', price: 0.48, size: 46 }
    const atQueue = { ...up, size: 18, atMs: 7_000 }
    const delayedSell = { ...down, size: 46, atMs: 28_000 }
    const noFill = scoreWindow(makeWindow({ trades: [buy, atQueue] }))
    const oneSided = scoreWindow(makeWindow({ trades: [buy, delayedSell] }))
    for (const mode of ['base', 'conservative']) {
      expect(noFill[mode]).toMatchObject({ noFill: 1, net: 0 })
      expect(oneSided[mode]).toMatchObject({ oneSided: 1, paired: 0 })
      expect(oneSided[mode].holdNet).toBeCloseTo(-4.9)
    }
  })

  it('keeps directionless eligible trades out of the scored market count', () => {
    const legacy = { ...up }
    delete legacy.direction
    for (const trade of [legacy, { ...up, direction: null }, { ...up, direction: 'UNKNOWN' }]) {
      expect(scoreWindow(makeWindow({ trades: [trade] }))).toBeNull()
    }
  })

  it('uses the original queues and handles partial pairs, delayed sale fees and holding', () => {
    expect(score.base).toMatchObject({ paired: 1, oneSided: 0, noFill: 0, fees: 0.0616 })
    expect(score.base.pairSpread).toBeCloseTo(0.10)
    expect(score.base.unpairedNet).toBeCloseTo(-0.3116)
    expect(score.base.net).toBeCloseTo(-0.2116)
    expect(score.base.holdNet).toBeCloseTo(2.65)
    expect(scoreWindow({ ...example, outcome: 'DOWN' }).base.holdNet).toBeCloseTo(-2.35)
    expect(score.conservative).toMatchObject({ paired: 0, oneSided: 0, noFill: 1, net: 0, holdNet: 0 })
  })

  it('respects 15m relative timestamps and actual post-delay liquidity', () => {
    const slug = `btc-updown-15m-${start / 1000}`
    const window = makeWindow({
      slug, id: slug, startsAt: new Date(start).toISOString(), endsAt: new Date(start + 15 * minute).toISOString(),
      trades: [{ ...up, atMs: 840_000, size: 46 }],
      exit: { ...example.exit, atMs: 885_000 },
    })
    const both = scoreWindow(window)
    expect(both.base).toEqual(both.conservative)
    expect(both.base.oneSided).toBe(1)
    expect(both.base.net).toBeCloseTo(-0.6232)
    window.exit.afterDelay = { upBids: [], downBids: [] }
    expect(scoreWindow(window).base.net).toBeCloseTo(5.1)
  })

  it('never counts unknown outcomes, bad feeds, missing exit depth or corrupt trades as a zero', () => {
    for (const patch of [
      { outcome: null }, { outcome: 'unknown' }, { health: { status: 'uncertain' } },
      { exit: { ...example.exit, afterDelay: undefined } }, { trades: [{ ...up, price: NaN }] },
    ]) expect(scoreWindow({ ...example, ...patch })).toBeNull()
  })
})

function row(minutes, offset, result = score) {
  const startMs = start + minute * offset
  return { slug: `btc-updown-${minutes}m-${startMs / 1000}`, minutes, startMs, score: result }
}

describe('seven-day comparison', () => {
  it('does not score future windows and deduplicates pending, reprocessed and resolved rows', () => {
    const rows = [
      row(5, 0, null), row(5, 0), row(5, 0), row(5, 0, null), row(5, 5, null), row(5, 10),
      row(15, 0), row(5, -5), row(5, 1), { ...row(5, 5), slug: row(5, 10).slug },
    ]
    const report = summarize(rows, start, start + 14 * minute)
    expect(report.total.raw['5m']).toMatchObject({ expected: 2016, ended: 2, captured: 2, scored: 1 })
    expect(report.total.raw['15m']).toMatchObject({ expected: 672, ended: 0, captured: 0, scored: 0, base: null })
    expect(report.total.matched.blocks).toBe(0)
    expect(report.days[1].raw['5m'].ended).toBe(0)
    expect(() => summarize([], start + minute)).toThrow(RangeError)
  })

  it('uses only blocks with four scored windows for the matched comparison', () => {
    const rows = [
      row(5, 0), row(5, 5), row(5, 10), row(15, 0),
      row(5, 15), row(5, 20, null), row(5, 25), row(15, 15),
      row(5, 30), row(5, 35), row(5, 40),
    ]
    const { raw, matched } = summarize(rows, start, start + day).total
    expect(raw['5m']).toMatchObject({ captured: 9, scored: 8 })
    expect(raw['15m']).toMatchObject({ captured: 2, scored: 2 })
    expect(matched.blocks).toBe(1)
    expect(matched['5m']).toMatchObject({ scored: 3, base: { net: -0.6348 }, conservative: { noFill: 3 } })
    expect(matched['15m']).toMatchObject({ scored: 1, base: { net: -0.2116 }, conservative: { noFill: 1 } })
  })

  it('rejects conflicting duplicate scores and invalid numbers', () => {
    const rows = [row(5, 0), row(5, 0, scoreWindow(makeWindow())), row(5, 0),
      row(5, 5, { ...score, base: { ...score.base, fees: NaN } })]
    const report = summarize(rows, start, start + day)
    expect(report.conflicts).toBe(1)
    expect(report.total.raw['5m']).toMatchObject({ captured: 2, scored: 0, base: null })
  })

  it('produces exactly seven contiguous periods and a bounded report over the full schedule', () => {
    const rows = []
    for (let t = 0; t <= 7 * 1440; t += 5) {
      rows.push(row(5, t))
      if (t % 15 === 0) rows.push(row(15, t))
    }
    const report = summarize(rows, start, start + 8 * day)
    expect(report.total.matched.blocks).toBe(672)
    expect(report.total.raw['5m'].base.net).toBeCloseTo(-0.2116 * 2016)
    expect(report.days).toHaveLength(7)
    report.days.forEach((d, i) => {
      expect(d.startMs).toBe(start + i * day)
      expect(d.endMs).toBe(d.startMs + day)
      expect(d.matched.blocks).toBe(96)
      expect(d.raw['5m'].captured).toBe(288)
    })
    expect(JSON.stringify(report).length).toBeLessThan(60_000)
  })
})
