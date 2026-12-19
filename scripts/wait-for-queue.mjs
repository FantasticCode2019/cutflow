import { setTimeout as delay } from 'node:timers/promises'

// Poll the resolved IPC value. An in-page wait predicate can otherwise
// mistake the pending Promise itself for a successful condition.
export async function waitForQueue(page, select) {
  const until = Date.now() + 150000
  while (Date.now() < until) {
    const jobs = await page.evaluate(() => window.cutflow.exportQueue())
    const failed = jobs.find((j) => j.status === 'failed')
    if (failed) throw Error(failed.error)
    const value = select(jobs)
    if (value) return value
    await delay(40)
  }
  throw Error('Timed out waiting for queue transition')
}
