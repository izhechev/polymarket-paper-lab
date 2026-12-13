// Loopback server only. Wrangler supplies the signed-in session. The only
// writable object is a disposable local index, never a remote recording.
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { schedule, WEEK } from '../week/plan.js'
import { HYPE_KEY } from './hype-job.js'
import { DISCOVERY_KEY, RUNS, HISTORY_KEY as indexKey } from './runs.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const cacheDir = join(root, 'node_modules/.cache/paper-live')
const indexPath = join(cacheDir, indexKey.slice('dashboard/'.length))
const account = '5c6ef6e3fa93f094c64e2a82558da2f4'
const name = 'paper-lab-captures'
const baseURL = `https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/${name}/objects/`
const allowed = new Set([DISCOVERY_KEY,HYPE_KEY])
for (const run of RUNS) {
  for (const { key } of schedule({ ...run, endMs: run.startMs + WEEK })) {
    allowed.add(key)
    allowed.add(key.replace('/windows/', '/scores/'))
  }
}

const wrangler = [
  join(root, 'node_modules/.bin'),
  ...(process.env.PATH ?? '').split(delimiter).filter(isAbsolute),
  join(homedir(), 'Documents/Projects/polymarket-paper-lab/node_modules/.bin'),
].map(dir => join(dir, 'wrangler')).find(existsSync)
const run = promisify(execFile)
const maxBytes = 32 * 1024 * 1024
async function cli(args) {
  if (!wrangler) throw Error('Wrangler unavailable')
  const { HOME, PATH, TMPDIR, HTTP_PROXY, HTTPS_PROXY, NO_PROXY, NODE_USE_ENV_PROXY,
    NODE_EXTRA_CA_CERTS, SSL_CERT_FILE } = process.env
  const { stdout } = await run(wrangler, args, {
    cwd: root, timeout: 20_000, maxBuffer: maxBytes,
    env: { HOME, PATH, TMPDIR, HTTP_PROXY, HTTPS_PROXY, NO_PROXY, NODE_USE_ENV_PROXY,
      NODE_EXTRA_CA_CERTS, SSL_CERT_FILE, CI: 'true', CLOUDFLARE_ACCOUNT_ID: account,
      WRANGLER_WRITE_LOGS: 'false', WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' },
  })
  return stdout
}

// Share one in-flight auth request across a batch. Keep credentials and all
// CLI output out of logs, API responses, command arguments and cache files.
let session
let expires = 0
let authRequired = false

function token() {
  if (Date.now() >= expires) {
    expires = Date.now() + 10 * 60_000
    session = cli(['auth', 'token', '--json']).then(out => {
      const { token } = JSON.parse(out)
      if (!token || typeof token !== 'string') throw Error('Missing token')
      authRequired = false
      return token
    }).catch(() => {
      authRequired = true
      expires = Date.now() + 15_000
      return null
    })
  }
  return session
}

async function remote(key) {
  const bearer = await token()
  if (!bearer) throw Error('Sign in to Wrangler')
  const res = await fetch(baseURL + key, {
    headers: { authorization: 'Bearer ' + bearer },
    signal: AbortSignal.timeout(15_000), redirect: 'error',
  })
  if (res.ok && Number(res.headers.get('content-length')) <= maxBytes) return res.json()
  await res.body?.cancel()
  if (res.status === 404) return null
  if (res.status === 401 || res.status === 403) {
    expires = 0
    authRequired = true
  }
  throw Error('R2 read failed')
}

export const bucket = {
  get needsLogin() { return authRequired },
  async get(key) {
    if (key === indexKey) {
      try {
        const text = await readFile(indexPath, 'utf8')
        return { json: async () => JSON.parse(text) }
      } catch {
        return null
      }
    }
    if (!allowed.has(key)) throw Error('Outside the dashboard schedule')
    try {
      const data = await remote(key)
      return data === null ? null : { json: async () => data }
    } catch {
      throw Error('Private R2 object unavailable')
    }
  },
  async put(key, body) {
    if (key !== indexKey || typeof body !== 'string') throw Error('Only the local index is writable')
    await mkdir(cacheDir, { recursive: true, mode: 0o700 })
    const tmp = indexPath + '.' + randomUUID()
    try {
      await writeFile(tmp, body, { flag: 'wx', mode: 0o600 })
      await rename(tmp, indexPath)
    } finally {
      await rm(tmp, { force: true })
    }
  },
}
