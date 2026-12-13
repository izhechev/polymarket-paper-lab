import type { Side } from '@/domain/types'

export const HYPE_INTERVAL=900000
export const skipText={
  weak:'Small move', flat:'Flat HYPE', spot:'No price data', market:'No market data',
  book:'Unusable book', late:'Quote too late', missed:'Missed check',
}
type PickResult = {side:Side;cost:number;net:number|null;stress:number|null}
type Values = {at:number;hype:number|null;btc:number|null;adjusted:number|null}
type PaperPair = Values & {
  reason:null;observed:number;outcome:Side|null;signal:PickResult;plain:PickResult
}
export type HypeRow = PaperPair | (Values & {reason:keyof typeof skipText})
export type HypeReport = {
  checked:number|null;start:number|null;end:number;stop:number
  local?:boolean;beta:number;threshold:number;rows:HypeRow[]
}
export function compareHype(rows:HypeRow[]) {
  const pairs=rows.filter((row):row is PaperPair=>row.reason===null)
  const settled=pairs.filter(r=>r.outcome && r.signal.net!=null && r.plain.net!=null)
  const disagreements=settled.filter(r=>r.signal.side!==r.plain.side)
  const stats=(mode:'signal'|'plain')=>{
    const points=settled.map(r=>({at:r.at+HYPE_INTERVAL,net:r[mode].net!}))
    return {
      points,net:points.length ? points.reduce((n,r)=>n+r.net,0) : null,
      stress:points.length ? settled.reduce((n,r)=>n+r[mode].stress!,0) : null,
      wins:settled.filter(r=>r[mode].side===r.outcome).length,
    }
  }
  return {
    settled:settled.length, pending:pairs.length-settled.length, skipped:rows.length-pairs.length,
    missed:rows.filter(r=>r.reason==='missed').length,
    changed:disagreements.length,changedWins:disagreements.filter(r=>r.signal.side===r.outcome).length,
    signal:stats('signal'),plain:stats('plain'),
  }
}
