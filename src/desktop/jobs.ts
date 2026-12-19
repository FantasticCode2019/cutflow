import type { JobChannel } from '../core/bridge'
import type { Notify } from './ipc/channels'

// A channel has one current owner. A newer request can start immediately
// while cancelled work finishes releasing its resources. The background
// export queue owns its snapshots and does not participate in replacement.
export class DesktopJobs {
  private readonly current = new Map<JobChannel, AbortController>()
  private closing = false
  constructor(private readonly notify: Notify) {}

  has(channel: JobChannel) {
    return this.current.has(channel)
  }

  cancel(channel: JobChannel) {
    this.current.get(channel)?.abort()
  }

  run = async <T>(
    channel: JobChannel,
    work: (signal: AbortSignal, send: Notify) => Promise<T>,
  ): Promise<T> => {
    if (this.closing) throw Error('应用正在退出')
    const previous = this.current.get(channel)
    const controller = new AbortController()
    const { signal } = controller
    this.current.set(channel, controller)
    previous?.abort()
    const owns = () => this.current.get(channel) === controller
    const send: Notify = (name, payload) => {
      if (!signal.aborted && owns()) this.notify(name, payload)
    }
    try {
      signal.throwIfAborted()
      const result = await work(signal, send)
      signal.throwIfAborted()
      return result
    } catch (error) {
      // Roll back resources acquired before a later validation failure.
      // Successful imports keep their thumbnail and waveform lifetimes.
      controller.abort()
      throw error
    } finally {
      if (owns()) this.current.delete(channel)
    }
  }

  // IpcRouter.shutdown drains every request, including replaced owners and
  // uncancellable saves. Here we only signal cancellation to active jobs.
  close() {
    this.closing = true
    for (const task of this.current.values()) task.abort()
  }
}
