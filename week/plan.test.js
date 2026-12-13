import {expect, it} from 'vitest'
import {createPlan,schedule,reportState,LEAD,WEEK} from './plan.js'
import {outcomeFromGammaMarket} from './outcome.js'

it('starts on a complete common market boundary after time for pre-subscription',()=>{
  for (const t of [0,899999,900001,1797065799000]){
    const p=createPlan(t)
    expect(p.startMs%900000).toBe(0)
    expect(p.startMs-t).toBeGreaterThan(LEAD)
    expect(p.endMs-p.startMs).toBe(WEEK)
  }
})
it('schedules 2688 unique windows with no gap or overlap per duration',()=>{
  const plan=createPlan(1797065799000)
  const jobs=Array.from(schedule(plan))
  expect(new Set(jobs.map(j=>j.key)).size).toEqual(2688)
  for(const minutes of [5,15]){
    const series=jobs.filter(j=>j.minutes===minutes)
    expect(series.length).toBe(minutes===5?2016:672)
    for (const [i,j] of series.entries()){
      expect(j.startMs).toBe(i===0?plan.startMs:series[i-1].endMs)
      expect(j.slug).toBe('btc-updown-'+minutes+'m-'+j.startMs/1000)
    }
    expect(series.at(-1).endMs).toBe(plan.endMs)
  }
})
it('does not count pending as missed or a missing market as captured',()=>{
  const plan=createPlan(1797065799000)
  const count=reportState(plan,[{minutes:5,phase:'missed'},{minutes:5,phase:'pending',captured:true},{minutes:15,phase:'recording'}],plan.startMs+610000)
  expect(count['5m']).toMatchObject({ended:2,missed:1,captured:1,scored:0,pendingOutcomes:1})
  expect(count['15m']).toMatchObject({ended:0,missed:0,captured:0})
})
it('requires a verified outcome at either duration and maps outcome labels',()=>{
  for (const n of [5,15]){
    const slug='btc-updown-'+n+'m-1797066000'
    const m={slug,closed:true,outcomes:['Down','Up'],outcomePrices:['1','0']}
    expect(outcomeFromGammaMarket(m,slug).outcome).toBeNull()
    m.resolutionStatus='resolved'
    expect(outcomeFromGammaMarket(m,slug).outcome).toBe('DOWN')
    expect(outcomeFromGammaMarket(m,slug+'0').outcome).toBeNull()
    m.eventMetadata={finalPrice:80000,priceToBeat:70000}
    expect(outcomeFromGammaMarket(m,slug).outcome).toBeNull()
  }
})
