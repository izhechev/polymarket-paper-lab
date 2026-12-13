import { readFileSync } from 'node:fs'
const hourly=process.argv[2]==='hourly'
const command=process.argv[hourly?3:2]||'status'
if(!['probe','status','start','stop','report'].includes(command))throw Error('Use probe, status, start, stop, or report.')
const {WEEK_SECRET}=JSON.parse(readFileSync(new URL(hourly?'./.auth-hourly.json':'./.auth.json',import.meta.url),'utf8'))
if(!/^[a-f0-9]{64}$/.test(WEEK_SECRET))throw Error('Weekly Worker credential missing')
const worker=hourly?'paper-lab-btc-hourly-261212':'paper-lab-btc-week-261212'
const response=await fetch('https://'+worker+'.smokeweedteam1.workers.dev/'+command,{
  method:['probe','start','stop'].includes(command)?'POST':'GET',
  headers:{Authorization:'Bearer '+WEEK_SECRET},redirect:'error',signal:AbortSignal.timeout(45000),
})
const text=await response.text()
if(!response.ok)process.exitCode=1
try{console.log(JSON.stringify(JSON.parse(text),null,2))}
catch{console.error('HTTP',response.status,text.slice(0,320));process.exitCode=1}
