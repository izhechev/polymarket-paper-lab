import { expect, it } from 'vitest'
import { learn, modelReport, observe } from './market-ml.js'

const minute = 60_000
function market(i, coin='ETH', frame='5m', minutes=5) {
  const startMs = 1_800_000_000_000 + i * minutes * minute
  const endMs = startMs + minutes * minute
  return {coin, frame, startMs, endMs, slug:coin + '-' + frame + '-' + i}
}
function snapshot(row, patch={}) {
  return {atMs:row.startMs + (row.endMs - row.startMs)/5, bid:0.48, ask:0.52,
    bidSize:10, askSize:10, upVolume:30, downVolume:0, trades:1, ...patch}
}
function train(count=100, classes=null) {
  const models = {}
  for (let i=0; i<count; i++) {
    const row = market(i)
    const up = classes === null ? i%2 === 0 : i < classes
    const obs = observe(models, row, snapshot(row, up ? {} : {upVolume:0, downVolume:30}))
    learn(models, row, obs, up ? 'UP' : 'DOWN')
  }
  return models
}

it('samples only the minute beginning one fifth of the way through each contract', () => {
  for (const [frame,n] of [['5m',5],['15m',15],['1h',60],['4h',240],['1d',1380],['1d',1440],['1d',1500]]) {
    const row = market(0,'BTC',frame,n)
    const sample = snapshot(row)
    const at = delta => observe({}, row, {...sample,atMs:sample.atMs+delta})
    expect(at(-1)).toBeNull()
    expect(at(0)).toMatchObject({prediction:null, baseline:0.5})
    expect(at(minute-1)).toBeTruthy()
    expect(at(minute)).toBeNull()
  }
  for (const row of [market(1,'BTC','1w',10080), market(1,'BTC','5m',15)]) {
    expect(observe({}, row, snapshot(row))).toBeNull()
    expect(learn({}, row, null, 'UP')).toBe(false)
  }
})

it('rejects gaps, impossible data and crossed books while retaining genuine no-trade observations', () => {
  const row = market(0)
  for (const patch of [{partial:true},{bid:0.52},{ask:0.4},{bid:null},{askSize:0},{bidSize:null},
    {upVolume:Infinity},{downVolume:-1},{trades:0},{trades:null},{upVolume:0}]) {
    expect(observe({}, row, snapshot(row,patch))).toBeNull()
  }
  expect(observe({}, {...row,status:'partial'}, snapshot(row))).toBeNull()
  const obs = observe({}, row, snapshot(row,{upVolume:0,trades:0}))
  expect(obs.x).toEqual([1,0,0,0])
  expect(Object.isFrozen(obs) && Object.isFrozen(obs.x)).toBe(true)
})

it('updates only for valid matching official labels and stays private by coin and horizon', () => {
  const row = market(100)
  const obs = observe({}, row, snapshot(row))
  const models = {}
  for (const outcome of [null,'YES','unknown',1]) expect(learn(models,row,obs,outcome)).toBe(false)
  expect(learn(models,market(101),obs,'UP')).toBe(false)
  expect(learn(models,row,{...obs,x:[1,0,0,NaN]},'DOWN')).toBe(false)
  expect(models).toEqual({})
  const state = train()
  const rows = [row, market(100,'SOL'), market(100,'ETH','15m',15), market(100,'BTC','1w',10080)]
  expect(modelReport(state,rows).map(r=>r.trained)).toEqual([100,0,0])
  expect(observe(state,rows[1],snapshot(rows[1])).prediction).toBeNull()
})

it('waits for at least 100 settled examples and 20 of each outcome, excluding warmup from scores', () => {
  const row = market(100)
  for (const models of [train(99),train(100,81),train(100,19)]) {
    expect(observe(models,row,snapshot(row)).prediction).toBeNull()
  }
  const models = train(100,80)
  expect(observe(models,row,snapshot(row)).prediction).toBeGreaterThan(0.5)
  expect(modelReport(models,[row])[0]).toMatchObject({scored:0, brier:null, baseline:null})
})

it('scores only the early forecast vs the same book after delayed settlements and JSON round trips', () => {
  const models = JSON.parse(JSON.stringify(train()))
  const row = market(100)
  const early = observe(models,row,snapshot(row,{bid:0.52,ask:0.58}))
  const later = market(101)
  const other = observe(models,later,snapshot(later))
  expect(early.prediction).toBeGreaterThan(early.baseline)
  learn(models,later,other,'DOWN')
  expect(observe(models,row,snapshot(row,{bid:0.52,ask:0.58})).prediction).not.toBe(early.prediction)
  expect(modelReport(models,[{...row,observation:early}])[0].prediction).toBe(early.prediction)
  learn(models,row,JSON.parse(JSON.stringify(early)),'UP')
  const report = modelReport(models,[later])[0]
  expect(report).toMatchObject({trained:102, scored:2, prediction:null})
  expect(report.brier).toBeCloseTo((other.prediction**2 + (1-early.prediction)**2)/2,12)
  expect(report.baseline).toBeCloseTo((0.5**2 + 0.45**2)/2,12)
  expect(report).not.toHaveProperty('weights')
})
