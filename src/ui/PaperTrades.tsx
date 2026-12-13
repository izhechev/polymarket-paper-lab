import { Fragment, useState } from 'react'
import { Activity } from 'lucide-react'
import { FillDetail } from './LiveDashboard'
import { amount, cents, clock, day, markets, minutes, money, tone, useRead } from './liveData'
import type { Data, Row } from './liveData'
import type { HypeReport } from './hypeData'

type DailyTrade = { at: number; observed: number; side: 'UP' | 'DOWN'; cost: number; net: number | null }
type Entry = {
  id: string; coin: 'BTC' | 'HYPE'; frame: string; at: number; strategy: string
  action: string; state: string; net: number | null; replay?: Row
}

function paperEntries(btc?: Data, hype?: HypeReport, daily: DailyTrade[] = []): Entry[] {
  const entries: Entry[] = []
  for (const frame of markets) {
    const arm = btc?.arms[frame]
    const current = arm?.current
    const live = arm?.live
    if (arm?.state === 'recording' && current && live && current.endMs > Date.now() &&
        live.upBid !== null && live.downBid !== null) {
      entries.push({ id: live.slug + '-quote', coin: 'BTC', frame, at: live.observedAt, strategy: 'Two-sided · base',
        action: `${amount(arm.quoteSize)} shares each · UP ${cents(live.upBid)} / DOWN ${cents(live.downBid)}`,
        state: 'Quoted', net: null })
    }
    for (const row of btc?.rows ?? []) {
      const score = row.score?.base
      if (row.minutes !== minutes[frame] || row.phase !== 'scored' || !score || score.noFill) continue
      entries.push({ id: row.slug, coin: 'BTC', frame, at: row.startMs, strategy: 'Two-sided · base',
        action: score.paired ? 'Both sides filled' : 'One side filled',
        state: 'Settled', net: score.net, replay: row })
    }
  }
  for (const trade of hype?.rows ?? []) {
    if (trade.reason !== null) continue
    for (const variant of ['signal', 'plain'] as const) {
      const position = trade[variant]
      entries.push({ id: 'hype-' + trade.at + '-' + variant, coin: 'HYPE', frame: '15m', at: trade.observed,
        strategy: variant === 'signal' ? 'BTC-adjusted' : 'Raw HYPE',
        action: `Held 10 ${position.side} · ${money(position.cost, false)} net cost`,
        state: position.net === null ? 'Awaiting outcome' : 'Settled', net: position.net })
    }
  }
  for (const trade of daily) {
    entries.push({ id: 'daily-' + trade.at, coin: 'BTC', frame: '1d', at: trade.observed, strategy: 'Four-minute move',
      action: `Held 10 ${trade.side} · ${money(trade.cost, false)} net cost`,
      state: trade.net === null ? 'Awaiting outcome' : 'Settled', net: trade.net })
  }
  return entries.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id))
}

const paperMarkets = ['BTC 5m', 'BTC 15m', 'BTC 1h', 'BTC 1d', 'HYPE 15m']

export function PaperTrades({ monitored }: { monitored: string[] }) {
  const btc = useRead<Data>('/api/live', true, 60000)
  const hype = useRead<HypeReport>('/api/hype', true, 60000)
  const daily = useRead<{ dailyTrades?: DailyTrade[] }>('/api/discovery', true, 60000)
  const [filter, setFilter] = useState('all')
  const [limit, setLimit] = useState(12)
  const [expanded, setExpanded] = useState<string>()
  const rows = paperEntries(btc.data, hype.data, daily.data?.dailyTrades)
    .filter(row => filter === 'all' || row.coin + ' ' + row.frame === filter)
  const monitoringOnly = filter !== 'all' && !paperMarkets.includes(filter)
  const loading = [btc, hype, daily].some(feed => !feed.data && feed.busy)
  const delayed = [btc, hype, daily].some(feed => feed.failed) || btc.data?.incomplete

  return <section className="ld-panel mb-paper" aria-label="Our paper trades">
    <div className="ld-bar">
      <h2><Activity size={17} aria-hidden="true"/> Our paper trades</h2>
      <label>Market <select value={filter} onChange={event => {
        setFilter(event.target.value)
        setLimit(12)
        setExpanded(undefined)
      }}>
        <option value="all">All active experiments</option>
        <optgroup label="Paper experiments">{paperMarkets.map(name => <option key={name}>{name}</option>)}</optgroup>
        <optgroup label="Monitoring only">{monitored.filter(name => !paperMarkets.includes(name))
          .map(name => <option key={name}>{name}</option>)}</optgroup>
      </select></label>
    </div>
    {delayed && <p className="ld-under" role="status">Some trade results are delayed. Showing available entries.</p>}
    {rows.length ? <>
      <div className="ld-scroll" tabIndex={0} role="region" aria-label="Paper trade ledger">
        <table>
          <thead><tr>{['Window / quote (Vienna)', 'Market', 'Paper action', 'Status', 'Net P&L'].map(title =>
            <th key={title} scope="col">{title}</th>)}</tr></thead>
          <tbody>{rows.slice(0, limit).map(row => <Fragment key={row.id}>
            <tr>
              <td>{day(row.at)} · {clock(row.at)}</td>
              <th scope="row">{row.coin} {row.frame}<small>{row.strategy}</small></th>
              <td>{row.replay ? <button type="button" className="mb-fill-button" aria-expanded={expanded === row.id}
                onClick={() => setExpanded(expanded === row.id ? undefined : row.id)}>{row.action} · Details</button> : row.action}</td>
              <td>{row.state}</td>
              <td data-tone={row.net === null ? undefined : tone(row.net)}>{row.net === null ? 'Pending' : money(row.net)}</td>
            </tr>
            {row.replay && expanded === row.id && <tr><td colSpan={5}><FillDetail row={row.replay} mode="base"/></td></tr>}
          </Fragment>)}</tbody>
        </table>
      </div>
      {limit < rows.length && <div className="mb-load-more"><button type="button" onClick={() => setLimit(limit + 12)}>Show older trades</button></div>}
    </> : <p className="ld-under" role="status">{monitoringOnly
      ? 'This market has public data collection only.'
      : loading ? 'Loading paper trades…' : 'No paper trades available for this market.'}</p>}
    <p className="ld-under">Updates every minute. BTC fill details are verified after market close. Other tracked markets collect public data or forecasts only.</p>
  </section>
}
