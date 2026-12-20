import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-mixer-'))
const input = join(dir, '原始工程.cutflow')
const saved = join(dir, '混音工程.cutflow')
const video = join(dir, '夜景.mp4')
const song = join(dir, '配乐.wav')
const executablePath = process.env.CUTFLOW_APP
const ffmpeg = (...args) =>
  execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', ['-nostdin', '-v', 'error', ...args])
const near = (actual, expected, tolerance = 0.04) =>
  assert.ok(Math.abs(actual - expected) < tolerance, actual + ' vs ' + expected)
let app
try {
  ffmpeg(
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=640x360:r=30:d=4',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=4',
    '-af',
    "volume='4+3*sin(2*PI*t)':eval=frame",
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    video,
  )
  ffmpeg(
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=220:sample_rate=48000:duration=2',
    '-af',
    "volume='3+2*cos(3*PI*t)':eval=frame",
    song,
  )
  await writeFile(
    input,
    JSON.stringify({
      version: 1,
      revision: 1,
      name: '混音测试',
      ratio: '16:9',
      assets: [
        { id: 'clip', path: video },
        { id: 'bed', path: song },
      ],
      sequence: ['clip', 'clip'],
      operations: [
        { kind: 'music', id: 'music', assetId: 'bed', status: 'applied', start: 0, end: 8, value: 0.8 },
      ],
    }),
  )
  app = await electron.launch({
    executablePath,
    args: [
      '--mute-audio',
      '--user-data-dir=' + join(dir, 'profile'),
      ...(executablePath ? [] : [resolve('.')]),
    ],
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(25_000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await app.evaluate(
    ({ BrowserWindow, dialog }, { dir, input, saved }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setContentSize(1360, 860)
      win.webContents.on('will-prevent-unload', (e) => e.preventDefault())
      let opened = false
      dialog.showOpenDialog = async (_, options) => {
        if (options.properties.includes('openDirectory')) return { filePaths: [dir] }
        const path = opened ? saved : input
        opened = true
        return { filePaths: [path] }
      }
      dialog.showSaveDialog = async () => ({ filePath: saved })
      dialog.showMessageBoxSync = () => 1
    },
    { dir, input, saved },
  )
  // Detached and looping sounds use separate off-DOM decoders. Capture their
  // live state to check what was applied, including after a project reload.
  await page.evaluate(() => {
    const channels = []
    window.Audio = class extends Audio {
      constructor(...args) {
        super(...args)
        channels.push(this)
      }
    }
    window.liveAudio = () => channels.filter((a) => a.hasAttribute('src'))
  })
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const click = (name) => button(name).click()
  const clips = page.locator('.video-lane .clip')
  const recording = page.locator('.music-lane.detached .cue')
  const panel = page.locator('.mix-modal dialog')
  const wave = (bus) => panel.getByRole('group', { name: bus + '波形' })
  const points = (bus) => wave(bus).locator('[data-mix-point]')
  const offset = panel.getByLabel('分离音频偏移秒数')
  const volume = panel.getByLabel('分离音频总音量')
  const ruler = page.locator('.ruler')
  async function seek(seconds) {
    const { width } = await ruler.boundingBox()
    await ruler.click({ position: { x: (width * seconds) / 8, y: 8 }, modifiers: ['Alt'] })
  }
  async function levels(mixed) {
    await seek(2)
    await page.waitForFunction(
      (level) =>
        [...document.querySelectorAll('.screen > video')].some(
          (v) => v.style.visibility === 'visible' && !v.seeking && v.volume === level,
        ),
      mixed ? 0 : 1,
    )
    await seek(6)
    await page.waitForFunction(
      () =>
        window.liveAudio().length === 2 &&
        window.liveAudio().every((a) => a.readyState >= 2 && !a.seeking && a.paused),
    )
    const [voice, bed] = await page.evaluate(() =>
      window
        .liveAudio()
        .sort((a, b) => Number(a.loop) - Number(b.loop))
        .map((a) => ({ loop: a.loop, volume: a.volume, time: a.currentTime })),
    )
    assert.ok(!voice.loop && bed.loop)
    near(voice.time, mixed ? 1.74 : 2, 0.08)
    near(voice.volume, mixed ? 0.75 * 0.65 : 1)
    near(bed.volume, mixed ? 0.2 : 0.8)
  }
  async function inspect(mixed) {
    await click('混音台')
    await offset.waitFor()
    near(Number(await offset.inputValue()), mixed ? 0.26 : 0, 0.001)
    assert.equal(await volume.inputValue(), mixed ? '75' : '100')
    assert.equal(await points('分离音频').count(), mixed ? 1 : 0)
    assert.equal(await points('音乐').count(), mixed ? 4 : 0)
    for (const label of ['原声静音', '分离音频独听', '音乐独听'])
      assert.equal(await button(label).getAttribute('aria-pressed'), String(mixed))
    await click('取消')
    await panel.waitFor({ state: 'detached' })
  }
  await click('打开工程 ⌘/Ctrl O')
  await clips.nth(1).click()
  await click('分离音频')
  await recording.waitFor()
  // Select the middle of the second shot. The music bed loops here and the
  // extracted voice has a different origin even before shifting it.
  const b = await clips.nth(1).boundingBox()
  const y = b.y + b.height * 0.65
  await page.mouse.move(b.x + b.width * 0.2, y)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width * 0.8, y, { steps: 8 })
  await page.mouse.up()
  await page.locator('.selection').waitFor()
  await click('混音台')
  await offset.waitFor()
  await page.waitForFunction(() => document.querySelectorAll('.mix-wave svg path[d^="M"]').length === 3)
  const voice = wave('分离音频')
  const { width, height } = await voice.boundingBox()
  await voice.click({ position: { x: width * 0.75, y: height * 0.35 } })
  assert.equal(await points('分离音频').count(), 1)
  near(Number(await panel.getByLabel('混音台播放头').inputValue()), 6)
  await volume.fill('75')
  await click('原声静音')
  await click('分离音频独听')
  assert.equal(await panel.locator('.mix-music .mix-level').innerText(), '0%')
  await click('音乐独听')
  await click('音乐压低选区')
  assert.equal(await points('音乐').count(), 4)
  await offset.fill('30')
  await panel.getByRole('alert').waitFor()
  assert.ok(await button('应用混音').isDisabled())
  await offset.fill('0.25')
  await click('延后 0.01 秒')
  assert.equal(await offset.inputValue(), '0.26')
  if (process.env.CUTFLOW_MIXER_SHOT)
    await page.screenshot({ path: process.env.CUTFLOW_MIXER_SHOT, scale: 'css' })
  await click('应用混音')
  await panel.waitFor({ state: 'detached' })
  await levels(true)
  await click('播放 Space')
  await page.waitForFunction(
    () =>
      window.liveAudio().length === 2 &&
      window.liveAudio().every((a) => !a.paused && Math.abs(a.volume - (a.loop ? 0.2 : 0.4875)) < 0.04),
  )
  await click('暂停 Space')
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  const doc = JSON.parse(await readFile(saved, 'utf8'))
  assert.equal(doc.version, 8)
  assert.equal(doc.operations.find((o) => o.detached).audioShift, 0.26)
  assert.ok(doc.mixer.sound.muted && doc.mixer.recording.solo && doc.mixer.music.solo)
  const keys = doc.mixer.music.keys
  assert.deepEqual(
    keys.map((k) => k.gain),
    [1, 0.25, 0.25, 1],
  )
  near(keys[0].time, 4.8, 0.08)
  near(keys[3].time, 7.2, 0.08)
  near(doc.mixer.recording.keys[0].time, 6)
  near(doc.mixer.recording.keys[0].gain, 0.65)
  await click('新建工程')
  await clips.first().waitFor({ state: 'detached' })
  await click('打开工程 ⌘/Ctrl O')
  await recording.waitFor()
  await inspect(true)
  await levels(true)
  await click('撤销 ⌘/Ctrl Z')
  await inspect(false)
  await levels(false)
  assert.deepEqual(errors, [])
  console.log(
    'Mixer waveform, mute/solo, selection ducking, FLAC offset, live playback, reopen and undo passed',
  )
} finally {
  await app?.close()
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
