import type { Reframe } from '../core/reframe'
import { reframeRequest } from '../core/reframeFollow'
import type { Asset, Clip } from '../core/types'

export async function followReframe(
  asset: Asset,
  clip: Clip,
  current: Reframe | undefined,
  subject: string,
  signal: AbortSignal,
): Promise<Reframe> {
  signal.throwIfAborted()
  const request = reframeRequest(asset, clip, current, subject)
  const stop = () => window.cutflow.cancel('intelligence')
  signal.addEventListener('abort', stop, { once: true })
  try {
    const result = await window.cutflow.intelligence('reframe', {
      assetId: asset.id,
      from: clip.in,
      until: clip.out,
      subject: request.payload.subject,
    })
    signal.throwIfAborted()
    return request.decode(result)
  } finally {
    signal.removeEventListener('abort', stop)
  }
}
