// Optional loopback-only run when Wrangler is offline. Local observations are
// never merged into the public forward test and never sent to Cloudflare.
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { HYPE_KEY, scanHype } from './hype-job.js'

const folder=join(process.cwd(),'node_modules/.cache/paper-live')
const path=join(folder,'local-'+HYPE_KEY.slice('dashboard/'.length))
function check(key) {
  if (key!==HYPE_KEY) throw Error('Unknown local study')
}

export const localHype={
  async get(key) {
    check(key)
    try {
      const body=await readFile(path,'utf8')
      return {etag:String(JSON.parse(body).checked),json:async()=>JSON.parse(body)}
    } catch (e) {
      if(e.code==='ENOENT') return null
      throw e
    }
  },
  async put(key,body,{onlyIf}) {
    check(key)
    const previous=await localHype.get(key)
    if(previous?.etag!==onlyIf.etagMatches) return null
    await mkdir(folder,{recursive:true,mode:0o700})
    const tmp=path+'.'+randomUUID()
    try {
      await writeFile(tmp,body,{flag:'wx',mode:0o600})
      await rename(tmp,path)
      return true
    } finally { await rm(tmp,{force:true}) }
  },
}

export function previewStudy(server) {
  let timer, closed=false
  const run=async()=>{
    try { await scanHype(localHype) }
    catch { console.warn('HYPE update failed. Will retry at the next check.') }
    if (!closed) timer=setTimeout(run,300000-Date.now()%300000+3000)
  }
  server.httpServer.once('listening',()=>void run())
  server.httpServer.once('close',()=>{closed=true;clearTimeout(timer)})
}
