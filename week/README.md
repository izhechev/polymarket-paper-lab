# Seven-day BTC paper comparison

This isolated Worker records Polymarket's 5-minute and 15-minute Up/Down
markets on the same UTC quarter-hour boundaries. No orders, signing keys,
wallets, or live positions are involved. It leaves the original recorder
and its R2 object keys alone. Both arms use the existing replay engine
in src/domain. No aggregation of short markets is used to create long ones.

## View the current run

From this directory use Node 24. The control client reads the untracked
local credential for this Worker. Keep that file private.

    node control.mjs status
    node control.mjs report

The current run has its own folder in the private paper-lab-captures
bucket. The report can also be read with an authenticated Wrangler CLI.

    npx wrangler r2 object get paper-lab-captures/btc-week/1797106500/report.json --remote --pipe

Raw windows keep the original unresolved outcome. The corresponding
scores directory contains the separate official outcome and replay
result for each market. The report object refreshes at least every
five minutes while the scheduler is healthy. Status shows the latest
poll, live subscriptions, errors and coverage. The capture period
runs from 2026-12-12 20:15 UTC up to 2026-12-19 20:15 UTC. A pending
market can be verified for up to six additional hours after that period.
No more markets are started after the seven days. The Worker accepts
only one start. In an emergency, node control.mjs stop halts scheduling.
Already-open subscriptions may finish their current window.

## Read results

Use total.matched and days[i].matched to compare returns over identical
periods. Each block needs one verified 15-minute window and its three
verified 5-minute windows. The raw counts include all captured markets.
Missing or uncertain data and pending resolutions never count as a
break-even trade. A zero-block comparison has no P&L.

Each window quotes ten shares per side at each best bid five seconds
after open. Both use a ten-second pairing period, 250 ms assumed cancel
time and a 150 ms exit delay, sampling exit depth 15 seconds before close.
Queue estimates are 18 shares for base and 36 for conservative. The net
field includes simulated taker fees. The holdNet field uses the same
entry fills but holds through resolution. Separate results can differ
because five-minute markets offer three entry opportunities per block.
These are model outputs. The shared fill model cannot establish actual
queue rank or execution. For the sell-only-v2 run, a trade can advance a bid queue only if it is
reported as a sale of the quoted outcome at or below the bid. Buys and
unknown directions cannot fill bids or trigger cancellation. A window is
excluded if all candidate trades lack usable direction. Complementary-token
matching is outside this model. The same rules apply to both queue settings.

## Reset and history

The recorder and dashboard use the two start times and model identifier in
`active.js`. Each fresh schedule gets a new coordinator, market keys, score
keys and dashboard caches. The old reports live in the private bucket under
`btc-week/1797066900/` and `btc-hourly/1797069600/`. Leave these archives
intact. An old coordinator that receives a late alarm stops without scoring
its outstanding markets under a different model. A repeat start returns
the existing schedule. An unstarted schedule rejects a late trigger so
no partial market enters the new experiment.

## Local verification

From the repository root, run these checks.

    node_modules/.bin/vitest run --config vite.config.ts week src/domain --no-cache
    node_modules/.bin/oxlint week
    node week/control.mjs probe

The probe reads current order books and checks WebSocket reception.
Avoid updating the live Worker mid-run because open subscriptions
can be interrupted. The Paper Lab browser importer is still 5m-only.
Use the private weekly report for the cross-duration comparison.

## Hourly BTC test

The separate hourly Worker uses the same replay settings and each market's
published fee coefficient. Its seven-day schedule starts at 21:00 UTC on
December 12 and ends at 21:00 UTC on December 19, 2026. Its control client
uses its own local credential. The original short tests are independent.

    node control.mjs hourly status
    node control.mjs hourly report
    node control.mjs hourly probe

The private bucket stores the hourly report at btc-hourly/1797109200/report.json.
Each real hourly Polymarket market is recorded in six overlapping subscriptions
with non-overlapping ten-minute trade timestamp ranges. Each segment saves
separately. A missing segment prevents the hour from being scored. There is
one pair of entry quotes for the entire hour and one scheduled exit.

The hourly report includes 168 planned markets in total.raw and up to 167
shared full UTC hours in comparison.total.matched. One hour needs twelve
usable 5m results, four usable 15m results and one usable hourly result.
A lost or excluded market removes that hour from all three matched results.
A final daily comparison can cover less than 24 hours. Pending short market
results are retried up to the end of the resolution period.

The hourly Worker uses wrangler.hourly.jsonc. The default configuration
still belongs to the two shorter tests. Do not mix their credentials.
