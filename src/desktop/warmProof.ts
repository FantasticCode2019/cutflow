import { setImmediate } from 'node:timers/promises'
import { proofPlan, type ProofStats } from '../core/proof'
import type { Project } from '../core/types'
import type { AssetRegistry } from './assetRegistry'
import { proof } from './delivery'
import type { ExportQueue } from './exportQueue'
import type { Notify } from './ipc/channels'
import type { DesktopJobs } from './jobs'

type Context = {
  jobs: DesktopJobs
  queue: Pick<ExportQueue, 'list' | 'ready'>
  registry: Pick<AssetRegistry, 'hydrate'>
  proofDir: string
}

// The two kinds of proof intentionally share their filenames. Stop and drain a
// speculative writer before a foreground request can open the same cache entry.
export function deliveryJobs(
  { jobs, queue, registry, proofDir }: Context,
  visibleProof: () => string | undefined,
) {
  let active = 0
  let draining: Promise<void> | undefined
  let ready = false
  const ignore = () => {}
  queue.ready.then(() => {
    ready = true
  }, ignore)

  async function priority<T>(work: () => T | Promise<T>) {
    active++
    jobs.cancel('warmProof')
    try {
      if (draining) await draining
      return await work()
    } finally {
      active--
    }
  }

  function job<T>(channel: 'proof' | 'export', work: (signal: AbortSignal, send: Notify) => Promise<T>) {
    // Own the cancellation channel before yielding to cleanup.
    return jobs.run(channel, (signal, send) =>
      priority(() => {
        signal.throwIfAborted()
        return work(signal, send)
      }),
    )
  }

  const busy = () =>
    active ||
    jobs.has('proof') ||
    jobs.has('export') ||
    queue.list().some((item) => item.status === 'waiting' || item.status === 'running')

  function warmProof(project: Project, frames: Record<string, string>, selection: [number, number]) {
    const previous = draining
    const task = jobs.run('warmProof', async (signal) => {
      if (previous) await previous
      signal.throwIfAborted()
      if (busy()) throw Error('后台预热已让位给前台任务')
      // Let playback cancellation or a superseding request arrive before
      // validation, fingerprint checks and decoder allocation.
      await setImmediate(undefined, { signal })
      signal.throwIfAborted()
      if (!ready || busy()) throw Error('后台预热已让位给前台任务')
      if (!Array.isArray(selection) || selection.length !== 2) throw Error('后台预热仅支持四秒以内的选区')
      const timeline = registry.hydrate(project, true)
      // The last four-second band can include a sub-frame tail that rounds
      // back to the last 30 fps preview frame.
      const tail = selection[1] === timeline.duration ? 1 / 60 : 0
      if (selection[1] - selection[0] > 4 + tail + 1e-7) throw Error('后台预热仅支持四秒以内的选区')
      const plan = proofPlan(timeline, selection)
      if (plan.continuous || plan.imageRange[1] - plan.imageRange[0] > 8 + 1e-6)
        throw Error('此选区需要较长的连续合成，请使用前台预览')
      let result: ProofStats | undefined
      await proof(
        project,
        proofDir,
        frames,
        ignore,
        signal,
        'current',
        720,
        selection,
        (stats) => {
          result = stats
        },
        { visible: visibleProof() },
      )
      signal.throwIfAborted()
      if (!result) throw Error('后台预热未完成')
      return result
    })
    draining = task.then(ignore, ignore)
    return task
  }

  return { job, priority, warmProof }
}
