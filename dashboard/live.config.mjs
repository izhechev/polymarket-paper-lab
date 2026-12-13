import {defineConfig} from 'vite'
import {detailFor, durations, identify, marketTape, snapshot} from './data.mjs'
import {discoveryReport} from './discovery-job.js'
import {hypeReport,hypeTape} from './hype-job.js'
import {localHype,previewStudy} from './hype-local.mjs'
import {bucket} from './local-bucket.mjs'

const host='127.0.0.1'
const standalone=process.env.PAPER_HYPE_LOCAL==='1'
const port=standalone ? 5186 : process.env.PAPER_LAB_PORT==='5185' ? 5185 : 5184
const cache=new Map()
function readOnce(key, read, ttl){
  const now=Date.now()
  const entry=cache.get(key)
  if (entry && entry.until>now) return entry.result
  for(const [k,v] of cache) if(v.until<=now) cache.delete(k)
  const value={until:Infinity}
  value.result=read().then(data=>{
    value.until=Date.now()+(data?ttl:0)
    return data
  },()=>{
    cache.delete(key)
    throw Error('Read failed')
  })
  cache.set(key,value)
  return value.result
}

// The independent local HYPE preview can still display BTC through the
// existing public summaries. Only internally constructed paths can be used.
async function published(path) {
  const res=await fetch('https://paper-lab-live.smokeweedteam1.workers.dev'+path,{
    signal:AbortSignal.timeout(15000),redirect:'error',
  })
  if(!res.ok) throw Error('Public report unavailable')
  return res.json()
}

// Only the built application and filtered read operations are available on loopback.
// Neither request headers nor caller-provided URLs are sent to the recorders.
async function local(req,res,next){
  res.setHeader('Cross-Origin-Resource-Policy','same-origin')
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
  res.setHeader('Cache-Control','private, no-store')
  function send(status, value){
    res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'})
    res.end(JSON.stringify(value))
  }
  const origin='http://'+host+':'+port
  if (req.headers.host !== host+':'+port || (req.headers.origin && req.headers.origin!==origin) ||
      req.socket.remoteAddress!==host) return send(403,{error:'Local only'})
  if (req.method!=='GET' && req.method!=='HEAD') return send(405,{error:'Read only'})
  const url = new URL(req.url,origin)
  if (url.pathname==='/sample-capture.json') return send(404,{error:'No sample'})
  if (!url.pathname.startsWith('/api/')) return next()
  if (req.method!=='GET' || (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site']!=='same-origin')) return send(403,{error:'Local only'})
  try{
    if(url.pathname==='/api/markets' && !url.search)
      return send(200,await readOnce('markets',()=>published('/api/markets'),10000))
    if(url.pathname==='/api/live' && !url.search)
      return send(200,await readOnce('live',()=>standalone?published('/api/live'):snapshot(bucket),4000))
    if(url.pathname==='/api/discovery' && !url.search)
      return send(200,await readOnce('discovery',()=>standalone?published('/api/discovery'):discoveryReport(bucket),30000))
    if(url.pathname==='/api/hype' && !url.search)
      return send(200,await readOnce('hype',async()=>standalone?{...await hypeReport(localHype),local:true}:hypeReport(bucket),10000))
    if(url.pathname==='/api/hype/tape' && !url.search)
      return send(200,await readOnce('hype-tape',()=>hypeTape(),5000))
    const market=url.searchParams.get('market')
    if(url.pathname==='/api/tape' && durations.has(market) && url.searchParams.size===1)
      return send(200,await readOnce(market,()=>marketTape(market),5000))
    const slug=url.searchParams.get('slug')
    if(url.pathname==='/api/window' && identify(slug) && url.searchParams.size===1){
      const detail=await readOnce(slug,()=>standalone?published('/api/window?slug='+slug):detailFor(bucket,slug),600000)
      if (detail) return send(200,detail)
    }
    send(404,{error:'Unavailable'})
  }catch{
    send(503,{error:'Source unavailable'})
  }
}

export default defineConfig({
  preview:{host,port,strictPort:true,cors:false},
  plugins:[{name:'paper-read-only',configurePreviewServer(server){
    if(standalone) previewStudy(server)
    server.middlewares.use(local)
  }}],
})
