// One pre-subscribed socket per UTC minute. Adjacent sockets overlap, but
// exchange timestamps assign each print to one half-open minute only.
const WS = 'https://ws-subscriptions-clob.polymarket.com/ws/market'
const BOOKS = 'https://clob.polymarket.com/books'
export const MIN = 60000
const sleep = n => new Promise(resolve => setTimeout(resolve, Math.max(0, n)))
const number = v => typeof v === 'string' && /^\d+(?:\.\d+)?$/.test(v) ? Number(v) :
  typeof v === 'number' ? v : NaN
const positive = n => Number.isFinite(n) && n > 0
const valid = n => positive(n) && n < 1

// Store both sides in descending bid / ascending ask order. Empty books
// are a valid measurement. An absent, corrupt or crossed book is null.
export function depth(raw, token, condition, now) {
  const ms = number(raw?.timestamp)
  if (raw?.asset_id !== token || raw?.market !== condition ||
      !Number.isSafeInteger(ms) || ms < 1 || ms > now + 1000) return null
  const side = (list, order) => {
    if (!Array.isArray(list)) return null
    const levels = list.map(v => [number(v?.price),number(v?.size)])
    if (levels.some(([p,s]) => !valid(p) || !positive(s))) return null
    levels.sort((a,b) => order * (a[0]-b[0]))
    return levels.some(([p],i) => i && p === levels[i-1][0]) ? null : levels
  }
  const bids=side(raw.bids,-1), asks=side(raw.asks,1)
  if (!bids || !asks || (bids.length && asks.length && bids[0][0] >= asks[0][0])) return null
  return {ms,bids,asks}
}

export function tape(markets, time) {
  const byToken = new Map()
  const rows = markets.map(m => {
    const row = {...m, trades:[], books:[null,null], ack:[null,null], errors:0}
    m.tokens.forEach((id,index) => byToken.set(id,{row,index}))
    return row
  })
  const decoder = new TextDecoder()
  let bad=0, last=time, gap=0, received=0
  function receive({data}, now=Date.now()) {
    if (now>=time && now<time+MIN) {
      gap=Math.max(gap,now-last)
      last=now
      received++
    }
    const raw=typeof data==='string'?data:decoder.decode(data)
    if (!raw.includes('"last_trade_price"') && !raw.includes('"book"')) return
    let events
    try {events=JSON.parse(raw)} catch {bad++; return}
    for (const event of Array.isArray(events)?events:[events]) {
      const o=event?.payload??event
      const type=event?.event_type??event?.type??o?.event_type??o?.type
      const matched=byToken.get(o?.asset_id??o?.assetId)
      if (!matched) continue
      const {row,index}=matched
      if (o.market && o.market!==row.conditionId) {row.errors++;continue}
      if (type==='book' && Array.isArray(o.bids) && Array.isArray(o.asks)) row.ack[index]??=now
      if (type!=='last_trade_price') continue
      const at=number(o.timestamp), price=number(o.price), size=number(o.size)
      if (!Number.isSafeInteger(at)) {row.errors++;continue}
      if (at<time || at>=time+MIN || at<row.startMs || at>=row.endMs) continue
      if (!valid(price) || !positive(size)) {row.errors++;continue}
      row.trades.push({at,received:now,index,price,size,side:['BUY','SELL'].includes(o.side)?o.side:null})
    }
  }
  return {rows,receive,stats:(now)=>({bad,received,gap:Math.max(gap,Math.min(time+MIN,now)-last)})}
}

async function connect() {
  const ctl=new AbortController()
  const timer=setTimeout(()=>ctl.abort(),5500)
  try {
    const response=await fetch(WS,{headers:{Upgrade:'websocket'},redirect:'manual',signal:ctl.signal})
    if (!response.webSocket) {
      await response.body?.cancel()
      throw Error('Market socket '+response.status)
    }
    return response.webSocket
  } finally {clearTimeout(timer)}
}

async function listen(time, stream, health, open) {
  await sleep(time-10500-Date.now())
  const finish=time+MIN+1800
  while(Date.now()<time+MIN) {
    let socket,ping,deadline
    try {
      socket=await open()
      socket.binaryType='arraybuffer'
      const closed=new Promise(resolve=>{
        socket.addEventListener('message',stream.receive)
        socket.addEventListener('close',resolve,{once:true})
        socket.addEventListener('error',resolve,{once:true})
        deadline=setTimeout(resolve,Math.max(1,finish-Date.now()))
        ping=setInterval(()=>{try{socket.send('PING')}catch{resolve()}},9500)
      })
      socket.accept?.()
      socket.send(JSON.stringify({type:'market',assets_ids:stream.rows.flatMap(m=>m.tokens)}))
      health.subscribed??=Date.now()
      await closed
    } catch {health.failures++}
    finally {
      clearInterval(ping)
      clearTimeout(deadline)
      socket?.removeEventListener('message',stream.receive)
      try { socket?.close(1000,'end of minute') } catch { /* already closed */ }
    }
    if(Date.now()>=time+MIN) break
    if(Date.now()>=time) health.disconnects++
    // A previous connection cannot certify coverage on its replacement.
    health.subscribed=null
    for(const row of stream.rows) row.ack=[null,null]
    await sleep(900)
  }
}

async function books(time,stream,health,fetcher) {
  await sleep(time+15000-Date.now())
  health.requested=Date.now()
  if(health.requested>=time+MIN) return
  const tokens=stream.rows.flatMap(m=>m.tokens)
  try {
    const response=await fetcher(BOOKS,{
      method:'POST',redirect:'manual',signal:AbortSignal.timeout(8500),
      headers:{'content-type':'application/json'},
      body:JSON.stringify(tokens.map(token_id=>({token_id}))),
    })
    health.http=response.status
    if(!response.ok){await response.body?.cancel(); return}
    const batch=await response.json()
    const observed=Date.now()
    if(!Array.isArray(batch) || observed>=time+MIN) return
    const results=new Map()
    for(const b of batch) {
      if(b?.asset_id) results.set(b.asset_id,results.has(b.asset_id)?null:b)
    }
    for(const row of stream.rows) {
      row.books=row.tokens.map(id=>depth(results.get(id),id,row.conditionId,observed))
      row.atMs=observed
      // Only data actually received at this instant can enter the prediction.
      row.eligible=healthy(row,{...health,...stream.stats(observed)},time) &&
        row.books[0]!==null && observed-row.books[0].ms<=30000
    }
  } catch {health.bookError=true}
}

export function healthy(row,h,time) {
  return h.subscribed!=null && h.subscribed<=time && h.disconnects===0 &&
    h.bad===0 && h.gap<=10000 && row.errors===0 && row.ack.every(ms=>ms!=null && ms<=time) &&
    row.books.every(Boolean)
}

export async function collect(markets,time,open=connect,fetcher=fetch) {
  const stream=tape(markets,time)
  const health={subscribed:null,disconnects:0,failures:0,http:null}
  if(markets.length) await Promise.all([listen(time,stream,health,open),books(time,stream,health,fetcher)])
  Object.assign(health,stream.stats(Date.now()))
  for(const row of stream.rows){
    row.trades.sort((a,b)=>a.at-b.at)
    row.complete=healthy(row,health,time)
  }
  return {time,health,rows:stream.rows}
}

// Isolate the busiest feeds. A reconnect on one socket only affects its own
// markets. Four upgrades plus REST reads stay within the Worker connection cap.
export async function collectGroups(markets,time,open,fetcher) {
  const groups=[[],[],[],[]]
  for(const row of markets) {
    const short=row.frame==='5m'||row.frame==='15m'
    const i=!short?3:row.coin==='BTC'?0:['ETH','SOL'].includes(row.coin)?1:2
    groups[i].push(row)
  }
  const parts=await Promise.all(groups.map(group=>collect(group,time,open,fetcher)))
  return {time,health:parts.map(p=>p.health),rows:parts.flatMap((p,i)=>p.rows.map(r=>({...r,stream:i})))}
}
