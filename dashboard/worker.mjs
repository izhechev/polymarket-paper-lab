import { marketReport } from './market-job.js'
import { detailFor, durations, identify, liveData, marketTape } from './cloud-data.mjs'
import { discoveryReport, scan } from './discovery-job.js'
import { scanHype, hypeReport, hypeTape } from './hype-job.js'
import { scheduledReader } from './public-feed.js'
import { RUN_KEY } from './runs.js'

const error = (status=404) => Response.json({error:'Unavailable'}, {status})

// Only cache the filtered JSON. Never use caller-supplied headers, arbitrary
// query strings, R2 keys or recorder responses as cache inputs.
async function read(url, ctx, seconds, load) {
  const cache=globalThis.caches?.default
  const key=new Request(url.origin+'/paper-read-'+RUN_KEY+url.pathname+url.search)
  if (cache) {
    const hit=await cache.match(key).catch(()=>null)
    if (hit) return hit
  }
  const value=await load()
  if (!value) return error()
  const response=Response.json(value,{headers:{'Cache-Control':'public, max-age='+seconds}})
  if (cache && ctx?.waitUntil) ctx.waitUntil(cache.put(key,response.clone()).catch(()=>{}))
  return response
}

async function handle(req,env,ctx) {
  const url = new URL(req.url)
  const path = url.pathname
  if (url.protocol!=='https:') return error(403)
  // Old bookmarks and already-open forms return to the dashboard. Discard
  // any old form body without reading or forwarding it.
  if ((path==='/login' || path==='/logout') && ['GET','HEAD','POST'].includes(req.method)) {
    return new Response(null,{status:303,headers:{Location:'/'}})
  }
  if (req.method!=='GET' && req.method!=='HEAD') return error(405)
  if (path.startsWith('/api/')) {
    const site = req.headers.get('Sec-Fetch-Site')
    const origin = req.headers.get('Origin')
    if (req.method!=='GET' || (site && site!=='same-origin' && site!=='none') ||
        (origin && origin!==url.origin)) return error(403)
    const result=await env.READS.limit({key:req.headers.get('CF-Connecting-IP') || 'unknown'})
    if (!result.success) return error(429)
    if (path==='/api/markets' && !url.search) return read(url,ctx,10,()=>marketReport(env.CAPTURES))
    if (path==='/api/live' && !url.search) return read(url,ctx,10,()=>liveData(env))
    if (path==='/api/discovery' && !url.search) return read(url,ctx,60,()=>discoveryReport(env.CAPTURES))
    if (path==='/api/hype' && !url.search) return read(url,ctx,10,()=>hypeReport(env.CAPTURES))
    if (path==='/api/hype/tape' && !url.search) return read(url,ctx,5,()=>hypeTape())
    if (url.searchParams.size!==1) return error()
    const market=url.searchParams.get('market')
    if (path==='/api/tape' && durations.has(market) && url.search==='?market='+market) {
      return read(url,ctx,5,()=>marketTape(market))
    }
    const slug=url.searchParams.get('slug')
    if (path==='/api/window' && slug && identify(slug) && url.search==='?slug='+slug) {
      return read(url,ctx,600,()=>detailFor(env.CAPTURES,slug))
    }
    return error()
  }
  const asset = file => env.ASSETS.fetch(new Request(url.origin+file))
  if (path==='/' || path==='/index.html') return asset('/')
  if (['/favicon.svg','/citrus.jpg','/citrus-aquarium.jpg'].includes(path) ||
      /^\/assets\/[\w-]+\.(?:js|css|woff2?)$/.test(path)) return asset(path)
  return error()
}

export default {
  async scheduled(_event, env) {
    // Finish both independent checks even if one of them fails.
    const read=scheduledReader()
    const jobs=await Promise.allSettled([
      scanHype(env.CAPTURES,Date.now,read),scan(env.CAPTURES,Date.now,read),
    ])
    if (jobs.some(job=>job.status==='rejected')) throw Error('Study update failed')
  },
  async fetch(req,env,ctx) {
    let result
    try { result=await handle(req,env,ctx) } catch { result=error(503) }
    const headers=new Headers(result.headers)
    headers.delete('Access-Control-Allow-Origin')
    headers.set('Cache-Control','no-store')
    if (req.headers.get('cookie')?.includes('__Host-paperlab=')) {
      headers.set('Set-Cookie','__Host-paperlab=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0')
    }
    headers.set('X-Robots-Tag','noindex, nofollow')
    headers.set('X-Content-Type-Options','nosniff')
    headers.set('Referrer-Policy','same-origin')
    headers.set('Cross-Origin-Resource-Policy','same-origin')
    headers.set('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
    return new Response(req.method==='HEAD' ? null : result.body,{status:result.status,headers})
  },
}
