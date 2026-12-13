// Fixed before selection. Signal direction uses only prints before second 4.
// The order book at second 5 determines whether the simulated sale can fill.
import { roundMoney, takerFee } from '../src/domain/fees.ts'
import { HOURLY_START_MS } from '../week/active.js'
import { MINUTE, WEEK } from '../week/plan.js'

const HOUR = 60 * MINUTE
export const DAY = HOUR * 24
export const FIT_END = HOURLY_START_MS + DAY
export const SCREEN_END = FIT_END + DAY
export const END = HOURLY_START_MS + WEEK
export const NAMES = ['Favourite', 'Underdog', 'Follow move', 'Reverse move', 'Follow BTC', 'BTC disagrees']
const SIZE = 10
const sign = d => d > 1e-8 ? 1 : d < -1e-8 ? -1 : 0
const validPrice = p => Number.isFinite(p) && p > 0 && p < 1

// Split $10 into ten complete sets. Sell the opposite side into actual bids.
// Reprice the same shares one cent worse and recompute each level's fee.
// An incomplete book is never replaced with the top price times ten.
export function sale(levels, rate) {
  if (!Array.isArray(levels) || !Number.isFinite(rate) || rate < 0 || rate > 1) return null
  let left = SIZE, last = 1, net = 0, stress = 0
  for (const {price, size} of levels) {
    if (!validPrice(price) || price >= last || !Number.isFinite(size) || size <= 0) return null
    last = price
    const n = Math.min(left, size)
    const worse = Math.max(0, price - 0.01)
    net += price*n - takerFee(n,price,rate)
    stress += worse*n - takerFee(n,worse,rate)
    left -= n
    if (left < 1e-9) return [roundMoney(net),roundMoney(stress)]
  }
  return null
}

function opening(trades) {
  const sums = [0,0], sizes = [0,0]
  let signed = 0, labelled = true
  for (const t of trades) {
    if (t.atMs >= 4000) continue
    if (!Number.isFinite(t.atMs) || t.atMs < 0 || !validPrice(t.price) ||
        !Number.isFinite(t.size) || t.size <= 0 || !['UP','DOWN'].includes(t.side)) return null
    const bin = t.atMs < 2000 ? 0 : 1
    sums[bin] += t.size * (t.side === 'UP' ? t.price : 1-t.price)
    sizes[bin] += t.size
    // A sale of DOWN is upward pressure, as is a purchase of UP.
    if (t.direction!=='BUY' && t.direction!=='SELL') labelled=false
    else signed += t.size * (t.side==='UP'?1:-1) * (t.direction==='BUY'?1:-1)
  }
  const last = sums[1] / sizes[1]
  const change = last-sums[0]/sizes[0]
  // A missing interval is different from a zero price change for the model.
  const inputs = labelled && sizes[0]>0 && sizes[1]>0
    ? [last, change, signed/(sizes[0]+sizes[1])] : null
  return [sign(last-0.5), sign(change), inputs]
}

export function observe(raw, job, outcome, spot) {
  const q = raw?.samples?.quote
  const depth = raw?.quoteDepth
  if (raw?.slug !== job.slug || Date.parse(raw.startsAt) !== job.startMs ||
      Date.parse(raw.endsAt) !== job.endMs || raw.health?.status !== 'ok' ||
      !['UP','DOWN'].includes(outcome) || !Array.isArray(raw.trades) ||
      raw.quoteAtMs !== 5000 || !Number.isFinite(q?.requestedMs) || q.requestedMs < 5000 ||
      !Number.isFinite(q.receivedMs) || q.receivedMs < q.requestedMs || q.receivedMs > 7000 ||
      !Number.isFinite(raw.book?.minOrderSizeUsdc) || raw.book.minOrderSizeUsdc > SIZE ||
      !['up','down'].every(key => {
        const sample = q[key], bids = depth?.[key+'Bids']
        const at = Number(sample?.timestamp) - job.startMs
        return sample?.source === 'rest' && at >= 4000 && at <= q.receivedMs+500 &&
          Array.isArray(bids) && bids.length === sample.count &&
          bids[0]?.price === raw.quote?.[key+'Bid']
      })) return null
  const early = opening(raw.trades)
  if (!early || raw.quote.upBid + raw.quote.downBid >= 1) return null
  const up = sale(depth.downBids, raw.book.feeRate)
  const down = sale(depth.upBids, raw.book.feeRate)
  if (!up || !down) return null
  return {at:job.startMs, minutes:job.minutes, result:outcome==='UP'?1:-1,
    favourite:early[0], move:early[1], spot, up, down, inputs:early[2]}
}

function directions({favourite:f, move:m, spot:s}) {
  return [f,-f,m,-m,s,s && f && f !== s ? s : 0]
}

// Estimate each rule's hit rate only on the first period. Ten pseudo-wins
// and ten pseudo-losses pull small samples towards 50%.
export function learn(rows) {
  const counts = NAMES.map(()=>({n:0, wins:0}))
  for (const r of rows) {
    if (r.at + r.minutes * MINUTE > FIT_END) continue
    directions(r).forEach((side,i)=>{
      if (!side) return
      counts[i].n++
      counts[i].wins += Number(side===r.result)
    })
  }
  return counts.map(({n,wins})=>n>=20 ? (wins+10)/(n+20) : null)
}

// Each signal generates an unrestricted rule and, once fitted, a limit rule.
// The minimum acceptable proceeds are fixed BEFORE the execution snapshot.
export function rank(rows, rates, start, end) {
  const mid = start+(end-start)/2
  const scores = Array.from({length:rates ? 2*NAMES.length : NAMES.length},(_,id)=>({
    id, n:0, wins:0, net:0, stress:0, first:0, second:0, best:0, drawdown:0, peak:0,
    available:id<NAMES.length || rates[id%NAMES.length]!=null,
  }))
  for (const r of rows) {
    if (r.at < start || r.at + r.minutes*MINUTE > end) continue
    const sides = directions(r)
    for (const s of scores) {
      const i = s.id%NAMES.length, side = sides[i]
      if (!s.available || !side) continue
      const [proceeds, worse] = side===1 ? r.up : r.down
      if (s.id>=NAMES.length && worse/SIZE + rates[i] - 1 < 0.02-1e-9) continue
      const win = side===r.result
      const cost = win ? 0 : SIZE
      s.n++
      s.wins+=Number(win)
      s.net+=proceeds-cost
      s.stress+=worse-cost
      s[r.at<mid?'first':'second']+=worse-cost
      s.best=Math.max(s.best,worse-cost)
      s.peak=Math.max(s.peak,s.net)
      s.drawdown=Math.max(s.drawdown,s.peak-s.net)
    }
  }
  return scores.map(s=>({
    id:s.id, trades:s.n, wins:s.wins, available:s.available,
    net:s.n ? roundMoney(s.net) : null, stress:s.n ? roundMoney(s.stress) : null,
    drawdown:s.n ? roundMoney(s.drawdown) : null,
    passes:s.n>=20 && s.first>1e-8 && s.second>1e-8 && s.stress-s.best>1e-8,
  })).sort((a,b)=> (b.stress??-Infinity)-(a.stress??-Infinity) || a.id-b.id)
}

const nextHour = now => (Math.floor(now/HOUR)+1)*HOUR
function period(rows, minutes, start, end, rates, now) {
  const selected = rows.filter(r=>r.minutes===minutes && r.at>=start && r.at+minutes*MINUTE<=end)
    .sort((a,b)=>a.at-b.at)
  const expected = Math.max(0, Math.floor((Math.min(now,end)-start)/(minutes*MINUTE)))
  const spot = selected.filter(r=>r.spot!=null).length
  return {start,end,expected,used:selected.length,spot, scores:rank(selected,rates,start,end)}
}

// The cron job persists BOTH locks. Late resolutions cannot change the fit,
// replace a losing selection or move an earlier opening into a future test.
export function advance(state, rows, minutes, start, now) {
  if (!state.fit && now >= FIT_END+45*MINUTE) {
    const first = period(rows,minutes,start,FIT_END,null,now)
    state.fit = {at:now, from:nextHour(now), first, rates:learn(rows.filter(r=>r.minutes===minutes))}
  }
  if (state.fit && !state.lock && now >= SCREEN_END+45*MINUTE) {
    const {from,rates} = state.fit
    const screen = period(rows,minutes,from,SCREEN_END,rates,now)
    const enough = p => p.expected>0 && p.used>=0.8*p.expected
    const best = enough(state.fit.first) && enough(screen) && screen.expected*minutes>=20*60
      ? screen.scores.find(s=>s.passes && (s.id%NAMES.length<4 ||
         (screen.spot>=0.8*screen.expected && state.fit.first.spot>=0.8*state.fit.first.expected))) : null
    state.lock = {at:now, from:nextHour(now), screen, pick:best?.id??null}
  }
}

export function reportArm(state,rows,minutes,start,end,now) {
  const {fit,lock} = state
  return {
    fit:fit?.first ?? period(rows,minutes,start,FIT_END,null,now),
    screen:lock?.screen ?? (fit ? period(rows,minutes,fit.from,SCREEN_END,fit.rates,now) : null),
    forward:lock ? period(rows,minutes,lock.from,end,fit.rates,now) : null,
    pick:lock?.pick??null, lockedAt:lock?.at??null,
  }
}
