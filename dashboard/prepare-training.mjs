// Offline one-time import of the previous run's private R2 exports. Pass the
// directory containing the score/window objects and an unused output path.
// Only timestamps, duration, labels and opening features enter the seed.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { observe } from './discovery.js'
import { ML_VERSION, SEED_KEY, trainingSeed } from './ml.js'

const [dir,file]=process.argv.slice(2)
if(!dir || !file) throw Error('Expected the archive directory and an unused output file')
const read=name=>JSON.parse(readFileSync(join(dir,name),'utf8'))
const rows=[]
for(const name of readdirSync(dir).sort()) {
  const match=/^(btc-week_1797066900|btc-hourly_1797069600)_scores_(btc-updown-(5m|15m|1h)-(\d{10}))\.json$/.exec(name)
  if (!match) continue
  const [,prefix,slug,period,t]=match
  const minutes=period==='1h'?60:parseInt(period,10)
  const score=read(name)
  const startMs=Number(t)*1000, endMs=startMs+minutes*60000
  if (score.phase==='excluded') continue
  if ((minutes===60)!==prefix.startsWith('btc-hourly') || score.slug!==slug || !score.captured ||
      score.phase!=='scored' || score.startMs!==startMs || score.endMs!==endMs ||
      score.minutes!==minutes || !['UP','DOWN'].includes(score.outcome) ||
      !(Date.parse(score.resolvedAt)>=endMs && Date.parse(score.resolvedAt)<=Date.now())) {
    throw Error('Unverified archive score '+slug)
  }
  const raw=read(name.replace('_scores_','_windows_'))
  const row=observe(raw,{slug,minutes,startMs,endMs},score.outcome,null)
  if(row?.inputs) rows.push(row)
}
const selected=trainingSeed({version:ML_VERSION,rows})
if(!selected?.length) throw Error('Missing, duplicate or invalid samples')
writeFileSync(file,JSON.stringify({version:ML_VERSION,rows:selected}),{flag:'wx',mode:0o600})
console.log('Verified examples by duration', [5,15,60].map(m=>[m,selected.filter(r=>r.minutes===m).length]))
console.log('Private training key',SEED_KEY)
