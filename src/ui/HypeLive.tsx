import { useEffect, useState } from 'react'
import { Activity, ChartSpline, ChevronLeft, ChevronRight, History, RefreshCw, Scale } from 'lucide-react'
import { LiveChart } from './LiveChart'
import { TapeView } from './LiveDashboard'
import { clock, day, money, seconds, tone, useRead } from './liveData'
import type { Tape } from './liveData'
import { compareHype, HYPE_INTERVAL, skipText } from './hypeData'
import type { HypeReport, HypeRow } from './hypeData'
import './hype.css'

const groupSize=8
const stamp=(at:number)=>day(at)+' · '+clock(at)
const pct=(v:number|null)=>v==null?'Unavailable':(v>0?'+':'')+v.toFixed(3)+'%'
const timeRange=(at:number)=>clock(at)+' to '+clock(at+HYPE_INTERVAL)
const labels={signal:'BTC adjusted',plain:'HYPE alone'}

function Reading({data,now,latest}:{data:HypeReport;now:number;latest?:HypeRow}) {
  const block=Math.floor(now/HYPE_INTERVAL)*HYPE_INTERVAL
  const next=block+(latest?.at===block || now>=block+420000 ? HYPE_INTERVAL : 0)+300000
  const remaining=next<data.end && now<data.end
  const current=latest?.at===block
  return <section className="ld-panel hy-reading">
    <div className="ld-bar">
      <h2><Activity size={17} aria-hidden="true"/>{current?'Opening signal':'Last opening'}</h2>
      <span>{latest ? stamp(latest.at)+' Vienna' : '15 min'}</span>
    </div>
    <div className="hy-read">
      {latest ? <>
        <strong>{latest.reason ? 'Skipped · '+skipText[latest.reason] : 'Paper pick · '+latest.signal.side}</strong>
        <dl className="ld-ledger">
          <div><dt>HYPE move</dt><dd>{pct(latest.hype)}</dd></div>
          <div><dt>BTC move</dt><dd>{pct(latest.btc)}</dd></div>
          <div><dt>Adjusted HYPE</dt><dd>{pct(latest.adjusted)}</dd></div>
        </dl>
        {latest.reason===null && <p>HYPE alone picked {latest.plain.side}. {latest.outcome?'Winner '+latest.outcome+'.':'Waiting for official settlement.'}</p>}
        {latest.reason==='weak' && <p>The adjusted move was smaller than {data.threshold}%.</p>}
      </> : <p>The first check uses four complete minutes of prices from Coinbase.</p>}
      <p>{remaining?(next<=now?'Checking this opening.':'Next check around '+clock(next)+' Vienna.'): 'No more entries scheduled.'}</p>
    </div>
  </section>
}

function HistoryList({rows}:{rows:HypeRow[]}) {
  const [offset,setOffset]=useState(0)
  const max=Math.max(0,Math.ceil(rows.length/groupSize)-1)
  const page=Math.min(max,offset)
  const recent=[...rows].reverse().slice(page*groupSize,(page+1)*groupSize)
  return <section className="ld-panel hy-history">
    <div className="ld-bar"><h2><History size={17} aria-hidden="true"/> HYPE paper history</h2><span>15 min · Vienna</span></div>
    {!rows.length ? <p className="ld-blank">Waiting for the first check.</p> : <>
      <div className="hy-line ld-head"><span>Open</span><span>Adjusted</span><span>Alone</span><span>Winner</span><span>Net</span></div>
      {recent.map(row=><details key={row.at} className="ld-entry">
        <summary className="hy-line">
          <span className="ld-num"><span className="ld-day">{day(row.at)} · </span>{clock(row.at)}</span>
          {row.reason===null ? <>
            <span>{row.signal.side}</span><span>{row.plain.side}</span><span>{row.outcome??'Pending'}</span>
            <strong className="ld-num" data-sign={tone(row.signal.net??0)}>{money(row.signal.net)}</strong>
          </> : <span className="hy-skip">{skipText[row.reason]} · No trade</span>}
        </summary>
        <div className="ld-detail">
          <strong>{day(row.at)} · {timeRange(row.at)} Vienna</strong>
          <p>HYPE {pct(row.hype)} · BTC {pct(row.btc)} · Adjusted {pct(row.adjusted)}</p>
          {row.reason===null && <>
            <p>Book sampled at {seconds(row.observed)}. Each simulation starts with $10 in complete pairs.</p>
            {(['signal','plain'] as const).map(mode=><p key={mode}>{labels[mode]} · {row[mode].side} · Cost after sale {money(row[mode].cost,false)} · Net {row.outcome?money(row[mode].net):'pending'}</p>)}
          </>}
          <a href={'https://polymarket.com/event/hype-updown-15m-'+row.at/1000} target="_blank" rel="noopener noreferrer">Check this market on Polymarket</a>
        </div>
      </details>)}
      <div className="ld-pagination">
        <span>{recent[0] && day(recent[0].at)} · {page*groupSize+1} to {page*groupSize+recent.length} of {rows.length}</span>
        {max>0 && <div>
          <button disabled={!page} aria-label="Newer HYPE markets" onClick={()=>setOffset(page-1)}><ChevronLeft size={17}/></button>
          <button disabled={page===max} aria-label="Older HYPE markets" onClick={()=>setOffset(page+1)}><ChevronRight size={17}/></button>
        </div>}
      </div>
    </>}
  </section>
}

function Comparison({data,stats}:{data:HypeReport;stats:ReturnType<typeof compareHype>}) {
  return <section className="ld-panel ld-limit hy-compare">
    <div className="ld-bar"><h2><Scale size={17} aria-hidden="true"/> Does removing BTC help?</h2>
      <span>Same {stats.settled} settled markets</span>
    </div>
    <div className="ld-limit-body">
      <div>
        <table aria-label="HYPE matched paper results">
          <thead><tr><th scope="col">Prediction</th><th scope="col">Won</th><th scope="col">Net</th><th scope="col">1¢ worse</th></tr></thead>
          <tbody>{(['signal','plain'] as const).map(mode=>{
            const s=stats[mode]
            return <tr key={mode}>
              <th scope="row">{labels[mode]}</th>
              {stats.settled ? <>
                <td>{s.wins}/{stats.settled}</td>
                <td data-sign={tone(s.net??0)}>{money(s.net)}</td>
                <td data-sign={tone(s.stress??0)}>{money(s.stress)}</td>
              </> : <td colSpan={3}>Waiting for settlement</td>}
            </tr>
          })}</tbody>
        </table>
        <p className="hy-note">{stats.changed
          ? 'The picks differed '+stats.changed+' times. The adjusted pick won '+stats.changedWins+' of those.'
          : 'No settled markets with different picks yet.'}</p>
      </div>
      <div className="ld-limit-rules">
        <strong>HYPE move minus {data.beta} × BTC move</strong>
        <p>We follow the remaining move if it reaches {data.threshold}% in either direction. The comparison follows HYPE alone on the same openings.</p>
        <p>Both use the first four minutes. Around minute five we sample the available bids. Only official Polymarket results count.</p>
      </div>
    </div>
    <details className="ds-notes">
      <summary>Why HYPE and how we count a trade</summary>
      <p>Over the week ending 13 Dec at 00:00 Vienna, HYPE and BTC moved in opposite directions in 188 of 672 Coinbase intervals. They still often moved together. The multiplier is fixed from those earlier 15-minute returns.</p>
      <p>Each paper test splits $10 into ten UP and DOWN pairs, sells the opposite shares into the bids and holds the pick. Net includes the quoted taker fee. The stress column lowers each sale price by 1¢ per share. Actual execution can differ.</p>
      <p>We skip flat HYPE prices, small adjusted moves, incomplete prices, unverified markets, late checks and books without ten shares of usable depth on both sides. A skipped or unresolved market adds nothing to either total.</p>
      <p>Coinbase USD prices drive the predictions. Polymarket settles using its own price source. This test is separate from the BTC results.</p>
    </details>
  </section>
}

export function HypeLive() {
  const report=useRead<HypeReport>('/api/hype')
  const tape=useRead<Tape>('/api/hype/tape')
  const data=report.data
  const stats=compareHype(data?.rows??[])
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{
    const refresh=()=>setNow(Date.now())
    const timer=window.setInterval(refresh,15000)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{
      clearInterval(timer)
      document.removeEventListener('visibilitychange',refresh)
    }
  },[])
  const ended=data && now>=data.end
  const stale=report.failed || (data?.checked!=null && data.checked<data.stop && now-data.checked>8*60000)
  const status=stale?'Last update delayed':!data?'Connecting':!data.checked?'Waiting for start':
    ended ? data.checked>=data.stop?'Finished':'Checking outcomes':'Recording'
  const {net,points}=stats.signal
  return <div className="container ld-root hy-root">
    <section className="ld-sun" aria-label="HYPE 15 minute experiment">
      <div className="ld-view">
        <h1>HYPE 15m <span>/</span> BTC adjusted · Net paper profit</h1>
        <div className={'ld-result'+(net==null?' ld-wait':'')} aria-live="polite">
          {net==null?(ended?'No settled trades':'Awaiting results'):money(net)}
        </div>
        <p>{data ? stats.settled+' settled · '+stats.pending+' pending · '+(stats.skipped-stats.missed)+' skipped · '+stats.missed+' missed' : 'Checking the HYPE study'}</p>
        <p>Hyperliquid · Separate paper test · $10 per simulation</p>
      </div>
      <div className="ld-sync">
        <div><strong data-active={status==='Recording'}>{status}</strong>
          <span>{data?.checked ? seconds(data.checked)+' Vienna · 5 min checks' : 'Refresh every 30s'}</span>
        </div>
        <button type="button" onClick={()=>{report.refresh();tape.refresh()}} disabled={report.busy}
          aria-label="Refresh HYPE dashboard"><RefreshCw size={17} className={report.busy?'ld-spin':''}/></button>
      </div>
    </section>
    {data?.local && <div className="ld-ribbon" role="status"><span><strong>Local preview</strong> · This HYPE test records while this Mac and server are running. Cloud results stay separate.</span></div>}
    {stale && <div className="ld-warning" role="status">Could not verify a current study update. {data?.checked && 'Last check '+stamp(data.checked)+' Vienna.'} Retrying every 30 seconds.</div>}
    {data && <>
      <div className="ld-grid">
        <section className="ld-panel ld-chart">
          <div className="ld-bar"><h2><ChartSpline size={18} aria-hidden="true"/> Cumulative paper profit</h2><span>BTC adjusted</span></div>
          <LiveChart interval="15m" startMs={data.start??undefined} points={points}/>
          <p className="ld-under">{data.start!=null ? stamp(data.start)+' to '+stamp(data.end)+' Vienna' : 'Waiting for the first scheduled scan'} · After simulated fees</p>
        </section>
        <Reading data={data} now={now} latest={data.rows.at(-1)}/>
      </div>
      <Comparison data={data} stats={stats}/>
    </>}
    <div className="ld-grid ld-secondary">
      {data ? <HistoryList rows={data.rows}/> : <div className="ld-panel ld-loading" role="status">{status}</div>}
      <TapeView tape={tape.data} failed={tape.failed} market="15m" coin="HYPE"/>
    </div>
  </div>
}
