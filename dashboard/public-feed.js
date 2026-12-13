// The dashboard's Worker compatibility date predates redirect: 'error'.
// Do not forward to another origin. Reject every non-2xx response here.
export async function readMarket(url,timeoutMs=9000) {
  const response=await fetch(url,{
    redirect:'manual',signal:AbortSignal.timeout(timeoutMs),
    headers:{accept:'application/json','user-agent':'PolymarketPaperLab/1.0'},
  })
  if (!response.ok) {
    await response.body?.cancel()
    const error=new Error('Public market feed HTTP '+response.status)
    error.status=response.status
    error.source=url.startsWith('https://gamma-api.') ? 'market' :
      url.startsWith('https://data-api.') ? 'trades' :
        url.startsWith('https://clob.') ? 'book' : 'spot'
    const retry=response.headers.get('retry-after')
    if (retry && error.status===429) {
      const ms=/^\d+$/.test(retry) ? Number(retry)*1000 : Date.parse(retry)-Date.now()
      if (ms>0) error.retryMs=ms
    }
    throw error
  }
  return response.json()
}

// Both scheduled studies share one price queue per Coinbase API per tick.
// A rate limit on Exchange cannot block the Advanced Trade backup.
// Polymarket reads are independent. Never retry a book for a better quote.
export function scheduledReader() {
  const start=Date.now()
  const exchange={queue:Promise.resolve(),available:0}
  const advanced={queue:Promise.resolve(),available:0}
  async function candles(url,api,deadline) {
    for (const delay of [4000,10000,20000,0]) {
      const wait=api.available-Date.now()
      if (Math.max(api.available,Date.now())>=deadline) throw Error('Price check timed out')
      if (wait>0) await new Promise(done=>setTimeout(done,wait))
      if (Date.now()>=deadline) throw Error('Price check timed out')
      try {
        const data=await readMarket(url,Math.min(9000,deadline-Date.now()))
        api.available=Date.now()+2000
        return data
      } catch(error) {
        const transient=error.status===429 || error.status>=500 || error.name==='TimeoutError'
        api.available=Date.now()+Math.max(2000,error.retryMs??0,transient?delay:0)
        if (!transient || !delay) throw error
      }
    }
  }
  return (url,budgetMs=75000)=>{
    const api=url.startsWith('https://api.exchange.coinbase.com/') ? exchange :
      url.startsWith('https://api.coinbase.com/api/v3/brokerage/market/products/') ? advanced : null
    if (!api) return readMarket(url)
    const result=api.queue.then(()=>candles(url,api,start+Math.min(75000,budgetMs)))
    api.queue=result.catch(()=>{})
    return result
  }
}
