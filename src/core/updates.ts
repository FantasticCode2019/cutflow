export type Installer = { name: string; size: number; sha256: string }
export type UpdateResult =
  | { status: 'available' | 'current' | 'ahead'; latest: string; installer?: Installer }
  | { status: 'none' | 'timeout' | 'limited' | 'network' | 'invalid' }

// Cutflow uses major.minor.patch. Build metadata has no precedence. A local
// prerelease sorts below a stable release with the same three numbers.
function version(value: unknown) {
  if (typeof value !== 'string' || value.length > 100) return
  const match = value.match(
    /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[a-z0-9-]+(?:\.[a-z0-9-]+)*)?(?:\+[a-z0-9-]+(?:\.[a-z0-9-]+)*)?$/i,
  )
  if (!match) return
  const parts = match.slice(1, 4).map(Number)
  if (parts.every(Number.isSafeInteger)) return { parts, prerelease: !!match[4] }
}

export function compareRelease(current: string, release: unknown): UpdateResult {
  if (
    !release ||
    typeof release !== 'object' ||
    !('draft' in release) ||
    !('prerelease' in release) ||
    !('tag_name' in release)
  )
    return { status: 'invalid' }
  if (release.draft === true || release.prerelease === true) return { status: 'none' }
  const installed = version(current)
  const remote = version(release.tag_name)
  if (!installed || !remote || release.draft !== false || release.prerelease !== false)
    return { status: 'invalid' }
  if (remote.prerelease) return { status: 'none' }
  const latest = remote.parts.join('.')
  for (const [i, part] of remote.parts.entries()) {
    if (part > installed.parts[i]) return { status: 'available', latest }
    if (part < installed.parts[i]) return { status: 'ahead', latest }
  }
  return { status: installed.prerelease ? 'available' : 'current', latest }
}
