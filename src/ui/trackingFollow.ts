import type { TrackingKey } from '../core/tracking'
import { trackingRequest } from '../core/trackingFollow'
import type { Clip, Project } from '../core/types'

export async function followTracking(
  project: Project,
  clip: Clip,
  keys: TrackingKey[],
  subject: string,
  signal: AbortSignal,
): Promise<TrackingKey[]> {
  signal.throwIfAborted()
  const request = trackingRequest(project, clip, keys, subject)
  const stop = () => window.cutflow.cancel('intelligence')
  signal.addEventListener('abort', stop, { once: true })
  try {
    const raw = await window.cutflow.intelligence('tracking', {
      assetId: clip.assetId,
      from: clip.in,
      until: clip.out,
      subject: request.payload.subject,
    })
    signal.throwIfAborted()
    return request.decode(raw)
  } finally {
    signal.removeEventListener('abort', stop)
  }
}
