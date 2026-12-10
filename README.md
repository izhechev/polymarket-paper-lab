# Polymarket Paper Lab

A read-only, **paper-only** research workbench for one question:

> Does two-sided BTC five-minute market making stay positive after realistic
> queue, partial-fill, cancellation, fee and one-sided-exit modeling?

It is a deterministic replay engine plus a polished UI. **No wallet, no order
signing, no trading, no private keys, no secrets.** A single 24-hour capture
cannot establish profitability, and the tool never claims otherwise.

![status](https://img.shields.io/badge/status-research-orange) ![paper](https://img.shields.io/badge/mode-paper--only-green)

## What it does

- Loads a **capture**: a plain JSON document of consecutive BTC 5-minute windows
  (quotes, trades, exit depth, feed health, per-market fee schedule).
- Runs a **pure, deterministic replay**: reserve cash for both bids, fill only
  after the estimated queue clears, merge equal Up/Down quantities, exit
  unmatched shares against executable bid depth after a delay, carry any
  residual to official settlement, count the spread once through execution prices.
- Reports paired / one-sided / no-fill / excluded windows, exit costs, peak
  reserved cash, net paper P&L, completion vs an illustrative break-even rate.
- Labels every claim **verified / measured / assumption / unknown**.
- Ships a clearly marked **synthetic sample** so the engine and UI can be
  exercised without a collector. The sample is not market data.

## Quick start

```bash
npm install
npm run dev        # http://localhost:5173
```

Open the app, click **Load sample capture**, and explore. Attach your own
capture JSON with **Attach capture JSON** (parsed in-browser; nothing uploaded).

```bash
npm run typecheck  # tsc -b
npm run lint       # oxlint
npm test           # vitest (37 engine tests)
npm run build      # production build to dist/
npm run preview    # serve the build
npm run sample     # regenerate public/sample-capture.json (fixed seed)
```

Requires Node 20+ (developed on Node 24).

## Stack

Vite + React 19 + TypeScript, hand-rolled CSS design tokens, `lucide-react`
icons, Archivo Variable + IBM Plex Mono (Latin subsets only). No chart library,
no dark dashboard, no backend. The replay math lives in `src/domain` and is
framework-free and unit-tested; the UI is a thin shell over it.

Why: the deliverable is a credible research tool, not a decorative mockup. A
small, maintainable frontend with a pure, tested engine keeps the honest parts
(the fill model and the provenance labels) auditable.

## Architecture

```
src/
  domain/            pure, framework-free, unit-tested
    types.ts         capture + replay contracts, defaults, gate thresholds
    fees.ts          official taker fee formula C x rate x p x (1-p)
    replay.ts        captureHealth + replayCapture (base / conservative)
    gate.ts          risk gate; never advances on one capture
    validate.ts      strict capture parser with precise error paths
    format.ts        money / shares / percent / UTC formatting
    example.ts       single-source worked example, derived from the engine
    *.test.ts        37 tests over the rules above
  ui/
    components.tsx   badges, stats, controls, states, skeletons
    ResultsTable.tsx filterable, expandable per-window detail
    MethodSources.tsx provenance table, official sources, limitations
  App.tsx            state + sections (empty / loading / error / ready)
  index.css          DORFic design system
  fonts.css          Latin-only font faces
scripts/
  generate-sample.mjs  deterministic synthetic capture (fixed seed)
public/
  sample-capture.json  clearly marked synthetic sample
docs/
  DESIGN.md          architecture + UI plan + sourced fact table
```

Data flow: `capture JSON -> validate -> replayCapture(settings, runKind) ->
summary + health -> gate -> UI`. Changing a control re-runs the pure engine; the
same inputs always give the same result.

## UI plan

Visual direction is **DORFic**: bright daylight, white/light-grey surfaces,
orange-red accent, restrained blue, crisp 1px lines, a subtle tech grid. Sections:

1. **Status / active experiment** — the question, gate state, capture source.
2. **Capture** — 24-hour setup, coverage bar, missing/uncertain windows,
   reconnects, sequence gaps, max feed gap.
3. **Market** — tick, minimum order (USDC notional), per-market taker
   coefficient, live fee explainer.
4. **Replay** — queue estimate, partial fills, base vs conservative (conservative
   doubles the queue); tagged single-axis stress presets (Low queue / Slow cancel);
   advanced timing (grace, cancel latency, exit delay) in a collapsible panel that
   keeps its effective values visible. All inputs labelled as assumptions.
5. **Results** — an always-on base-vs-conservative comparison strip (same windows,
   neutral deltas, completion delta suppressed when denominators differ), net P&L,
   class counts, completion vs break-even (labelled modelled outputs), cash-flow
   breakdown, and a filterable window table with a worst-window jump, losses-only
   filter, and per-window fills/exits.
6. **Method** — provenance table, a single-source engine-derived worked example
   (illustrative arithmetic, not data), official sources, scope and limitations.

Realistic empty, loading, error and ready states. Invalid files show a precise
parser error. Sample data is always labelled.

## Trading rules modeled

- Reserve cash for **both** bids up front; no pre-split.
- Track each side independently; merge only **equal** Up/Down quantities held.
  10 Up / 6 Down leaves 4 shares of directional exposure.
- A price **touch is not a fill**; a print must trade at or through the bid and
  clear the estimated queue first.
- After the first fill, the other side is cancelled after grace + exchange
  latency; later prints cannot fill it.
- Exits priced from **executable bid depth after the configured delay**; a
  delayed exit needs an after-delay snapshot or the window is excluded.
- Unsold residual is carried to **official settlement**.
- Spread counted **once** through execution prices.
- Fee schedule read **per market**; zero rebates/rewards in the base case.
- Conservative replay doubles the queue and is required, not optional.

## Sources

Official Polymarket docs, checked 2026-12-10:

- Fees — https://docs.polymarket.com/trading/fees.md
- Order lifecycle — https://docs.polymarket.com/concepts/order-lifecycle.md
- Market making — https://docs.polymarket.com/trading/market-making.md
- Real-time data — https://docs.polymarket.com/market-data/realtime-data.md
- Market details — https://docs.polymarket.com/market-data/market-details.md
- Resolution — https://docs.polymarket.com/concepts/resolution.md
- Maker rebates — https://docs.polymarket.com/programs/maker-rebates.md
- Predictions changelog — https://docs.polymarket.com/changelog/predictions.md
- Docs index — https://docs.polymarket.com/llms.txt

Dated measurements and the worked example come from the project research notes
(see `docs/DESIGN.md`). Scheduled protocol changes (NEX Dec 14, taker delay
150 -> 100 ms Dec 18, book hash retirement Dec 29) are announcements, not
confirmed live behavior.

## Scope and limitations

- Paper only. No live trading capability of any kind.
- The bundled capture is **synthetic**. It exercises the engine, not the market.
- One 24-hour capture cannot establish profitability; the gate never advances on
  a single run.
- The settlement finding (Chainlink 60s TWAP, tie resolves Up) is limited to the
  inspected December 5m contracts. Read other series per market.
- Latency measurements are unauthenticated and sit inside ~15 ms clock
  uncertainty; authenticated acknowledgement/queue/fill latency is unmeasured.
- Break-even completion is arithmetic from a capture, not an observed rate.

## License

MIT. See `LICENSE`.