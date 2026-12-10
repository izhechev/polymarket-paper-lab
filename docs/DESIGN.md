# Design Document — Polymarket Paper Lab

Status: research tool, paper only. Updated 2026-12-10.
Companion to the README. This doc records the architecture, the UI plan, and the
sourced fact / measurement / assumption / unknown table that the UI reflects.

## 1. Purpose and posture

The experiment asks whether a two-sided BTC five-minute market-making quote
stays positive after realistic queue, partial-fill, cancellation, fee and
one-sided-exit modeling. The tool is a deterministic replay engine plus a UI.

Honesty posture, carried from the research notes:

- No profit guarantee. Profitability is unproven.
- The 0.1 s end-to-end latency target is not met; ≤ 1 s is not established.
- A single 24-hour capture cannot establish profitability.
- The bundled capture is synthetic and clearly marked.

## 2. Architecture

Pure engine, thin UI. The engine is framework-free and unit-tested so the fill
model and the provenance labels stay auditable.

```
capture JSON
  -> validate.ts        strict parse, precise error paths
  -> replay.ts          captureHealth + replayCapture(settings, runKind)
  -> gate.ts            risk gate over health + summary
  -> App.tsx            sections + states
```

- `domain/types.ts` — capture and replay contracts, defaults, gate thresholds.
- `domain/fees.ts` — official taker fee `C x rate x p x (1-p)`; makers pay 0.
- `domain/replay.ts` — the fill/exit model (section 3).
- `domain/gate.ts` — never advances on one capture.
- `domain/validate.ts` — rejects bad schema, duplicate ids, out-of-range prices.
- `domain/format.ts` — money/shares/percent/UTC formatting.
- `ui/*` — components, results table, method/sources.
- `scripts/generate-sample.mjs` — deterministic synthetic capture (fixed seed).

Stack: Vite + React 19 + TypeScript, hand-rolled CSS tokens, lucide-react icons,
Archivo Variable + IBM Plex Mono (Latin only). No backend, no chart library, no
wallet/signing/trading code, no secrets.

## 3. Fill and exit model

Rules implemented in `replay.ts`, each covered by a test:

1. Reserve cash for both bids: `size x (upBid + downBid)`. No pre-split.
2. A print fills only if `price <= bid` (a touch above the bid is not a fill)
   and only after the estimated queue ahead is consumed.
3. Partial fills allowed by default; when disabled a print must fill the whole
   remaining size.
4. After the first fill, the other side is cancelled at
   `firstFill + pairGrace + cancelLatency`; later prints cannot fill it.
5. Prints before quote placement or after the exit moment are ignored.
6. Merge only equal filled quantities: `pairs = min(upFilled, downFilled)`.
   The remainder is directional exposure.
7. Exit the residual against executable bid depth. With `exitDelayMs > 0` the
   engine uses the `afterDelay` snapshot; if it is missing the window is
   excluded rather than priced at a guess.
8. Unsold residual settles at 1 if it matches the official outcome, else 0.
9. Spread counted once: `pairs x (1 - upBid - downBid)`.
10. Net = pairs + exitProceeds + settlementProceeds - exitFees - entryCost.
    Entry (maker) fills pay no fee; exits are taker. Charged fees round to 5 dp.
11. Conservative run doubles the queue ahead. Required, not optional.
12. Exclusions: uncertain feed, missing outcome, zero/invalid quote, missing
    after-delay depth for a delayed exit.

Break-even completion is window-level:
`avgLossPerOneSided / (avgGainPerPaired + avgLossPerOneSided)`. It is arithmetic
from a capture, not an observed market rate.

## 4. UI plan

Visual direction DORFic: bright daylight, white/light-grey surfaces, orange-red
accent, restrained blue, crisp 1px lines, subtle tech grid. Credible research
tool, not a decorative mockup.

Sections: Status/active experiment · Capture (setup + health) · Market (book +
fees) · Replay controls · Results · Method/sources.

States: empty (load panel), loading (skeleton), error (precise parser message),
ready (full data). Sample data always labelled. Responsive at 375/768/1280/1920.

## 5. Sourced fact table

Labels: **verified** = official docs checked 2026-12-10; **measured** = dated
observation from the research notes; **assumption** = model default;
**unknown** = open question.

| Label | Claim | Source |
| --- | --- | --- |
| verified | Taker fee `C x rate x p x (1-p)`; maker trading fee 0; precision 5 dp | trading/fees |
| verified | BTC 5m/15m coefficient 0.05; other crypto 0.01; read per market | trading/fees + Gamma feeSchedule |
| verified | All orders are limit orders, EIP-712 signed, matched off-chain, settled on-chain | concepts/order-lifecycle |
| verified | Market stream book/price_change; from NEX use epoch+seq; book hash -> "" Dec 29 | market-data/realtime-data + changelog |
| verified | Scheduled: NEX Dec 14; crypto taker delay 150->100 ms Dec 18 15:00-16:00 UTC | changelog/predictions (Dec 9) |
| verified | Maker rebates 0% under $200k 30-day volume, then 3/7/10/15% | programs/maker-rebates |
| measured | 5m survey n=158, spread 2c, liquidity ~$4,655; weekly 7d 222/423 no-trade | Research note survey, Dec 2026 |
| measured | Capture 200.9 s, 246,494 records (~1,227 msg/s); /book p50 51 ms p90 103 ms | Research note capture |
| measured | 47 ms median / 101 ms p90 was a rejected unauthenticated request | Research note latency caveat |
| measured | Inspected Dec 5m contracts resolve on Chainlink 60 s TWAP; tie -> Up (limited) | Research note settlement inspection |
| measured | Complement arbitrage 0 episodes >=5 shares; lead-lag peak \|r\| 0.075 at 0 lag | Research note |
| assumption | Queue 18 sh, grace 10 s, cancel 250 ms, exit delay 150 ms; conservative doubles queue | Model defaults |
| assumption | Zero rebates/rewards in base case | Model default |
| assumption | Break-even completion ~72.4% (0.52375 loss consumes 2.62 gains of 0.20) | Design note worked example |
| unknown | End-to-end authenticated latency; 0.1 s not met, <=1 s not established | Open question |
| unknown | True queue position / fill probability; profitability across repeated captures | Open question |

### Worked example (illustrative, not observed)

10 pUSD reserved, bids 10 Up + 10 Down at 0.49.

- Both fill: merge 10 pairs -> +0.20.
- One side (10 Up) exits at 0.45: proceeds 4.50, fee `10 x 0.05 x 0.45 x 0.55 =
  0.12375`, entry 4.90 -> net -0.52375.
- One loss consumes 2.62 pair gains; break-even completion ~72.4%.

## 6. Official sources

- https://docs.polymarket.com/trading/fees.md
- https://docs.polymarket.com/concepts/order-lifecycle.md
- https://docs.polymarket.com/trading/market-making.md
- https://docs.polymarket.com/market-data/realtime-data.md
- https://docs.polymarket.com/market-data/market-details.md
- https://docs.polymarket.com/concepts/resolution.md
- https://docs.polymarket.com/programs/maker-rebates.md
- https://docs.polymarket.com/changelog/predictions.md
- https://docs.polymarket.com/llms.txt

## 7. Largest open question

Whether two-sided quoting stays positive after costs across repeated,
independent captures — and the true authenticated queue/fill latency that the
current unauthenticated measurements cannot establish. The next implementation
step is the read-only collector that produces real `recorded` captures with
per-window fee schedules and epoch/seq gap detection.