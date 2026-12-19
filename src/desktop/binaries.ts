import { existsSync } from 'node:fs'
import { join } from 'node:path'

// Development passes the project root. Installed builds pass process.resourcesPath.
export function resolveMediaBinary(name: 'ffmpeg' | 'ffprobe', resources: string): string {
  const override = process.env[`CUTFLOW_${name.toUpperCase()}`]
  if (override) return override
  const executable = process.platform === 'win32' ? `${name}.exe` : name
  const dirs = resources
    ? [join(resources, 'bin', `${process.platform}-${process.arch}`), join(resources, 'bin')]
    : []
  if (process.platform === 'darwin') dirs.push('/opt/homebrew/bin', '/usr/local/bin')
  return dirs.map((dir) => join(dir, executable)).find((path) => existsSync(path)) ?? executable
}
