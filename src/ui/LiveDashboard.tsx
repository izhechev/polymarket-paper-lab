import { useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, RefreshCw, Radio, History, Activity, ChartSpline, PieChart, Timer } from 'lucide-react'
import type { ReplayRunKind } from '@/domain/types'
import { Segmented } from './components'
import { LiveChart } from './LiveChart'
import { amount, cents, clock, day, expiryComparison, markets, minutes, money, reportCurve, seconds, stateLabels, tone, useRead, winStats } from './liveData'
import type { Arm, Data, Detail, Market, Net, Row, Tape, TestPeriod } from './liveData'

type Mode = ReplayRunKind
const PAGE = 8

function status(arm:Arm|undefined|null, offline:boolean) {
  if (!arm) return offline ? 'Unavailable' : 'Connecting'
  if (offline || (arm.savedReport && ['scheduled','recording','resolving'].includes(arm.state)) || (['recording','resolving','scheduled'].includes(arm.state) && arm.lastPollMs &&
      Date.now()-arm.lastPollMs > 120000)) return 'Last known'
  if (arm.issue) return 'Feed issue'
  return stateLabels[arm.state] ?? 'Unknown'
}

function label(row:Row, s:Net|undefined) {
  if (s) return s.noFill ? 'No fill' : s.paired ? 'Paired' : 'One-sided'
  return row.phase==='missed' ? 'Missed' : row.phase==='excluded' ? 'Excluded' : 'Pending'
}

export function FillDetail({row,mode}:{row:Row;mode:Mode}){
  const read=useRead<Detail>('/api/window?slug='+encodeURIComponent(row.slug),false)
  const d=read.data?.[mode]
  if(read.failed || (d && (read.data?.slug!==row.slug || d.net!==row.score?.[mode].net))) return (
    <div className="ld-detail" role="status">Could not verify this replay. <button onClick={read.refresh}>Retry</button></div>
  )
  if(!d) return <div className="ld-detail" role="status">Checking the recorded market...</div>
  return <div className="ld-detail">
    <strong>Simulated fills · {day(row.startMs)} · {clock(row.startMs)} to {clock(row.endMs)}</strong>
    <p>{money(d.reservedCash,false)} reserved · {money(d.entryCost,false)} spent · {amount(d.pairs)} pairs · {money(d.exitFees,false)} exit fees</p>
    {!d.fills.length && <p>Neither bid filled under these queue assumptions.</p>}
    {d.fills.map((f,i)=><div key={i}><time>{seconds(row.startMs+f.atMs)}</time> Bought {amount(f.size)} {f.side} at {cents(f.price)}</div>)}
    {d.exits.map(e=><div key={e.side}>
      {e.soldShares>0 && e.avgPrice!=null && <>Sold {amount(e.soldShares)} {e.side} at {cents(e.avgPrice)} on average. </>}
      {e.unsoldShares>0 && <>{amount(e.unsoldShares)} {e.side} held to settlement paid {money(e.settlementPayout,false)}.</>}
    </div>)}
  </div>
}

function CurrentPaperTrade({arm,rows,mode}:{arm:Arm;rows:Row[];mode:Mode}){
  const live=arm.live
  const latest=[...rows].reverse().find(row=>row.phase==='scored' && row.score?.[mode])
  const [detail,setDetail]=useState(false)
  return <section className="ld-panel ld-current" aria-label="Current paper trade">
    <div className="ld-bar"><h2><Activity size={17} aria-hidden="true"/> Current paper trade</h2><span>Recorder · refreshes every minute</span></div>
    {live && arm.state==='recording' ? <div className="ld-current-body">
      <strong>BTC {clock(arm.current?.startMs??arm.asOfMs)} market · {live.phase}</strong>
      <p>Entry bids · UP {live.upBid!=null?cents(live.upBid):'pending'} / DOWN {live.downBid!=null?cents(live.downBid):'pending'} · {arm.quoteSize} shares each</p>
      <p>{live.trades!=null?live.trades+' public prints received':'Waiting for trade count'} · last recorder update {seconds(live.observedAt)} Vienna</p>
      <p>Simulated fills and profit appear after the recording closes and the official outcome is verified. Public prints alone do not prove our bids filled.</p>
    </div> : <p className="ld-current-body">{arm.state==='recording'?'Waiting for the current market from the recorder.':'No market recording now.'}</p>}
    {latest && <div className="ld-current-settled">
      <button type="button" aria-expanded={detail} onClick={()=>setDetail(v=>!v)}>
        Last verified market · {day(latest.startMs)} {clock(latest.startMs)} · {label(latest,latest.score?.[mode])} · {money(latest.score?.[mode].net)}
      </button>
      {detail && <FillDetail key={latest.slug+mode} row={latest} mode={mode}/>}
    </div>}
  </section>
}

function HistoryList({rows,mode}:{rows:Row[];mode:Mode}){
  const [offset,setOffset]=useState(0)
  const [opened,setOpened]=useState<string>()
  const max=Math.max(0, Math.ceil(rows.length/PAGE)-1)
  const page=Math.min(max,offset)
  const recent=[...rows].reverse().slice(page*PAGE,(page+1)*PAGE)
  return <section className="ld-panel ld-history" aria-label="Paper history">
    <div className="ld-bar">
      <h2><History size={17}/> Paper history</h2>
      <span>Simulated · Vienna</span>
    </div>
    {!rows.length ? <p className="ld-blank">Completed markets will appear here.</p> : <>
      <div className="ld-line ld-head"><span>Closed</span><span>Fill</span><span>Winner</span><span>Net</span><span /></div>
      {recent.map(row=>{
        const s=row.score?.[mode]
        const expanded=opened===row.slug
        const line=<>
          <span className="ld-num"><span className="ld-day">{day(row.endMs)} · </span>{clock(row.endMs)}</span>
          <span>{label(row,s)}</span>
          <span>{row.outcome??'...'}</span>
          <strong className="ld-num" data-sign={s?tone(s.net):undefined}>{s?money(s.net):'...'}</strong>
          {s && <ChevronDown size={16} aria-hidden="true"/>}
        </>
        return <div key={row.slug} className="ld-entry">
          {s ? <button className="ld-line" onClick={()=>setOpened(expanded?undefined:row.slug)} aria-expanded={expanded}
            aria-label={day(row.endMs)+' '+clock(row.endMs)+', '+label(row,s)+', winner '+row.outcome+', net '+money(s.net)+'. Inspect simulated fills'}>
            {line}</button> : <div className="ld-line ld-pending">{line}</div>}
          {expanded && s && <FillDetail row={row} mode={mode}/>}
        </div>
      })}
      <div className="ld-pagination">
        <span>{recent[0] && day(recent[0].endMs)} · {page*PAGE+1} to {page*PAGE+recent.length} of {rows.length}</span>
        {max>0 && <div>
          <button disabled={!page} aria-label="Newer markets" onClick={()=>setOffset(page-1)}><ChevronLeft size={17}/></button>
          <button disabled={page===max} aria-label="Older markets" onClick={()=>setOffset(page+1)}><ChevronRight size={17}/></button>
        </div>}
      </div>
    </>}
  </section>
}

export function TapeView({tape,failed,market,coin='BTC'}:{tape:Tape|undefined;failed:boolean;market:Market;coin?:'BTC'|'HYPE'}){
  return <section className="ld-panel ld-tape">
    <div className="ld-bar">
      <h2><Radio size={17}/> Market trades</h2>
      <span>{coin} · {market}</span>
    </div>
    <p className="ld-caption">Public Polymarket trades, separate from paper fills.</p>
    {failed && <p className="ld-warning" role="status">{tape?'Last update '+seconds(tape.asOfMs)+'. ':''}Public feed unavailable. Retrying in 30s.</p>}
    {tape ? <>
      <div className="ld-prints ld-head"><span>Time</span><span>Order</span><span>Price</span><span>Shares</span></div>
      {!tape.trades.length && <p className="ld-blank">Waiting for the first reported trade.</p>}
      <div className="ld-scroll" tabIndex={0} role="region" aria-label="Recent public trades">
        {tape.trades.map((t,i)=><div className="ld-prints" key={t.at+'-'+i}>
          <time>{seconds(t.at)}</time>
          <span>{t.direction==='BUY'?'Buy ':t.direction==='SELL'?'Sell ':''}<strong>{t.side}</strong></span>
          <span>{cents(t.price)}</span>
          <span>{amount(t.size)}</span>
        </div>)}
      </div>
      <p className="ld-caption ld-end">{clock(tape.startMs)} to {clock(tape.endMs)} · Vienna · May be delayed</p>
    </> : !failed && <p className="ld-blank" role="status">Reading public trades...</p>}
  </section>
}

function Results({arm,mode,stats}:{arm:Arm;mode:Mode;stats:ReturnType<typeof winStats>}){
  const s=arm[mode]
  const rate=stats?.rate
  return <section className="ld-panel ld-stats">
    <div className="ld-bar">
      <h2><PieChart size={17}/> Win rate</h2>
      <span>Modelled</span>
    </div>
    <div className="ld-stat-in">
      <div className="ld-ratio">
        <strong>{rate!=null ? rate.toFixed(1)+'%' : stats ? 'Pending' : 'Unavailable'}</strong>
        <span>{stats?.filled ? stats.wins+' of '+stats.filled+' filled markets' : !stats ? 'Waiting for full history' : 'No scored fills yet'}</span>
      </div>
      {stats && stats.filled>0 && <>
        <div className="ld-track" aria-hidden="true"><i style={{flex:stats.wins}}/><i style={{flex:stats.losses}}/><i style={{flex:stats.flat}}/></div>
        <div className="ld-wins"><span>{stats.wins} won</span><span>{stats.losses} lost</span><span>{stats.flat} flat</span></div>
      </>}
      <dl className="ld-ledger">
        <div><dt>Both bids filled</dt><dd>{s?.paired??'...'}</dd></div>
        <div><dt>One side filled</dt><dd>{s?.oneSided??'...'}</dd></div>
        <div><dt>Neither filled</dt><dd>{s?.noFill??'...'}</dd></div>
        <div><dt>Exit fees paid</dt><dd>{money(s?.fees,false)}</dd></div>
      </dl>
      <p>Wins count filled markets with a profit after fees. Unresolved markets stay out.</p>
    </div>
  </section>
}

function BidLimitTest({rows, mode, market, cutoff, expected}:{
  rows:Row[]; mode:Mode; market:Market; cutoff:number; expected:number
}) {
  const [selection, setSelection] = useState<TestPeriod>()
  const {period, synced, matched, total, totals} = expiryComparison(rows, mode, expected, cutoff, selection)
  const queue = mode === 'base' ? 'Base' : 'Conservative'
  const scope = 'BTC ' + market + ' · ' + queue + ' queue'
  return <section className="ld-panel ld-limit" aria-label="Bid lifetime comparison">
    <div className="ld-bar">
      <h2><Timer size={17} aria-hidden="true"/> 10-second bid test</h2>
      <Segmented<TestPeriod> ariaLabel="Markets to compare" value={period} onChange={setSelection}
        options={[{value:'earlier',label:'Earlier replay'},{value:'forward',label:'Forward test'}]} />
    </div>
    <div className="ld-limit-body">
      <div>
        <p className="ld-limit-status" role="status">
          <strong>{scope}</strong>
          <span>{!synced ? 'Syncing scored markets' : !total ? 'Awaiting scored markets'
            : matched + ' of ' + total + ' scored markets compared'}</span>
        </p>
        {totals && <table aria-label={scope + ' simulated results'}>
          <thead><tr>
            <th scope="col">Paper results</th><th scope="col">Original</th><th scope="col">10s limit</th>
          </tr></thead>
          <tbody>
            <tr>
              <th scope="row">Net after fees</th>
              {(['original', 'expiry'] as const).map(rule => {
                const result = totals[rule]
                return <td key={rule} data-sign={tone(result.net)}>
                  {result.noFill === total ? 'No trades' : money(result.net)}
                </td>
              })}
            </tr>
            <tr><th scope="row">Both sides</th><td>{totals.original.paired}</td><td>{totals.expiry.paired}</td></tr>
            <tr><th scope="row">One side</th><td>{totals.original.oneSided}</td><td>{totals.expiry.oneSided}</td></tr>
            <tr><th scope="row">No fills</th><td>{totals.original.noFill}</td><td>{totals.expiry.noFill}</td></tr>
          </tbody>
        </table>}
      </div>
      <div className="ld-limit-rules">
        <strong>Markets opening {period === 'forward' ? 'from' : 'before'} {day(cutoff)}, {clock(cutoff)} Vienna time</strong>
        <p><b>Original</b> cancels the opposite bid 10 seconds after the first fill.</p>
        <p><b>10s limit</b> places bids once both order books arrive and cancels both bids 10 seconds later.</p>
        <p>Both simulations allow 250 ms for cancellation and try to sell unpaired shares near close. Markets with no fills count as skipped.</p>
      </div>
    </div>
  </section>
}

function Comparison({data,mode}:{data:Data;mode:Mode}){
  const match=data.matched
  return <section className="ld-panel ld-comparison">
    <div className="ld-bar"><h2><Activity size={17}/> Same hours, different markets</h2>
      {match && <span>{match.hours} complete {match.hours===1?'hour':'hours'}</span>}
    </div>
    {match ? <div className="ld-matched">{markets.map(id=><span key={id}>BTC {id} <strong>{money(match[mode][id])}</strong></span>)}</div> : null}
    <p className="ld-caption">{match?'Only hours with all 17 outcomes scored count here.':'Waiting for a full hour with all 12 five-minute, 4 fifteen-minute and 1 hourly markets scored.'} The three tests overlap. Keep their results separate.</p>
  </section>
}

export function LiveDashboard(){
  const [market,setMarket]=useState<Market>('5m')
  const [mode,setMode]=useState<Mode>('base')
  const report=useRead<Data>('/api/live',true,60000)
  const tape=useRead<Tape>('/api/tape?market='+market)
  const data=report.data
  const arm=data?.arms[market]
  const rows=data?.rows.filter(r=>r.minutes===minutes[market])??[]
  const stats=arm ? winStats(rows,mode,arm.scored) : null
  const curve=stats?.points ?? (arm ? reportCurve(rows,mode,arm,market) : [])
  const s=arm?.[mode]
  const state=status(arm,report.failed || (!!data && !arm))
  const scheduled=state==='Scheduled'
  const starting=!s && arm?.scored===0 && (scheduled || state==='Recording')
  const net=starting ? 0 : s?.net
  const queue=mode==='base'?arm?.baseQueue:arm?.conservativeQueue
  const indexing=arm && (!stats || rows.length!==arm.captured+arm.missed)
  return <div className="container ld-root">
    <section className="ld-sun" aria-label="Weekly BTC paper test">
      <div className="ld-view">
        <h1>BTC {market} <span>/</span> Original strategy · Net paper profit</h1>
        <div className={'ld-result'+(net==null?' ld-wait':'')} aria-live="polite">
          {net!=null ? money(net) : state}
        </div>
        {starting && <p><strong>Awaiting first result</strong></p>}
        <p>{arm ? scheduled ? 'Starts '+day(arm.startMs)+' at '+clock(arm.startMs)+' Vienna time' :
          arm.scored+' scored · '+arm.pendingOutcomes+' pending · '+arm.missed+' missed · '+arm.excluded+' excluded'
          : report.failed||data ? 'Could not reach this recorder.' : 'Connecting to the weekly experiment...'}</p>
        <div className="ld-markets" role="group" aria-label="BTC market duration">
          {markets.map(id=><button key={id} aria-pressed={id===market} onClick={()=>setMarket(id)}>{id==='1h'?'1 hour':id==='5m'?'5 min':'15 min'}</button>)}
        </div>
      </div>
      <div className="ld-sync">
        <div><strong data-active={state==='Recording'}>{state}</strong>
          <span>{arm ? seconds(arm.asOfMs)+' Vienna · 1 min' : 'Refresh every minute'}</span>
        </div>
        <button type="button" onClick={()=>{report.refresh();tape.refresh()}} disabled={report.busy}
          aria-label="Refresh dashboard" title="Refresh dashboard"><RefreshCw size={17} className={report.busy?'ld-spin':''}/></button>
      </div>
    </section>
    {(report.failed || (data && !arm) || state==='Last known' || state==='Feed issue') &&
      <div className="ld-warning" role="alert">{arm ? 'The recorder update is delayed. Last poll '+(arm.lastPollMs?day(arm.lastPollMs)+' at '+seconds(arm.lastPollMs):'unknown')+'.' : 'Recorder unavailable.'} Retrying every 30 seconds.</div>}
    {indexing && <div className="ld-warning" role="status">{data?.needsLogin ? <>Full history needs Cloudflare sign-in. Run <code>npx wrangler login</code> in Terminal.</> : <>Syncing {rows.filter(r=>r.score).length} of {arm.scored} results.</>} The dashed chart uses recorder totals until the history is complete.</div>}
    {arm && <CurrentPaperTrade arm={arm} rows={rows} mode={mode}/>}
    <div className="ld-grid">
      <section className="ld-panel ld-chart">
        <div className="ld-bar">
          <h2><ChartSpline size={18}/> Cumulative paper profit</h2>
          <Segmented<Mode> ariaLabel="Queue assumption" value={mode} onChange={setMode}
            options={[{value:'base',label:'Base'},{value:'conservative',label:'Conservative'}]}/>
        </div>
        {arm && (stats || curve.length) ? <LiveChart interval={market} startMs={arm.startMs} points={curve} key={market+mode}/> :
          <p className="ld-loading" role="status">{!arm ? state : 'Verifying market history...'}</p>}
        {arm && <p className="ld-under">
          Only reported sells on the same outcome can fill a simulated bid.<br/>
          After fees · {arm.quoteSize} shares per bid · assumes {queue} shares ahead in line
        </p>}
      </section>
      {arm ? <Results arm={arm} mode={mode} stats={stats}/> :
        <section className="ld-panel ld-loading" role="status">{state} · Win rate</section>}
    </div>
    {arm && data?.forwardStartMs != null && <BidLimitTest key={market} rows={rows} market={market}
      mode={mode} cutoff={data.forwardStartMs} expected={arm.scored}/>}
    {arm && <div className="ld-ribbon">
      <span><strong>New run · {day(arm.startMs)} {clock(arm.startMs)} to {day(arm.endMs)} {clock(arm.endMs)} Vienna</strong> · {arm.captured} of {arm.expected.toLocaleString('en-US')} markets recorded</span>
      {arm.current && <span>Bids at entry · UP {arm.current.upBid!=null?cents(arm.current.upBid):'...'} / DOWN {arm.current.downBid!=null?cents(arm.current.downBid):'...'}</span>}
    </div>}
    <div className="ld-grid ld-secondary">
      <HistoryList key={market} mode={mode} rows={rows}/>
      <TapeView tape={tape.data} failed={tape.failed} market={market}/>
    </div>
    {data && <Comparison data={data} mode={mode}/>}
  </div>
}
