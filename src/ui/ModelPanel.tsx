import { useState } from 'react'
import { BrainCircuit } from 'lucide-react'
import { clock, day, money, tone } from './liveData'
import type { Market } from './liveData'

type Metrics={
  brier:number|null; trades:number; wins:number; net:number|null; stress:number|null
  drawdown:number|null; withoutBest:number|null
}
type Trial={
  trained:number; up:number; locked:number; from:number; end:number; n:number; ended:number
  model:Metrics; market:Metrics; bins:{n:number;forecast:number|null;up:number}[]
}
export type ModelStudy={
  minimum:number; perClass:number; archived:number; n:number; up:number
  finalLocked:boolean; cutoff:number; pilot:Trial|null; final:Trial|null
}
const at=(ms:number)=>day(ms)+' · '+clock(ms)
const pct=(x:number)=>(x*100).toFixed(1)+'%'
const columns=['model','market'] as const

function Comparison({trial}:{trial:Trial}){
  return <>
    <table aria-label="Model and market on the same recorded windows">
      <thead><tr><th scope="col">Paper results</th><th scope="col">Model</th><th scope="col">Market price</th></tr></thead>
      <tbody>
        <tr><th scope="row">Forecast error</th>
          {columns.map(k=><td key={k}>{trial[k].brier?.toFixed(4)??'Pending'}</td>)}
        </tr>
        <tr><th scope="row">Trades</th>{columns.map(k=><td key={k}>{trial[k].trades}</td>)}</tr>
        <tr><th scope="row">Profitable</th>{columns.map(k=><td key={k}>{trial[k].wins}</td>)}</tr>
        {([['net','Net after fees'],['stress','1¢ worse'],['withoutBest','1¢ worse without top gain'],['drawdown','Max drop']] as const).map(([field,label])=>
          <tr key={field}><th scope="row">{label}</th>
            {columns.map(k=>{
              const v=trial[k][field]
              return <td key={k} data-sign={v!=null && field!=='drawdown'?tone(v):undefined}>
                {v===null?'No trades':money(v,field!=='drawdown')}
              </td>
            })}
          </tr>
        )}
      </tbody>
    </table>
    <p>Lower forecast error is better. A constant 50% forecast scores 0.2500. A better forecast can still lose money.</p>
  </>
}

function Explanation({trial}:{trial?:Trial|null}){
  return <details className="ds-notes">
    <summary>How the model learns and skips trades</summary>
    <p>Logistic regression starts with the market’s UP price, weighted by trade size in seconds 2 to 4. It learns small corrections from that price, the move since seconds 0 to 2 and the balance of buying and selling across both outcomes. A penalty limits the size of the corrections.</p>
    <p>Both columns apply the same paper trade. Split $10 into ten pairs, sell one side at the recorded bids around second 5 and hold the other to resolution. Skip unless estimated profit is at least 2¢ per share after taker fees and a 1¢ worse sale. This assumes available depth fills instantly and ignores split and redemption overhead.</p>
    <p>The Brier score averages squared probability errors over the same markets, including skipped trades. Only healthy, resolved markets with labelled early prints in both intervals and sufficient bids qualify. Exchange timestamps cannot prove when a live order could have arrived.</p>
    {trial && trial.n>0 && <>
      <table aria-label="Predicted and actual UP rates">
        <thead><tr><th scope="col">Model UP range</th><th scope="col">Count</th><th scope="col">Mean forecast</th><th scope="col">Actual UP</th></tr></thead>
        <tbody>{trial.bins.map((b,i)=>b.n>0 && b.forecast!==null &&
          <tr key={i}><th scope="row">{i*20}% to {(i+1)*20}%</th><td>{b.n}</td><td>{pct(b.forecast)}</td><td>{pct(b.up/b.n)}</td></tr>)}</tbody>
      </table>
      <p>Only populated ranges appear. Small groups can vary widely.</p>
    </>}
  </details>
}

export function ModelPanel({study,market}:{study?:ModelStudy|null;market:Market}){
  const [pilot,setPilot]=useState(false)
  const final=study?.final
  const trial=pilot ? study?.pilot : final??study?.pilot
  const locked=study?.finalLocked
  const phase=trial===final && final?'Final test':'First test'
  return <section className="ld-panel ld-limit ds-board ds-ml" aria-label="Machine learning experiment">
    <div className="ld-bar">
      <h2><BrainCircuit size={18} aria-hidden="true"/> Machine learning · BTC {market}</h2>
      {final && study?.pilot ? <div className="ld-markets" role="group" aria-label="Model version">
        <button type="button" aria-pressed={pilot} onClick={()=>setPilot(true)}>First test</button>
        <button type="button" aria-pressed={!pilot} onClick={()=>setPilot(false)}>Final test</button>
      </div> : <span>{trial?phase:locked?'Insufficient data':'Collecting samples'}</span>}
    </div>
    {!study ? <p className="ld-caption" role="status">Waiting for the next scheduled model update.</p> :
    <div className="ds-body">
      <div>
        {trial ? <>
          <div className="ds-count">
            <strong>Trained on {trial.trained} markets</strong>
            <span>{trial.n} of {trial.ended} later markets scored</span>
          </div>
          <p>Frozen {at(trial.locked)} Vienna · {trial.up} UP and {trial.trained-trial.up} DOWN in training</p>
          {trial.n>0 ? <Comparison trial={trial}/> :
            <p className="ds-ml-wait" role="status">Waiting for eligible outcomes from markets opening {at(trial.from)} Vienna or later.</p>}
        </> : <>
          <div className="ds-count"><strong>{study.n} of {study.minimum} training markets</strong><span>{study.up} UP · {study.n-study.up} DOWN</span></div>
          <progress aria-label="Training sample count" max={study.minimum} value={study.n}/>
          <p>{study.archived} from the earlier run. Training needs at least {study.perClass} of each outcome. Each duration learns separately.</p>
        </>}
      </div>
      <aside className="ld-limit-rules">
        <strong>{locked && !final?'Too few examples for a final model':'Can the model beat the market price?'}</strong>
        <p>Replay the opening four seconds to estimate the chance of UP. Compare with the price traders paid, using the same fees and entry rules.</p>
        <p>{locked ? 'Training has ended. New outcomes cannot change this model.' :
          'Training data for the final model closes '+at(study.cutoff)+' Vienna. The final test uses only markets opening after the model freezes.'}</p>
        <p>Separate from the strategy ranking. Paper trades only.</p>
      </aside>
    </div>}
    <Explanation trial={trial}/>
  </section>
}
