import { installerFor } from './installer'
import { compareRelease, type UpdateResult } from '../core/updates'

const repository = 'FantasticCode2019/cutflow'
const endpoint = `https://api.github.com/repos/${repository}/releases/latest`
export const releasePage = `https://github.com/${repository}/releases`

// The installed version is compared locally. No token, cookie, device
// identifier or project data is needed to read a public release.
export async function checkUpdate(
  current: string,
  request: typeof fetch = fetch,
  signal = AbortSignal.timeout(10_000),
): Promise<UpdateResult> {
  try {
    signal.throwIfAborted()
    const response = await request(endpoint, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Cutflow',
      },
      credentials: 'omit',
      redirect: 'error',
      signal,
    })
    signal.throwIfAborted()
    if (response.status === 404) return { status: 'none' }
    if (
      response.status === 429 ||
      (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')
    )
      return { status: 'limited' }
    if (!response.ok) return { status: 'network' }
    const release: unknown = await response.json()
    signal.throwIfAborted()
    const result = compareRelease(current, release)
    if (result.status === 'available') {
      const installer = installerFor(release, result.latest)
      if (installer) return { ...result, installer }
    }
    return result
  } catch (error) {
    // Neither response bodies nor errors (which may include proxy details)
    // should be passed through to the renderer.
    if (signal.aborted) return { status: 'timeout' }
    return { status: error instanceof SyntaxError ? 'invalid' : 'network' }
  }
}
