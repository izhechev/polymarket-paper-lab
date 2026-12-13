import { useEffect, useState } from 'react'
import { CalendarRange, Grid2X2, RefreshCw } from 'lucide-react'
import { amount, cents, clock, day, seconds, useRead } from './liveData'
import btc from '../assets/coins/btc.png?inline'
import eth from '../assets/coins/eth.png?inline'
import sol from '../assets/coins/sol.png?inline'
import xrp from '../assets/coins/xrp.png?inline'
import doge from '../assets/coins/doge.png?inline'
import bnb from '../assets/coins/bnb.png?inline'
import hype from '../assets/coins/hype.png?inline'
import { PaperTrades } from './PaperTrades'
import './market-board.css'

const coins = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'BNB', 'HYPE'] as const
const frames = ['5m', '15m', '1h', '4h', '1d'] as const
const modes = ['Trades', 'Up bid', 'ML Up'] as const
type Coin = typeof coins[number]
type Frame = typeof frames[number]
const coinLogos: Record<Coin, string> = { BTC: btc, ETH: eth, SOL: sol, XRP: xrp, DOGE: doge, BNB: bnb, HYPE: hype }

function CoinLogo({ coin }: { coin: Coin }) {
  return <img className="mb-coin-logo" src={coinLogos[coin]} width={20} height={20} alt="" />
}

type Mode = typeof modes[number]
type Market = {
  coin: Coin; frame: Frame | '1w'; slug: string; question: string
  startMs: number; endMs: number; status: 'ok' | 'partial' | 'missing'
  bid: number | null; ask: number | null; trades: number; snapshots: number; lastTradeMs: number | null
}
type Model = {
  coin: Coin; frame: Frame; trained: number; scored: number
  brier: number | null; baseline: number | null; prediction: number | null
}
type Report = {
  paperOnly: true; asOf: number; startedAt: number; endMs: number
  totalTrades: number; totalSnapshots: number; resolved: number; gaps: number
  markets: Market[]; models: Model[]
}

const statusText = { ok: 'Healthy', partial: 'Partial', missing: 'Missing' }
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 3 }).format
const price = (n: number | null) => n == null ? 'N/A' : cents(n)
const probability = (n: number | null | undefined) => n == null ? 'N/A' : (n * 100).toFixed(1) + '%'
const stamp = (n: number) => day(n) + ' · ' + clock(n)

function reading(market: Market | undefined, model: Model | undefined, mode: Mode) {
  if (mode === 'ML Up') return probability(model?.prediction)
  if (!market || market.status === 'missing') return 'N/A'
  if (mode === 'Up bid') return price(market.bid)
  return market.trades > 9999 ? compact(market.trades) : String(market.trades)
}

function Inspector({ coin, frame, market, model }: {
  coin: Coin; frame: Frame; market?: Market; model?: Model
}) {
  const status = market?.status ?? 'missing'
  return <section className="ld-panel mb-detail" id="market-detail" aria-live="polite">
    <div className="ld-bar">
      <h2><CoinLogo coin={coin}/>{coin} · {frame}</h2>
      <span>{statusText[status]}</span>
    </div>
    <div className="mb-inside">
      {market && <p>{stamp(market.startMs)} to {stamp(market.endMs)} Vienna</p>}
      {market && status !== 'missing' ? <>
        <div className="mb-quote">
          <div>Up bid<strong>{price(market.bid)}</strong></div>
          <div>Up ask<strong>{price(market.ask)}</strong></div>
        </div>
        <dl className="ld-ledger">
          <div><dt>Recorded trades</dt><dd>{amount(market.trades)}</dd></div>
          <div><dt>Book snapshots</dt><dd>{amount(market.snapshots)}</dd></div>
          <div><dt>Last trade</dt><dd>{market.lastTradeMs ? seconds(market.lastTradeMs) : 'None seen'}</dd></div>
        </dl>
      </> : <p className="mb-empty">No current observation. Missing data stays out of the trade count.</p>}
      <h3>Machine learning · {coin} {frame}</h3>
      <dl className="ld-ledger">
        <div><dt>Forecast for Up</dt><dd>{model?.prediction == null ? 'Waiting' : probability(model.prediction)}</dd></div>
        <div><dt>Trained / scored</dt><dd>{amount(model?.trained ?? 0)} / {amount(model?.scored ?? 0)}</dd></div>
        <div><dt>Model error</dt><dd>{model?.brier?.toFixed(4) ?? 'Pending'}</dd></div>
        <div><dt>Market error</dt><dd>{model?.baseline?.toFixed(4) ?? 'Pending'}</dd></div>
      </dl>
      {(model?.trained ?? 0) < 100
        ? <p>Forecasts start after 100 eligible results, including at least 20 Up and 20 Down.</p>
        : <p>Lower Brier scores mean more accurate probabilities. The benchmark uses the market midpoint at forecast time.</p>}
    </div>
  </section>
}

function Coverage({data}: {data: Report}) {
  const [mode, setMode] = useState<Mode>('Trades')
  const [selection, select] = useState<[Coin, Frame]>(['BTC', '5m'])
  const [coin, frame] = selection
  const bySlot = new Map(data.markets.map(m => [m.coin + m.frame, m]))
  const models = new Map(data.models.map(m => [m.coin + m.frame, m]))
  return <div className="ld-grid mb-coverage">
    <section className="ld-panel mb-matrix">
      <div className="ld-bar">
        <h2><Grid2X2 size={16} aria-hidden="true"/> Up or Down</h2>
        <div className="ld-markets" role="group" aria-label="What to display">
          {modes.map(m => <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}>{m}</button>)}
        </div>
      </div>
      <table aria-label={'Current markets by coin and duration. Showing ' + mode}>
        <thead><tr><th scope="col">Coin</th>{frames.map(f => <th key={f} scope="col">{f}</th>)}</tr></thead>
        <tbody>{coins.map(c => <tr key={c}>
          <th scope="row"><span className="mb-coin"><CoinLogo coin={c}/>{c}</span></th>
          {frames.map(f => {
            const row = bySlot.get(c + f)
            const status = row?.status ?? 'missing'
            const value = reading(row, models.get(c + f), mode)
            return <td key={f}>
              <button type="button" aria-pressed={c === coin && f === frame} aria-controls="market-detail"
                data-status={status} aria-label={[c, f, statusText[status], mode, value].join(' ')}
                onClick={() => select([c, f])}>{value}</button>
            </td>
          })}
        </tr>)}</tbody>
      </table>
      <p className="ld-under">
        {mode === 'Trades' ? 'Trades through the latest completed minute.' : mode === 'Up bid'
          ? 'Best Up bid at the last snapshot, in cents.' : 'Model probability of Up. N/A means no forecast.'}
        {' '}Select a cell for details. An asterisk marks partial coverage.
      </p>
    </section>
    <Inspector coin={coin} frame={frame} market={bySlot.get(coin + frame)} model={models.get(coin + frame)}/>
  </div>
}

function Weekly({rows}: {rows: Market[]}) {
  return <section className="ld-panel mb-week">
    <div className="ld-bar">
      <h2><CalendarRange size={17} aria-hidden="true"/> Weekly BTC targets</h2>
      <span>{rows.length} contracts</span>
    </div>
    {rows.length ? <>
      <div className="ld-scroll" tabIndex={0} role="region" aria-label="Weekly BTC contracts">
        <table>
          <thead><tr><th scope="col">Price question</th><th scope="col">Yes bid</th><th scope="col">Yes ask</th><th scope="col">Trades</th></tr></thead>
          <tbody>{rows.map(row => <tr key={row.slug}>
            <th scope="row">{row.question}<small>{statusText[row.status]} · Ends {stamp(row.endMs)} Vienna</small></th>
            <td>{price(row.bid)}</td><td>{price(row.ask)}</td><td>{row.status === 'missing' ? 'N/A' : amount(row.trades)}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <p className="ld-under">Several targets can resolve Yes in the same week. These contracts stay separate from the Up or Down forecasts.</p>
    </> : <p className="ld-blank">No weekly BTC target contracts in this update.</p>}
  </section>
}

export function MarketBoard() {
  const report = useRead<Report | { waiting: true }>('/api/markets', true, 60000)
  const data = report.data && 'paperOnly' in report.data && report.data.paperOnly &&
    Number.isFinite(report.data.asOf) && Array.isArray(report.data.markets) && Array.isArray(report.data.models)
    ? report.data : null
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15000)
    return () => clearInterval(timer)
  }, [])
  const ended = data && now >= data.endMs
  const delayed = report.failed || (data && !ended && now - data.asOf > 150000)
  const weekly = data?.markets.filter(m => m.frame === '1w') ?? []
  const current = data?.markets.filter(m => m.frame !== '1w') ?? []
  const complete = current.filter(m => m.status === 'ok').length
  const partial = current.filter(m => m.status === 'partial').length
  const expected = coins.length * frames.length
  const status = delayed ? 'Update delayed' : !data ? 'Connecting' : ended ? 'Run ended'
    : complete + partial ? 'Recording' : 'Waiting for feeds'
  return <div className="container ld-root mb-root">
    <section className="ld-sun">
      <div className="ld-view">
        <h1>Polymarket <span>/</span> Market coverage</h1>
        <div className="ld-result">{data ? <>{complete + partial}<span> / {expected} reporting</span></> : 'Awaiting data'}</div>
        <p>{data ? partial + ' partial · ' + (expected - complete - partial) + ' missing · ' + weekly.length + ' weekly targets tracked separately' : 'Checking public market data'}</p>
        <p>Paper research only · No orders placed</p>
      </div>
      <div className="ld-sync">
        <div><strong data-active={status === 'Recording'}>{status}</strong>
          <span>{data && seconds(data.asOf) + ' Vienna · '}1 min refresh</span></div>
        <button type="button" onClick={report.refresh} disabled={report.busy} aria-label="Refresh market coverage">
          <RefreshCw size={17} className={report.busy ? 'ld-spin' : ''}/>
        </button>
      </div>
    </section>
    {delayed && <div className="ld-warning" role="status">{data ? 'Showing the last report from ' + stamp(data.asOf) + ' Vienna.' : 'Could not load market data.'} Retrying every minute.</div>}
    <PaperTrades monitored={[...coins.flatMap(coin => frames.map(frame => coin + ' ' + frame)), 'BTC weekly targets']}/>
    {data ? <>
      <div className="ld-ribbon mb-totals">
        <span>Since {stamp(data.startedAt)} Vienna</span>
        <span><strong>{amount(data.totalTrades)}</strong> public trades</span>
        <span><strong>{amount(data.totalSnapshots)}</strong> snapshots</span>
        <span><strong>{amount(data.resolved)}</strong> settled</span>
        <span><strong>{amount(data.gaps)}</strong> incomplete market-minutes</span>
      </div>
      <Coverage data={data}/>
      <details className="ld-panel ds-notes">
        <summary>What the recorder and models measure</summary>
        <p>We save public trades and order book snapshots even when the model has no forecast. Each gap represents one incomplete minute for one market. The live table resets when a contract changes. The totals cover the whole run.</p>
        <p>Each coin and duration has its own model. It uses the order book and trade volumes one fifth of the way through each market. The forecast stays fixed. Only official outcomes train the model.</p>
        <p>Forecasts need 100 eligible results, including at least 20 of each outcome. The Brier score measures the average squared difference between a probability and the result. Lower is better. The comparison uses the midpoint of the Up bid and ask on the same forecasts.</p>
      </details>
      <Weekly rows={weekly}/>
    </> : !delayed && <div className="ld-panel ld-loading" role="status">Waiting for the first market report.</div>}
  </div>
}
