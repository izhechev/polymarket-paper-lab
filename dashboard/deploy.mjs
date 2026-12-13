// Run from the repository. Credentials never become Vite variables or browser assets.
import { execFileSync, spawnSync } from 'node:child_process'
import { lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('../', import.meta.url)))
const account=process.env.CLOUDFLARE_ACCOUNT_ID
if (!account || !/^[a-f0-9]{32}$/.test(account)) throw Error('Set CLOUDFLARE_ACCOUNT_ID to the recorder account')
function privateFile(path) {
  const stat=lstatSync(path)
  if (!stat.isFile() || (stat.mode & 0o077)!==0) throw Error('Expected owner-only file at '+path)
  return readFileSync(path,'utf8').trim()
}
const short=JSON.parse(privateFile('week/.auth.json')).WEEK_SECRET
const hourly=JSON.parse(privateFile('week/.auth-hourly.json')).WEEK_SECRET
if (![short,hourly].every(t=>typeof t==='string' && /^[a-f0-9]{64}$/.test(t))) throw Error('Missing recorder credentials')
const secrets={SHORT_TOKEN:short, HOURLY_TOKEN:hourly}
execFileSync('node_modules/.bin/vite',['build','--mode','live','--outDir','dashboard/dist'],{
  stdio:'inherit',
})
const protectedValues=Object.values(secrets)
for (const path of readdirSync('dashboard/dist',{recursive:true})) {
  if (path==='assets') continue
  const file=join('dashboard/dist',path)
  if (!lstatSync(file).isFile() || !/^(?:index\.html|favicon\.svg|robots\.txt|citrus(?:-aquarium)?\.jpg|assets\/[\w-]+\.(?:js|css|woff2?))$/.test(path)) {
    throw Error('Unexpected public asset')
  }
  const bytes=readFileSync(file)
  if (protectedValues.some(secret=>bytes.includes(secret))) throw Error('Sensitive value in assets')
}
const directory=mkdtempSync(join(tmpdir(),'paper-live-'))
try {
  const secretFile=join(directory,'worker.json')
  writeFileSync(secretFile,JSON.stringify(secrets),{flag:'wx',mode:0o600})
  const result=spawnSync(process.env.WRANGLER || 'node_modules/.bin/wrangler',
    ['deploy','--config','dashboard/wrangler.jsonc','--secrets-file',secretFile],{
      env:{...process.env,CI:'true',WRANGLER_SEND_METRICS:'false',WRANGLER_WRITE_LOGS:'false'},
      encoding:'utf8',timeout:150000,stdio:['ignore','pipe','pipe'],
    })
  for (let output of [result.stdout,result.stderr]) {
    if (!output) continue
    for (const secret of protectedValues) output=output.replaceAll(secret,'[redacted]')
    process.stdout.write(output)
  }
  if (result.error) throw Error('Wrangler failed to execute or timed out')
  process.exitCode=result.status ?? 1
} finally {
  rmSync(directory,{recursive:true,force:true})
}
