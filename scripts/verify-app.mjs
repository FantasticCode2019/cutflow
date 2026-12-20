import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(process.argv[2] || 'release')
const target = process.platform + '-' + process.arch
const windows = process.platform === 'win32'
let resources
let executable

// Development directory builds can inherit Electron's stale signature. Keep
// valid signatures intact, and use an ad-hoc signature for local macOS tests.
if (process.platform === 'darwin') {
  const app = join(root, process.arch === 'x64' ? 'mac' : 'mac-' + process.arch, 'Cutflow.app')
  const verify = ['--verify', '--deep', '--strict', app]
  if (spawnSync('codesign', verify).status !== 0) {
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' })
  }
  execFileSync('codesign', verify)
  resources = join(app, 'Contents', 'Resources')
  executable = join(app, 'Contents', 'MacOS', 'Cutflow')
} else if (windows && process.arch === 'x64') {
  resources = join(root, 'win-unpacked', 'resources')
  executable = join(root, 'win-unpacked', 'Cutflow.exe')
} else {
  throw Error('Unsupported desktop target: ' + target)
}

function file(path) {
  const info = lstatSync(path)
  assert(info.isFile() && info.size > 0, 'Missing or empty packaged file: ' + path)
  return path
}

const bin = join(resources, 'bin', target)
const canvas = windows ? target + '-msvc' : target
for (const name of [
  'app.asar',
  'settings.example',
  windows ? 'cutflow.cmd' : 'cutflow',
  'cli/node_modules/@napi-rs/canvas/index.js',
  `cli/node_modules/@napi-rs/canvas-${canvas}/skia.${canvas}.node`,
  'stickers/heart.gif',
  'stickers/heart.png',
  'samples/LICENSE',
  'bin/models/whisper-LICENSE',
  'bin/models/whisper.cpp-LICENSE',
  'bin/models/ggml-base.bin',
])
  file(join(resources, name))
for (const name of ['FFmpeg-LICENSE.txt', 'FFmpeg-BUILDINFO.txt']) file(join(bin, name))
if (windows) {
  for (const dll of ['ggml-base.dll', 'ggml-cpu.dll', 'ggml.dll', 'whisper.dll']) file(join(bin, dll))
}

// Invoke only bundled programs, from outside the source tree's bin directory.
const options = { cwd: resources, windowsHide: true, encoding: 'utf8', timeout: 30_000, stdio: 'pipe' }
const cli = file(join(resources, 'cli', 'cli.cjs'))
const version = execFileSync(file(executable), [cli, 'version'], {
  ...options,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
}).trim()
assert.equal(version, JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8')).version)

function run(name, args) {
  return execFileSync(file(join(bin, windows ? name + '.exe' : name)), args, options)
}
const sample = file(join(resources, 'samples', 'ai_talk_en.mp4'))
const streams = run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'json', sample])
const types = JSON.parse(streams).streams.map((s) => s.codec_type)
assert(types.includes('video') && types.includes('audio'), 'Invalid packaged speech sample')
run('ffmpeg', [
  '-nostdin',
  '-v',
  'error',
  '-xerror',
  '-i',
  sample,
  '-frames:v',
  '1',
  '-an',
  '-f',
  'null',
  '-',
])
run('whisper-cli', ['--help'])
console.log(`Verified Cutflow ${version} · ${target} · CLI, resources, FFmpeg, FFprobe and Whisper`)
