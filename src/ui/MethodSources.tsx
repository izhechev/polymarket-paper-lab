import { BookOpen, Calculator, ExternalLink, ShieldAlert } from 'lucide-react'
import type { Provenance } from '@/domain/types'
import { WORKED_EXAMPLE } from '@/domain/example'
import { takerFee } from '@/domain/fees'
import { formatMoney, formatPct } from '@/domain/format'
import { ProvenanceTag, Card, CardHead } from './components'

interface Claim {
  kind: Provenance
  claim: string
  source: string
}

const CLAIMS: Claim[] = [
  {
    kind: 'verified',
    claim: 'Taker fee = C × rate × p × (1 − p); makers pay zero trading fee. Fee precision 5 dp.',
    source: 'docs.polymarket.com/trading/fees · checked 2026-12-10',
  },
  {
    kind: 'verified',
    claim: 'BTC 5m and 15m taker coefficient is 0.05; other crypto markets 0.01. Read feesEnabled / feeSchedule per market.',
    source: 'trading/fees + Gamma feeSchedule · checked 2026-12-10',
  },
  {
    kind: 'verified',
    claim: 'All orders are limit orders, EIP-712 signed, matched off-chain by an operator, settled on-chain.',
    source: 'concepts/order-lifecycle · checked 2026-12-10',
  },
  {
    kind: 'verified',
    claim: 'Market stream carries book / price_change events. From NEX (Dec 14) use epoch + seq to detect missed updates; book hash becomes "" on Dec 29.',
    source: 'market-data/realtime-data + changelog/predictions · checked 2026-12-10',
  },
  {
    kind: 'verified',
    claim: 'Scheduled, not yet confirmed live: NEX Dec 14; crypto taker delay 150 → 100 ms on Dec 18, 15:00–16:00 UTC.',
    source: 'changelog/predictions (Dec 9 entry) · checked 2026-12-10',
  },
  {
    kind: 'verified',
    claim: 'Maker rebates are 0% below $200k 30-day maker volume, then 3 / 7 / 10 / 15%. Base case assumes zero rebates and zero rewards.',
    source: 'programs/maker-rebates · checked 2026-12-10',
  },
  {
    kind: 'measured',
    claim: 'BTC 5m family survey: n = 158, median spread 2¢, top-of-book liquidity ≈ $4,655. Weekly 7d strike: 222 / 423 no-trade.',
    source: 'Research note survey, Dec 2026 (dated measurement)',
  },
  {
    kind: 'measured',
    claim: 'Read-only capture: 200.9 s, 246,494 records (~1,227 msg/s); /book p50 51 ms, p90 103 ms.',
    source: 'Research note capture, Dec 2026 (dated measurement)',
  },
  {
    kind: 'measured',
    claim: '47 ms median / 101 ms p90 was a rejected unauthenticated request. Authenticated acknowledgement, queue and fill latency are unmeasured.',
    source: 'Research note latency caveat (dated measurement)',
  },
  {
    kind: 'measured',
    claim: 'Inspected December 5m contracts resolve on a Chainlink 60 s TWAP; a tie resolves Up. Finding limited to those contracts.',
    source: 'Research note settlement inspection (dated measurement)',
  },
  {
    kind: 'assumption',
    claim: 'Replay defaults: queue ahead 18 shares, pair grace 10 s, cancel latency 250 ms, exit delay 150 ms. Conservative run doubles the queue.',
    source: 'Model defaults in this app, not findings',
  },
  {
    kind: 'assumption',
    claim: `Illustrative break-even completion ≈ ${formatPct(WORKED_EXAMPLE.breakEvenCompletion)} (one ${formatMoney(Math.abs(WORKED_EXAMPLE.oneSidedLoss), 5)} loss consumes ${WORKED_EXAMPLE.gainsPerLoss?.toFixed(2)} pair gains of ${formatMoney(WORKED_EXAMPLE.pairGain)}). Explicitly not an observed rate.`,
    source: 'Worked example derived from the engine (arithmetic, not data)',
  },
  {
    kind: 'unknown',
    claim: 'End-to-end authenticated latency. The 0.1 s target is not met; ≤ 1 s is not established.',
    source: 'Open research question',
  },
  {
    kind: 'unknown',
    claim: 'True queue position and fill probability, and whether two-sided quoting stays positive after costs across repeated independent captures.',
    source: 'Open research question',
  },
]

const SOURCES = [
  { title: 'Fees', url: 'https://docs.polymarket.com/trading/fees.md' },
  { title: 'Order lifecycle', url: 'https://docs.polymarket.com/concepts/order-lifecycle.md' },
  { title: 'Market making', url: 'https://docs.polymarket.com/trading/market-making.md' },
  { title: 'Real-time data', url: 'https://docs.polymarket.com/market-data/realtime-data.md' },
  { title: 'Market details', url: 'https://docs.polymarket.com/market-data/market-details.md' },
  { title: 'Resolution', url: 'https://docs.polymarket.com/concepts/resolution.md' },
  { title: 'Maker rebates', url: 'https://docs.polymarket.com/programs/maker-rebates.md' },
  { title: 'Predictions changelog', url: 'https://docs.polymarket.com/changelog/predictions.md' },
  { title: 'Docs index', url: 'https://docs.polymarket.com/llms.txt' },
]

const LIMITATIONS = [
  'A single 24-hour capture cannot establish profitability. The gate never advances on one run.',
  'The bundled capture is synthetic and clearly marked. It exercises the engine; it is not market data.',
  'Paper only: no wallet, no order signing, no trading, no private keys or secrets in this repo.',
  'The settlement finding is limited to the inspected December 5m contracts. Read other series per market.',
  'Latency measurements are unauthenticated and sit inside ~15 ms clock uncertainty.',
  'Scheduled protocol changes (NEX, taker delay, book hash) are dated announcements, not confirmed live behavior.',
]

export function MethodSources() {
  return (
    <div className="stack">
      <Card>
        <CardHead title="What we know, and how" icon={<BookOpen size={16} />} />
        <div className="card-body" style={{ paddingTop: 6 }}>
          <p className="section-desc" style={{ marginBottom: 14 }}>
            Every claim is labelled. Verified facts come from official docs checked on 2026-12-10;
            measurements are dated observations from the research notes; assumptions are model
            defaults; unknowns are open questions. Nothing here is a profitability claim.
          </p>
          <div style={{ overflowX: 'auto' }}>
            <table className="provenance-table">
              <thead>
                <tr>
                  <th>Label</th>
                  <th>Claim and source</th>
                </tr>
              </thead>
              <tbody>
                {CLAIMS.map((c, i) => (
                  <tr key={i}>
                    <td><ProvenanceTag kind={c.kind} /></td>
                    <td>
                      <div className="claim">{c.claim}</div>
                      <div className="src">{c.source}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </Card>

      <Card>
        <CardHead title="Worked example" icon={<Calculator size={16} />} action={<ProvenanceTag kind="assumption" />} />
        <div className="card-body">
          <p className="field-hint" style={{ marginBottom: 12 }}>
            Illustrative arithmetic derived from the engine — not data, not a result. Inputs: bid
            {' '}{WORKED_EXAMPLE.upBid} Up + {WORKED_EXAMPLE.downBid} Down, {WORKED_EXAMPLE.size} shares per side,
            exit at {WORKED_EXAMPLE.exitPrice}, taker rate {WORKED_EXAMPLE.feeRate}.
          </p>
          <div className="worked-example">
            <div className="we-line">
              <span className="we-label">Both sides fill &amp; merge</span>
              <span className="we-math">{WORKED_EXAMPLE.size} × (1 − {WORKED_EXAMPLE.upBid} − {WORKED_EXAMPLE.downBid}) = +{formatMoney(WORKED_EXAMPLE.pairGain)}</span>
            </div>
            <div className="we-line">
              <span className="we-label">One side exits at {WORKED_EXAMPLE.exitPrice}</span>
              <span className="we-math">{formatMoney(WORKED_EXAMPLE.size * WORKED_EXAMPLE.exitPrice)} − {formatMoney(takerFee(WORKED_EXAMPLE.size, WORKED_EXAMPLE.exitPrice, WORKED_EXAMPLE.feeRate), 5)} fee − {formatMoney(WORKED_EXAMPLE.size * WORKED_EXAMPLE.upBid)} = {formatMoney(WORKED_EXAMPLE.oneSidedLoss, 5)}</span>
            </div>
            <div className="we-line">
              <span className="we-label">Break-even completion</span>
              <span className="we-math">≈ {formatPct(WORKED_EXAMPLE.breakEvenCompletion)} · one loss consumes {WORKED_EXAMPLE.gainsPerLoss?.toFixed(2)} pair gains</span>
            </div>
          </div>
        </div>
      </Card>

      <div className="grid-2">
        <Card>
          <CardHead title="Official sources" icon={<ExternalLink size={16} />} />
          <div className="card-body">
            <div className="source-list">
              {SOURCES.map((s) => (
                <a key={s.url} className="source-item" href={s.url} target="_blank" rel="noreferrer noopener">
                  <ExternalLink size={15} />
                  <div>
                    <div className="s-title">{s.title}</div>
                    <div className="s-url">{s.url}</div>
                  </div>
                </a>
              ))}
            </div>
          </div>
        </Card>

        <Card>
          <CardHead title="Scope and limitations" icon={<ShieldAlert size={16} />} />
          <div className="card-body">
            <div className="limit-list">
              {LIMITATIONS.map((l, i) => (
                <div className="limit-item" key={i}>
                  <ShieldAlert size={15} />
                  <span>{l}</span>
                </div>
              ))}
            </div>
          </div>
        </Card>
      </div>
    </div>
  )
}