import { useEffect, useState } from 'react'
import { FlaskConical, RefreshCw, Sunrise } from 'lucide-react'
import { clock, day, markets, money, seconds, tone, useRead } from './liveData'
import type { Market } from './liveData'
import { ModelPanel } from './ModelPanel'
import type { ModelStudy } from './ModelPanel'

type Score = {
  id:number; trades:number; wins:number; net:number|null; stress:number|null
  drawdown:number|null; available:boolean; passes:boolean
}
type Period = {start:number; end:number; expected:number; used:number; spot:number; scores:Score[]}
type Phase = 'fit'|'screen'|'forward'
type Arm = {
  fit:Period; screen:Period|null; forward:Period|null; pick:number|null; lockedAt:number|null
}
type Report = {
  asOf:number; end:number; screenEnd:number; names:string[]; arms:Record<Market,Arm>
  ml?:Partial<Record<Market,ModelStudy|null>>
  daily:{total:number; opened:number; settled:number; missed:number; next:number|null; net:number|null; stress:number|null}
}
const when=(ms:number)=>day(ms)+' · '+clock(ms)
const phaseNames={fit:'1. Learn',screen:'2. Compare',forward:'3. Future test'}
const definitions=[
  'Hold the side priced above 50¢.',
  'Hold the side priced below 50¢.',
  'Follow the price change between the first two seconds and the next two.',
  'Take the opposite side of that change.',
  'Follow the five-minute BTC/USD move on Coinbase ending one minute before open.',
  'Follow Coinbase only when the Polymarket favourite points the other way.',
]
function ruleName(names:string[],id:number){
  return names[id%names.length]+(id>=names.length?' · selective':'')
}

function Board({arm,data,market}:{arm:Arm;data:Report;market:Market}){
  const [selected,setSelected]=useState<Phase>()
  const current=arm.forward?'forward':arm.screen?'screen':'fit'
  const phase=selected && arm[selected]?selected:current
  const p=arm[phase]??arm.fit
  const chosen=arm.forward?.scores.find(s=>s.id===arm.pick)
  return (
    <section className="ld-panel ld-limit ds-board">
      <div className="ld-bar">
        <h2><FlaskConical size={17} aria-hidden="true"/> BTC {market} · Strategy search</h2>
        <div className="ld-markets" role="group" aria-label="Study period">
          {(['fit','screen','forward'] as const).map(key=><button key={key} type="button"
            aria-pressed={phase===key} disabled={!arm[key]} onClick={()=>setSelected(key)}>{phaseNames[key]}</button>)}
        </div>
      </div>
      <div className="ds-body">
        <div>
          <div className="ds-count">
            <strong>{p.used} of {p.expected} closed markets usable</strong>
            <span>{p.spot} with Coinbase data</span>
          </div>
          <p>{when(p.start)} to {when(p.end)} Vienna time</p>
          <table aria-label={'Paper strategy results for BTC '+market}>
            <thead><tr><th scope="col">Rule</th><th scope="col">Trades</th><th scope="col">Net</th>
              <th scope="col">1¢ worse</th><th scope="col" className="ds-extra">Max drop</th></tr></thead>
            <tbody>{p.scores.map(s=><tr key={s.id} className={phase!=='fit' && arm.pick===s.id?'ds-pick':undefined}>
              <th scope="row">{ruleName(data.names,s.id)}{phase!=='fit' && arm.pick===s.id?' (locked)':''}</th>
              {s.trades ? <>
                <td>{s.trades}</td>
                <td data-sign={tone(s.net??0)}>{money(s.net)}</td>
                <td data-sign={tone(s.stress??0)}>{money(s.stress)}</td>
                <td className="ds-extra">{money(s.drawdown,false)}</td>
              </> : <td colSpan={4}>{s.available?'No trades':'Too little data'}</td>}
            </tr>)}</tbody>
          </table>
          <p>Modelled after fees. The stress test sells each share for 1¢ less. Missing or unsettled markets stay out.</p>
        </div>
        <aside className="ld-limit-rules">
          <strong>{arm.lockedAt ? chosen ? 'Locked for future markets' : 'No rule qualified' :
            arm.screen ? 'Comparing 12 rules' : 'Learning from six signals'}</strong>
          {chosen && <p><b>{ruleName(data.names,chosen.id)}</b> · {chosen.trades ? money(chosen.net)+' on '+chosen.trades+' future trades' : 'Waiting for trades'}</p>}
          {!arm.lockedAt && <p>{arm.screen ? 'The six original rules now compete against versions that skip expensive entries.' :
            'The first results estimate how often each rule picks the winner. They cannot qualify a rule.'}</p>}
          <p>{arm.lockedAt ? 'Selection locked '+when(arm.lockedAt)+'. Other rows are comparisons only.' :
            'Selection closes '+when(data.screenEnd)+'. After 45 minutes for settlement, the choice locks for the next full hour.'}</p>
          <p>To qualify, a rule needs 20 trades, a profit in both halves at worse prices and a profit without its best trade. The highest qualifying stressed net wins.</p>
          <p>Each duration stands alone. A positive replay can still lose on new markets.</p>
        </aside>
      </div>
      <details className="ds-notes">
        <summary>How the rules work</summary>
        {definitions.map((text,i)=><p key={text}><b>{data.names[i]}</b> · {text}</p>)}
        <p>Prices use trade sizes as weights and convert DOWN to 1 minus its price. Favourites use seconds 2 to 4. Ties and missing signals skip the trade.</p>
        <p>Each selective rule needs 20 training trades. Its estimated chance of winning is (wins + 10) divided by (trades + 20). It needs at least 2¢ of expected gain per share after fees and the 1¢ stress.</p>
        <p>Each simulation starts with $10 split into 10 UP and 10 DOWN shares. It sells the opposite side at recorded bids around second 5 and holds the chosen side to the official result. The model assumes immediate fills at displayed depth and no split or redemption costs. Max drop measures the largest fall from an earlier cumulative profit peak.</p>
        <p>The study requires at least 80% coverage in both learning and comparison, including Coinbase coverage for BTC rules. The comparison needs at least 20 hours. The last period never changes the pick.</p>
      </details>
    </section>
  )
}

export function Discovery(){
  const [market,setMarket]=useState<Market>('5m')
  const read=useRead<Report|{waiting:true}>('/api/discovery')
  const data=read.data && 'arms' in read.data ? read.data : null
  const d=data?.daily
  const [now,setNow]=useState(()=>Date.now())
  useEffect(()=>{
    const timer=window.setInterval(()=>setNow(Date.now()),60000)
    return ()=>window.clearInterval(timer)
  },[])
  const stale=data && data.asOf<data.end && now-data.asOf>15*60000
  return <div className="container ld-root ds-root">
    <section className="ld-sun">
      <div className="ld-view">
        <h1>Automatic strategy search · Paper only</h1>
        <div className="ld-result">{!data?'Connecting':data.asOf>=data.end?'Recording ended':
          data.arms[market].forward?'Future test':data.arms[market].screen?'Comparing rules':'Learning'}</div>
        <p>BTC · {data?'Updated '+when(data.asOf)+' Vienna':'Checking the scheduled study'}</p>
        <div className="ld-markets" role="group" aria-label="Strategy duration">
          {markets.map(id=><button key={id} type="button" aria-pressed={market===id}
            onClick={()=>setMarket(id)}>{id==='1h'?'1 hour':id==='5m'?'5 min':'15 min'}</button>)}
        </div>
      </div>
      <div className="ld-sync">
        <div><strong>Cloud study</strong><span>{data?seconds(data.asOf)+' Vienna':'5 min checks'}</span></div>
        <button type="button" aria-label="Refresh study" onClick={read.refresh} disabled={read.busy}>
          <RefreshCw size={17} className={read.busy?'ld-spin':''}/></button>
      </div>
    </section>
    {(read.failed||stale) && <p className="ld-warning" role="alert">Study update delayed. {data?'Showing the last report. ':''}Retrying automatically.</p>}
    {!data && !read.failed && <p className="ld-panel ld-blank" role="status">{read.data?'Waiting for the first scheduled scan.':'Reading the study...'}</p>}
    {data && <ModelPanel key={'ml'+market} market={market} study={data.ml?.[market]}/>}
    {data && <Board key={market} market={market} arm={data.arms[market]} data={data}/>}
    {d && <section className="ld-panel ld-limit">
      <div className="ld-bar"><h2><Sunrise size={18} aria-hidden="true"/> Daily BTC observation</h2><span>Separate test</span></div>
      <div className="ld-limit-body">
        <div><strong>{d.settled} of {d.total} settled · {d.opened-d.settled} pending · {d.missed} missed</strong>
          <p>{d.settled ? money(d.net)+' net · '+money(d.stress)+' at 1¢ worse' : 'No settled trades yet.'}</p>
          {d.next && <p>Next observation {when(d.next)} Vienna</p>}</div>
        <p>Follow the first four minutes of BTC/USD on Coinbase and sample the daily Polymarket book at minute five. Six markets are too few to select a strategy.</p>
      </div>
    </section>}
  </div>
}
