# Polymarket Paper Lab

Paper Lab studies two-sided BTC market making and a separate HYPE directional experiment on Polymarket. It models whether the spread covers one-sided exits and fees. All fills are simulated. The app has no wallet or trading controls.

## Screenshots

### Markets

[Open Markets live](https://paper-lab-live.smokeweedteam1.workers.dev/#markets)

![Markets dashboard showing live Polymarket coverage by coin and timeframe](docs/screenshots/markets.jpg)

### BTC Live

[Open BTC Live](https://paper-lab-live.smokeweedteam1.workers.dev/#live)

![BTC Live dashboard showing simulated results and recorded market activity](docs/screenshots/btc-live.jpg)

## Live weekly dashboard

The new seven-day run starts with an empty ledger. Engine 0.2.0 models a resting bid using only reported `SELL` trades on the same outcome, at or below its price and after the estimated queue clears. A `BUY` or missing direction cannot advance the queue or start the cancellation timer. This is a conservative approximation. It does not reconstruct complementary-token matching or prove a real fill. Original recording and score files stay separate from the new run.


### Public Cloudflare dashboard

[Paper Lab](https://paper-lab-live.smokeweedteam1.workers.dev/) opens directly to the live paper stats. Anyone with the link can see the experiment, public trades and simulated fill details. The recorder controls, raw R2 files and credentials remain private. Live reads two fixed reports and maintains a rebuildable history index in R2. The scheduled strategy study has its own persistent object under `dashboard/`. Preserve that object because it holds the frozen rules and daily observations. If the direct report fails, it can show the latest saved report as last known. It runs independently of the Mac.

For maintenance, run `npm run test:live` and `npm run typecheck` first. Use Node 24, Wrangler 4.173 or compatible, a signed-in Cloudflare session and the recorder account ID in `CLOUDFLARE_ACCOUNT_ID`. Point `WRANGLER` at the installed CLI if it is outside this checkout. From the repository root run `node dashboard/deploy.mjs` to build and deploy the dashboard alone. It uses private recorder credentials in `week/`. Keep these files out of Git and public assets.

### Markets

[Markets](https://paper-lab-live.smokeweedteam1.workers.dev/#markets) refreshes every minute. It shows the last completed recording minute and cumulative public trade counts for the contracts in that minute. A zero is a count of prints seen, and a missing feed is labelled separately. The existing BTC and HYPE experiments remain independent.

- The collector watches BTC, ETH, SOL, XRP, DOGE, BNB and HYPE at 5 minutes, 15 minutes, 1 hour, 4 hours and 1 day. It verifies the exact Polymarket listing, both outcome identifiers and their labels against Gamma before subscribing. Weekly BTC touch targets use a separate Yes/No series. Several strikes can settle Yes during a single price move.
- Each UTC minute uses four groups of [public market WebSockets](https://docs.polymarket.com/market-data/realtime-data), opened before the minute and drained for 1.8 seconds afterward. The exchange timestamp assigns a print to one minute. Data includes the price, size, trade direction, outcome and local receipt time. The collector requests full bid and ask depth for both tokens around second 15. It retains legitimate empty books and marks failed measurements separately.
- A partial minute can include useful prints. Late subscriptions, missing initial books, dropped sockets, parse errors and gaps over 10 seconds on a connection can make a minute incomplete. Even a healthy socket cannot prove every trade arrived. Totals exclude unobserved history before collection began. The monitor records observations even when no prediction is possible. It never submits orders.
- The private Worker runs through 21 December 2026 at 05:00 UTC, covering the next weekly BTC close. It checks pending settlements for up to another 36 hours. It uses no HTTP handler, trading keys or local process. Deploy it with Wrangler using dashboard/wrangler.markets.jsonc. The dashboard deployment is separate. To stop future invocations, remove the cron from that configuration and redeploy the monitor only. Changing a run requires a fresh storage prefix and dates.
- The existing private R2 bucket holds market-monitor/20261213-v1/minutes/<UTC-milliseconds>.json.gz, results/<revision>.json and state.json under that prefix. Each minute contains market identity and fee metadata, the two books with price/share pairs, health and trades. Trade index 0 is Up or Yes, index 1 is Down or No. The results preserve the frozen inputs, forecast, official outcome and training eligibility. Conditional writes prevent applying a minute twice. Interrupted reporting can recover the previous five archived minutes. Only filtered aggregates go to /api/markets.

**Learning from the new archive**

One online logistic regression per coin and interval uses the Up midpoint as a starting probability. Inputs include the midpoint, relative size of the best bid and ask, and the difference between Up and Down share volume divided by total share volume. The observation uses one predefined minute beginning one fifth of the way through the market. Earlier minutes must be present and healthy. At the snapshot, both books must be available and the Up book must be recent and have a valid bid and ask. Only prints received before that snapshot can enter its features.

Official Gamma settlement with an exact market match and terminal outcome prices is required before training. Each eligible label updates the model once. After at least 100 labels with 20 or more per outcome, frozen forecasts are compared to the same-time market midpoint using mean squared probability error (Brier score). Lower values are better. The four-hour and daily models cannot reach 100 observations in this run. Their samples remain available for future research. Weekly contracts stay outside this training set. Outcomes overlap across durations and coins, so the counts do not represent independent bets.

### HYPE live

Open [HYPE live](https://paper-lab-live.smokeweedteam1.workers.dev/#hype) to compare two forecasts on the same real [15-minute markets](https://polymarket.com/crypto/15M). This paper-only experiment uses the dashboard's five-minute schedule and a separate versioned R2 ledger. It cannot reset the BTC recorders, select BTC rules or retrain their models. A public read never starts an observation. `/api/hype` returns the filtered ledger and `/api/hype/tape` shows recent public trades. The two endpoints update independently.

**Why HYPE**

Run `node dashboard/hype-baseline.mjs` to reproduce the comparison using [Coinbase Exchange USD candles](https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-candles). The week ending 12 Dec 2026 at 23:00 UTC yielded 672 aligned 15-minute close-to-close log returns. HYPE moved opposite BTC in 188 intervals, with 12 flat intervals. Correlation was 0.645 compared with about 0.80 to 0.89 for DOGE, SOL, XRP, BNB and ETH. ZEC was lower at 0.587, but only 386 of its 672 matching Gamma markets reported positive volume. HYPE had positive volume in all 672. Missing volume does not prove a lack of trading. These observations informed the coin choice and cannot demonstrate a profitable forecast.

**Forward test**

1. At minute five of each market, read the first four complete one-minute HYPE/USD and BTC/USD candles. Calculate each move as `100 * log(last close / first open)` and subtract `0.77678 * BTC move` from the HYPE move. The multiplier is the fitted slope of the earlier 15-minute HYPE returns against BTC, rounded once. Applying it to a four-minute move is an assumption. Prices come from Coinbase. Settlement uses the official Polymarket result.
2. Follow the sign of the adjusted move only when its magnitude is at least 0.05 percentage points. The comparison follows the sign of unadjusted HYPE on the same entries. Flat HYPE, weak signals, missing inputs, late checks and unusable books stay separate from trades. The 0.05 cutoff is an experimental choice. Only disagreements can change the relative result.
3. Before minute seven, verify the Gamma market identity, limits and fee schedule, then require both fresh [order books](https://docs.polymarket.com/api-reference/market-data/get-order-book) to support ten shares. Each paper simulation splits $10 into ten complete pairs, sells the opposite shares against actual bids and holds the pick through settlement. Charge [taker fees](https://docs.polymarket.com/trading/fees) per level. Recalculate at 1 cent worse per share for the stress column. A winning pick nets the sale proceeds after fees, a losing one nets those proceeds minus $10. The simulation assumes immediate execution and no split or redemption overhead.
4. Save observations once. Retry official outcomes after close, never reconstruct an entry using later prices and never treat pending results as losses. New entries end 19 Dec 2026 at 22:00 Vienna time. A six-hour grace period follows for settlement. Missing or delayed data, selection of a single week, sparse books and exchange differences limit the conclusions.

The scheduled Worker spaces requests on each Coinbase API by at least two seconds and respects rate limits. If Exchange is unavailable or missing minutes, a separately paced Advanced Trade request can supply the same USD product and four-minute interval. Both feeds must agree on any overlapping opening and closing values. Incomplete, invalid or contradictory inputs are skipped. The private ledger records the feed status. Earlier skipped checks stay unchanged. If prices are unavailable, it can retry within a 75-second budget. A quote must still arrive before minute seven. The Worker never retries a book to get a better fill. The private ledger retains the two input prices per coin and the read time for new checks. A later candle download cannot change a recorded prediction. Missing historical BTC candles can be retrieved separately without changing recorded orders or official results.

For a separate local run without Cloudflare login, run `npm run hype:local` and open [HYPE live on loopback](http://127.0.0.1:5186/#hype). Leave the Mac awake with the server running for local checks. This version reads public BTC reports, keeps local HYPE results under `node_modules/.cache/paper-live/` and never uploads them. The normal `npm run live` preview reads the cloud ledger. Deploy with the dashboard commands above.

### Automatic strategy study

[Strategies](https://paper-lab-live.smokeweedteam1.workers.dev/#strategies) runs on the dashboard Worker every five minutes even when the site is closed. No recorder restart is needed. The public GET endpoint `/api/discovery` returns aggregates only. The scheduled handler reads the current weekly schedules and official score files. It writes one private versioned object with a conditional write so overlapping invocations cannot undo a saved choice. Late or missing scores are retried. After the last weekly close plus seven hours the schedule does no further reads or writes. Remove the cron trigger when retiring the study.

Each duration has an independent experiment. The plan uses Vienna time in December 2026.

| Phase | Planned timing | What the app decides |
| --- | --- | --- |
| Learn | From each recorder start through 13 Dec at 22:00 | Estimate six signal win rates. Require 20 trades for a selective version and add ten wins and ten losses to dampen extremes. |
| Compare | 13 Dec at 23:00 through 14 Dec at 22:00 | Test the six rules and up to six selective versions. Keep at most one qualifying rule per duration. |
| Future test | 14 Dec at 23:00 through each recorder close on 19 Dec | Score the locked choice on new markets. Other rows remain descriptive even if they later outperform the choice. |

The first two stages allow 45 minutes for delayed settlements. Each next stage starts at the next full UTC hour after the lock, so a delayed job cannot backdate a decision. A selection requires at least 80% usable markets in both periods, at least 20 hours of comparison, 20 trades, positive stressed totals in each half and a positive stressed result without the best trade. BTC-based rules also need 80% Coinbase coverage. Rank by stressed net and break ties by fixed rule ID. These screening thresholds are research choices. They provide no statistical guarantee.

**Inputs and assumptions**

- Use Polymarket trades before second 4. Convert DOWN prices to their UP equivalent and weight by size. Compare seconds 0 to 2 with seconds 2 to 4, or use the second interval to identify the favourite. [Coinbase BTC/USD candles](https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-candles) provide a separate directional signal over five complete minutes ending one minute before open. These historical candle timestamps do not prove live delivery speed. Disagreement is directional, not a risk-free price discrepancy.
- Simulate splitting $10 into ten complete pairs. At the recorded opening bids near second 5 sell ten opposite shares, then hold the chosen outcome through official settlement. Require full depth on both books, a healthy capture and a verified result. Apply [taker fees](https://docs.polymarket.com/trading/fees) at each level using the recorded rate. Reprice the same sale 1¢ lower per share for the stress case, floored at zero. Selective rules skip entries unless the estimated win probability plus stressed net proceeds per share is at least 1.02. Reported net assumes immediate execution and zero split and redemption overhead.
- The six separate daily markets open at 18:00 Vienna time on 13 through 18 December. Follow Coinbase over the first four minutes and take one real Polymarket book sample at minute five. Discard missing or stale quotes. Only official Gamma resolution settles a position. No synthetic day aggregation or daily optimisation.
- Avoid pooling results across overlapping durations. The study is a bounded search over a fixed family of rules. Late, missing or excluded observations and multiple comparisons can distort results. No result authorizes a live order.

### Machine learning comparison

The [Strategies tab](https://paper-lab-live.smokeweedteam1.workers.dev/#strategies) runs one logistic regression per eligible duration in parallel with the rule study. The original strategy rankings and selection locks stay independent. The scheduled job alone trains the models. The read-only dashboard shows aggregate results and has no trading controls.

**What the model sees**

- The UP price weighted by trade size from second 2 up to second 4. DOWN prices are converted to 1 minus their price.
- The change from the first two seconds to the next two seconds.
- Net buying pressure divided by total shares in those four seconds. Buying UP and selling DOWN are positive. Buying DOWN and selling UP are negative.
- A market needs a labelled print in each interval, with every early trade direction known. The replay uses exchange timestamps. Late delivery and whole-window feed health can affect the sample. This is a replay on newly recorded markets, not evidence that a prediction or order reached the venue in time.

For reproducibility, the model starts at the log odds of the weighted UP price. The correction uses an intercept, four times the price deviation from 0.5, twelve times the price change and net pressure. The three features are clipped to [-1, 1]. Minimise mean logistic loss plus 0.05 times the sum of squared coefficients, including the intercept. Start at zero, step by 0.8 for up to 160 iterations and stop when the largest update is below 1e-9. All settings are fixed before the new test.

**Training and testing**

1. Require at least 100 complete markets and 20 of each outcome for each duration. The private training archive covers 12 December before the current run. It provided 121 five-minute markets, 29 fifteen-minute markets and two hourly markets. Old fills and P&L do not enter training. The five-minute pilot freezes on the archive alone. If a duration needs more examples it can train once enough settled windows arrive. This week cannot supply enough hourly examples before the final cutoff.
2. The pilot starts at the first full market boundary at least one minute after training and ends at 22:00 Vienna time on 14 December. The app does one final fit after a 45-minute settlement buffer, regardless of earlier profits, with only markets closed by that cutoff. This fit may use the pilot period as training, so its independent test starts at the next full hour after freezing. A duration with insufficient data stays unavailable. No refit uses final test outcomes.
3. Compare model and market price using the [Brier score](https://scikit-learn.org/stable/modules/generated/sklearn.metrics.brier_score_loss.html) on exactly the same eligible windows, including skips. The calibration table compares forecast probabilities against actual UP shares in each range. Both predictors send the same simulated price limits into the recorded bids. Only an estimated advantage of at least 2¢ per share after fees and 1¢ worse execution qualifies. Each simulation uses $10 in complete sets, with the same depth and settlement assumptions as the other rules. Compare forecast errors separately from P&L, maximum drop and stressed net after removing the largest gain.
4. Earlier offline checks are development diagnostics only. The first chronological smoke test on 13 later five-minute markets gave 0.2436 model error versus 0.2409 for the market, with three model trades totalling -$14.27 after fees. These figures are separate from the dashboard's prospective counts.

**Operations**

The private discovery object persists the training archive, frozen model coefficients and inputs. It also contains the original study, so do not reset it. A maximum of eight existing windows per scan are enriched after their signals and execution amounts match. The local preview reads the same summaries as the cloud version. No extra cron, recorder, external ML service, or dependency is required.

For a fresh deployment with the same historical data, run `node dashboard/prepare-training.mjs` with the directory of the earlier R2 window and score exports and a new private output filename as the two arguments. The script expects R2 paths with slashes replaced by underscores and prints the private key for the compact seed. Store that file in the existing private bucket under the printed key **before** the first scan. With no seed, the job starts from the active run alone. Keep all exports, training inputs and credentials out of Git and public assets. Run `npm run test:live` for the lock, leakage, fee, calibration and migration tests.

### Local preview

On the recorder operator's Mac, open `Open-Paper-Lab.command` or run `npm run live` from the project directory with Node 24. Visit [Live](http://127.0.0.1:5184/#live). The local server can be closed without stopping the cloud recorders.

- **BTC live** reads the 12 to 19 December 2026 BTC experiment every 30 seconds while visible. Use 5 min, 15 min or 1 hour to select a market. The chart and history use Vienna time. Each verified outcome updates simulated results. The separate public trades list can lag.
- **Win rate** counts positive after-fee results among scored markets with at least one simulated fill. Pending, missed, excluded and unfilled markets stay out. A flat result counts as a fill. A dashed chart connects available recorder totals while the market list is incomplete. Win rate waits for the full list.
- **Base** assumes 18 shares ahead of each bid. **Conservative** assumes 36. Expand a scored result for simulated entries and exits. The comparison includes only hours with all 17 outcomes scored. The three experiments overlap.
- **Replay lab** imports a recorded five-minute capture into the browser. Editing replay assumptions does not change the weekly test.

The local preview reads the existing two recorder credentials from the ignored files in `week/` and uses the signed-in Wrangler session for private R2 reads. The browser only gets filtered data. If that login expires, run `npx wrangler login` in the project where Wrangler is installed. Refresh Live after signing in. The local index under `node_modules/.cache/paper-live/` can be rebuilt from R2. Keep credentials and captures out of Git.

Run `npm run test:live` for the recorder, replay and dashboard checks. The ordinary static build has no private API and opens directly in Replay lab.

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
- Accepts only recorded captures in Replay lab. Build output excludes the synthetic test fixture.

## Quick start

```bash
npm install
npm run dev        # http://localhost:5173
```

Open the app and attach a recorded capture JSON file. Your browser parses it locally.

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

Vite, React 19, TypeScript, hand-written CSS, Lucide, Archivo Variable and IBM Plex Mono. The dashboard uses an SVG chart and reads filtered results through a public Worker or a local preview server. The replay engine stays in `src/domain`.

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
    LiveDashboard.tsx  weekly results, win rate, paper history and public trades
    LiveChart.tsx      keyboard-accessible cumulative trace
    liveData.ts        polling, formatting and verified win counts
    components.tsx   badges, stats, controls, states, skeletons
    ResultsTable.tsx filterable, expandable per-window detail
    MethodSources.tsx provenance table, official sources, limitations
  App.tsx            state + sections (empty / loading / error / ready)
  index.css          DORFic design system
  fonts.css          Latin-only font faces
dashboard/          filtered public Worker, local preview and history cache
week/               Cloudflare recorders for 5m, 15m and hourly markets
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

The **DORFic** interface layers citrus glass controls and cream panels over a sunlit aquarium. Replay lab includes the following sections.

1. **Status / active experiment**: the question, gate state, capture source.
2. **Capture**: 24-hour setup, coverage bar, missing/uncertain windows,
   reconnects, sequence gaps, max feed gap.
3. **Market**: tick, minimum order (USDC notional), per-market taker
   coefficient, live fee explainer.
4. **Replay**: queue estimate, partial fills, base vs conservative (conservative
   doubles the queue); tagged single-axis stress presets (Low queue / Slow cancel);
   advanced timing (grace, cancel latency, exit delay) in a collapsible panel that
   keeps its effective values visible. All inputs labelled as assumptions.
5. **Results**: an always-on base-vs-conservative comparison strip (same windows,
   neutral deltas, completion delta suppressed when denominators differ), net P&L,
   class counts, completion vs break-even (labelled modelled outputs), cash-flow
   breakdown, and a filterable window table with a worst-window jump, losses-only
   filter, and per-window fills/exits.
6. **Method**: provenance table, a single-source engine-derived worked example
   (illustrative arithmetic, not data), official sources, scope and limitations.

Realistic empty, loading, error and ready states. Invalid files show a precise
parser error. Sample data is always labelled.

## Trading rules modeled

- Reserve cash for **both** bids up front.
- Track each side independently and merge only **equal** Up/Down quantities held.
  10 Up / 6 Down leaves 4 shares of directional exposure.
- For each bid, count only reported sales on that outcome at or below the bid.
  Match only the quantity left after the estimated queue clears. The importer
  keeps `side` (UP or DOWN) separate from `direction` (BUY or SELL).
  When every candidate trade lacks a usable direction, exclude the window.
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

- Fees: https://docs.polymarket.com/trading/fees.md
- Order lifecycle: https://docs.polymarket.com/concepts/order-lifecycle.md
- Market making: https://docs.polymarket.com/trading/market-making.md
- Real-time data: https://docs.polymarket.com/market-data/realtime-data.md
- Market details: https://docs.polymarket.com/market-data/market-details.md
- Resolution: https://docs.polymarket.com/concepts/resolution.md
- Maker rebates: https://docs.polymarket.com/programs/maker-rebates.md
- Predictions changelog: https://docs.polymarket.com/changelog/predictions.md
- Docs index: https://docs.polymarket.com/llms.txt

Dated measurements and the worked example come from the project research notes
(see `docs/DESIGN.md`). Scheduled protocol changes (NEX Dec 14, taker delay
150 -> 100 ms Dec 18, book hash retirement Dec 29) are announcements, not
confirmed live behavior.

## Scope and limitations

- Paper only. No live trading capability of any kind.
- The repository includes a synthetic test fixture. It is omitted from the app build.
- One 24-hour capture cannot establish profitability; the gate never advances on
  a single run.
- The settlement finding (Chainlink 60s TWAP, tie resolves Up) is limited to the
  inspected December 5m contracts. Read other series per market.
- Latency measurements are unauthenticated and sit inside ~15 ms clock
  uncertainty; authenticated acknowledgement/queue/fill latency is unmeasured.
- Break-even completion is arithmetic from a capture, not an observed rate.

## License

MIT. See `LICENSE`.