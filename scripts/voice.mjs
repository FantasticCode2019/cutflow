import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

// Test real Chromium WebM prefixes and local Whisper. Never open a real microphone.
const dir = await mkdtemp(join(tmpdir(), 'cutflow-voice-ui-'))
const executablePath = process.env.CUTFLOW_APP
const fixture = process.env.CUTFLOW_COMMAND_FIXTURE
const env = { ...process.env }
for (const key of Object.keys(env)) if (/^CUTFLOW_(ASR|LLM|WHISPER)_/.test(key)) delete env[key]
const audio = fixture
  ? await readFile(fixture)
  : execFileSync(env.CUTFLOW_FFMPEG || 'ffmpeg', [
      '-v',
      'error',
      '-i',
      'samples/ai_talk_en.mp4',
      '-vn',
      '-t',
      '9',
      '-c:a',
      'libopus',
      '-f',
      'webm',
      '-',
    ])
const app = await electron.launch({
  executablePath,
  args: ['--user-data-dir=' + dir, ...(executablePath ? [] : [resolve('.')])],
  env,
  timeout: 30000,
})
console.log('Voice test', dir)
try {
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.getByText('试用口播样例', { exact: true }).click()
  const mic = page.getByTitle('按住说话 · 本地识别')
  await mic.waitFor()
  await page.getByLabel('识别语言').waitFor()
  const input = page.locator('.composer textarea')
  await input.fill('保留未发送的草稿')
  await page.evaluate(async (audio) => {
    const context = new AudioContext()
    const buffer = await context.decodeAudioData(Uint8Array.from(atob(audio), (c) => c.charCodeAt(0)).buffer)
    navigator.mediaDevices.getUserMedia = async () => {
      await context.resume()
      const source = context.createBufferSource()
      const output = context.createMediaStreamDestination()
      // A disconnected graph stops emitting MediaRecorder slices. Keep the
      // mock microphone running for the pause at the end of the sentence.
      const recording = context.createBuffer(
        buffer.numberOfChannels,
        buffer.length + 12 * buffer.sampleRate,
        buffer.sampleRate,
      )
      for (let i = 0; i < buffer.numberOfChannels; i++) recording.copyToChannel(buffer.getChannelData(i), i)
      source.buffer = recording
      source.connect(output)
      source.start(context.currentTime + 0.1)
      window.testStream = output.stream
      return output.stream
    }
  }, audio.toString('base64'))
  const held = () =>
    page.waitForFunction(() => document.querySelector('.recording') && window.testStream?.active)
  const stopped = () =>
    page.waitForFunction(() => !document.querySelector('.recording') && !window.testStream.active)
  await mic.hover()
  const start = Date.now()
  await page.mouse.down()
  await held()
  await page.waitForFunction(() => document.querySelector('.composer textarea[readonly]')?.value, null, {
    timeout: 60000,
  })
  console.log('First draft after', Date.now() - start, 'ms', await input.inputValue())
  if (fixture) {
    await page.waitForFunction(
      () => /[两二2]\s*秒/.test(document.querySelector('.composer textarea')?.value),
      null,
      { timeout: 30000 },
    )
    console.log('Revised draft after', Date.now() - start, 'ms', await input.inputValue())
  }
  await page.screenshot({ path: join(dir, 'listening.png'), scale: 'css' })
  assert.equal(await page.locator('.task').count(), 0)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await stopped()
  assert.equal(await input.inputValue(), '保留未发送的草稿')
  await page.evaluate(() => document.activeElement.blur())
  await page.keyboard.down('Alt')
  await page.keyboard.down('Space')
  await held()
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await page.keyboard.up('Space')
  await page.keyboard.up('Alt')
  await stopped()
  assert.equal(await input.inputValue(), '保留未发送的草稿')
  assert.equal(await page.locator('.task').count(), 0)
  if (fixture) {
    await mic.hover()
    await page.mouse.down()
    await held()
    await page.waitForTimeout(2850)
    await page.mouse.up()
    await stopped()
    await page.locator('.task.applied').waitFor()
    assert.equal(await page.locator('.task').count(), 1)
    assert.match(await page.locator('.times').innerText(), /13\.04/)
  }
  assert.deepEqual(errors, [])
  console.log('Live drafts, microphone release, no partial edits and cancellation passed')
} finally {
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
}
