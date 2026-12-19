import { createHash } from 'node:crypto'
import { lstat, open } from 'node:fs/promises'
import { extname } from 'node:path'
import type { Installer } from '../core/updates'

export function installerFor(
  release: unknown,
  version: string,
  platform: string = process.platform,
  arch: string = process.arch,
): Installer | undefined {
  const suffix =
    platform === 'darwin' && arch === 'arm64'
      ? 'macOS-arm64.dmg'
      : platform === 'win32' && arch === 'x64'
        ? 'Windows-x64.exe'
        : undefined
  if (
    !suffix ||
    !/^\d+\.\d+\.\d+$/.test(version) ||
    !release ||
    typeof release !== 'object' ||
    !('tag_name' in release) ||
    release.tag_name !== 'v' + version ||
    !('assets' in release) ||
    !Array.isArray(release.assets)
  )
    return
  const name = 'Cutflow-' + version + '-' + suffix
  const matches = release.assets.filter((a) => a?.name === name)
  if (matches.length !== 1) return
  const { size, state, digest } = matches[0]
  if (
    state !== 'uploaded' ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > 2 ** 31 ||
    typeof digest !== 'string' ||
    !/^sha256:[0-9a-f]{64}$/.test(digest)
  )
    return
  return { name, size, sha256: digest.slice(7) }
}

// Never load or launch the selected file. Stream it through a single open
// handle and reject symlinks, replacements or changes during the read.
export async function verifyInstaller(path: string, installer: Installer, signal: AbortSignal) {
  signal.throwIfAborted()
  if (extname(path).toLowerCase() !== extname(installer.name)) return false
  const before = await lstat(path, { bigint: true })
  if (!before.isFile() || before.size !== BigInt(installer.size)) return false
  const same = (s: typeof before) =>
    s.isFile() &&
    s.size === before.size &&
    s.ino === before.ino &&
    s.dev === before.dev &&
    s.mtimeNs === before.mtimeNs &&
    s.ctimeNs === before.ctimeNs
  const handle = await open(path, 'r')
  try {
    if (!same(await handle.stat({ bigint: true }))) return false
    const hash = createHash('sha256')
    for await (const bytes of handle.createReadStream({ signal, autoClose: false, end: installer.size - 1 }))
      hash.update(bytes)
    signal.throwIfAborted()
    return hash.digest('hex') === installer.sha256 && same(await lstat(path, { bigint: true }))
  } finally {
    await handle.close()
  }
}
