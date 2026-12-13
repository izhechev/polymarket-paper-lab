import { runMinute } from './market-job.js'

// No HTTP handler or public endpoint. A browser cannot start a scan.
export default {
  async scheduled(event,env) {
    await runMinute(env.CAPTURES,event.scheduledTime)
  },
}
