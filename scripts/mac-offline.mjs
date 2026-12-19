// macOS arm64 only. Run from the project with a packaged .app or CUTFLOW_APP.
// The harness needs Node and otool. Cutflow runs with an empty tool directory.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { access, copyFile, mkdir, mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

assert(process.platform === 'darwin' && process.arch === 'arm64', 'Apple Silicon Mac required')
const args = process.argv.slice(2)
const target = resolve(
  args.find((v) => !v.startsWith('--')) || process.env.CUTFLOW_APP || 'release/mac-arm64/Cutflow.app',
)
const bundle = await realpath(target.endsWith('.app') ? target : resolve(target, '../../..'))
const executablePath = join(bundle, 'Contents/MacOS/Cutflow')
const resources = join(bundle, 'Contents/Resources')
const bin = join(resources, 'bin/darwin-arm64')
const tools = ['ffmpeg', 'ffprobe', 'whisper-cli'].map((name) => join(bin, name))
const model = join(resources, 'bin/models/ggml-base.bin')
const sample = join(resources, 'samples/ai_talk_en.mp4')

async function verifyBundle() {
  const files = [
    executablePath,
    ...tools,
    model,
    sample,
    join(resources, 'app.asar'),
    join(bin, 'FFmpeg-LICENSE.txt'),
    join(bin, 'FFmpeg-BUILDINFO.txt'),
    join(resources, 'bin/models/whisper-LICENSE'),
    join(resources, 'bin/models/whisper.cpp-LICENSE'),
  ]
  for (const path of files) {
    const info = await stat(path)
    assert(info.isFile() && info.size > 0, 'Empty or invalid file ' + path)
    assert.equal(await realpath(path), path, 'Linked outside expected location ' + path)
    await access(
      path,
      constants.R_OK | (tools.includes(path) || path === executablePath ? constants.X_OK : 0),
    )
  }
  // setup-whisper.mjs pins this multilingual model. Check the actual packaged bytes.
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(model)) hash.update(chunk)
  assert.equal(
    hash.digest('hex'),
    '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe',
    'Unexpected model ' + model,
  )
  for (const file of tools) {
    const output = execFileSync('/usr/bin/otool', ['-arch', 'arm64', '-L', file], { encoding: 'utf8' })
    const libs = output
      .trimEnd()
      .split('\n')
      .slice(1)
      .map((line) => line.trim().split(' (compatibility')[0])
    assert(libs.length, 'No arm64 dependencies found in ' + file)
    for (const lib of libs)
      assert(lib.startsWith('/System/Library/') || lib.startsWith('/usr/lib/'), file + ' depends on ' + lib)
    console.log(basename(file), 'arm64 · system libraries', libs.length)
  }
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle])
  console.log('Bundle files, model SHA-256 and local signature verified')
}

// Observe the real commands without replacing their outputs. Empty PATH alone
// cannot rule out the development fallback in /opt/homebrew or /usr/local.
function audit({ app, BrowserWindow, dialog, session }, { tools, model, source, movie }) {
  const win = BrowserWindow.getAllWindows()[0]
  win.webContents.setBackgroundThrottling(false)
  win.hide()
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] })
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: movie })
  dialog.showMessageBoxSync = () => 1
  const events = { calls: [0, 0, 0], softwareRenders: 0, violations: [] }
  globalThis.offlineAudit = events
  const block = (message) => {
    events.violations.push(message)
    throw Error(message)
  }
  globalThis.fetch = async () => block('Unexpected main process fetch')
  session.defaultSession.webRequest.onBeforeRequest((request, callback) => {
    const cancel = /^(https?|wss?|ftp):/i.test(request.url)
    if (cancel) events.violations.push('Unexpected external request via ' + request.resourceType)
    callback({ cancel })
  })
  const { ChildProcess } = process.getBuiltinModule('node:child_process')
  const spawn = ChildProcess.prototype.spawn
  ChildProcess.prototype.spawn = function (options) {
    const index = tools.indexOf(options.file)
    if (index < 0) block('Unexpected command ' + options.file)
    const args = options.args
    if (index === 2 && args[args.indexOf('-m') + 1] !== model) block('Unexpected Whisper model path')
    if (index === 0 && args.includes('-/filter_complex') && args.includes('libx264')) events.softwareRenders++
    events.calls[index]++
    return spawn.call(this, options)
  }
  return {
    packaged: app.isPackaged,
    root: process.resourcesPath,
    profile: app.getPath('userData'),
    path: process.env.PATH,
  }
}

async function exercise() {
  const api = window.cutflow
  const assets = await api.pick(0)
  const project = {
    version: 1,
    revision: 0,
    name: '离线口播',
    ratio: '16:9',
    assets,
    sequence: [assets[0].id],
    operations: [],
  }
  const cues = await api.transcript(project, 'en')
  // A real edit ensures both preview and export must render the timeline.
  project.ranges = [{ in: 1, out: 4 }]
  const proof = await api.proof(project, {})
  const video = document.createElement('video')
  video.preload = 'auto'
  await new Promise((resolve, reject) => {
    video.onloadeddata = resolve
    video.onerror = () => reject(Error('Preview did not decode'))
    video.src = proof.url
  })
  const preview = [video.videoWidth, video.videoHeight, video.duration]
  const destination = await api.exportVideo(project, 720, {})
  return { source: assets[0].path, cues, preview, destination }
}

async function checkOffline(dir) {
  const path = join(dir, 'empty')
  const profile = join(dir, 'profile')
  const source = join(dir, '口播 样片.mp4')
  const movie = join(dir, '离线成片.mp4')
  await mkdir(path)
  await copyFile(sample, source)
  const env = { HOME: dir, TMPDIR: dir, PATH: path, LANG: 'en_US.UTF-8' }
  const app = await electron.launch({
    executablePath,
    cwd: dir,
    env,
    args: [
      '--user-data-dir=' + profile,
      '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--proxy-server=http://127.0.0.1:9',
    ],
    timeout: 30000,
  })
  try {
    const page = await app.firstWindow({ timeout: 30000 })
    const envCheck = await app.evaluate(audit, { tools, model, source, movie })
    assert.deepEqual(envCheck, { packaged: true, root: resources, profile, path })
    await page.waitForFunction(() => !!window.cutflow)
    assert.deepEqual(await page.evaluate(() => window.cutflow.capabilities()), { asr: 'local', llm: null })
    const timeout = new Promise((_, reject) => {
      setTimeout(() => reject(Error('Offline exercise timed out')), 180000).unref()
    })
    const result = await Promise.race([page.evaluate(exercise), timeout])
    const events = await app.evaluate(() => globalThis.offlineAudit)
    assert.deepEqual(events.violations, [])
    tools.forEach((file, i) => assert(events.calls[i] > 0, 'Never invoked ' + file))
    assert(events.softwareRenders >= 2, 'Expected CPU proof and software export')
    assert.equal(result.source, source)
    assert(result.cues.length >= 2)
    assert.match(result.cues.map((cue) => cue.text).join(' '), /hello.*morning.*day/is)
    assert.deepEqual(result.preview, [640, 360, 3])
    assert.equal(result.destination, movie)
    console.log('Packaged tool counts', events, 'Whisper cues', result.cues.length, 'Preview', result.preview)
    const { streams } = JSON.parse(
      execFileSync(
        tools[1],
        [
          '-v',
          'error',
          '-show_entries',
          'stream=codec_name,width,height,nb_frames,duration',
          '-of',
          'json',
          movie,
        ],
        { env },
      ),
    )
    assert.deepEqual(
      streams.map((stream) => stream.codec_name),
      ['h264', 'aac'],
    )
    const [video] = streams
    assert.deepEqual([video.width, video.height, Number(video.nb_frames)], [1280, 720, 90])
    assert(streams.every((stream) => Math.abs(Number(stream.duration) - 3) < 0.05))
    execFileSync(
      tools[0],
      ['-v', 'error', '-nostdin', '-xerror', '-i', movie, '-map', '0:v', '-map', '0:a', '-f', 'null', '-'],
      { env },
    )
    console.log('Offline application flow passed · 720p H.264 / AAC decoded · 90 frames')
  } finally {
    await app.close()
  }
}

await verifyBundle()
if (!args.includes('--verify-only')) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'cutflow-offline-')))
  try {
    await checkOffline(dir)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}
