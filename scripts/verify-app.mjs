import { execFileSync, spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

// Development directory builds can inherit Electron's stale signature. Keep
// valid signatures intact, and use an ad-hoc signature for local macOS tests.
if (process.platform === 'darwin') {
  const app = join(
    process.argv[2] || 'release',
    process.arch === 'x64' ? 'mac' : 'mac-' + process.arch,
    'Cutflow.app',
  )
  const verify = ['--verify', '--deep', '--strict', app]
  if (spawnSync('codesign', verify).status !== 0) {
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' })
  }
  execFileSync('codesign', verify)
  readdirSync(join(app, 'Contents', 'Resources', 'samples'))
}
