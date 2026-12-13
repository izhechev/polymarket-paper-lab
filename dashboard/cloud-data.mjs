import { buildSnapshot, readReport, validatedReport } from './dashboard-core.mjs'
export { detailFor, durations, identify, marketTape } from './dashboard-core.mjs'

// A saved report is explicitly marked and must pass the same checks as a
// direct report. Never send the recorder credentials to a fallback URL.
export async function liveData(env) {
  const saved = new Set()
  const data = await buildSnapshot(env.CAPTURES, async source => {
    try {
      return await (source.name === 'hourly'
        ? readReport(source, env.HOURLY_TOKEN, env.HOURLY)
        : readReport(source, env.SHORT_TOKEN, env.SHORT))
    } catch (e) {
      if (e?.message === 'Unknown run') throw e
      const object=await env.CAPTURES.get(source.prefix+'/report.json')
      if (!object) throw e
      const report=validatedReport(source,await object.json())
      saved.add(source.name)
      return report
    }
  })
  for (const [market, arm] of Object.entries(data.arms)) {
    if (arm && saved.has(market==='1h'?'hourly':'week')) arm.savedReport=true
  }
  return data
}
