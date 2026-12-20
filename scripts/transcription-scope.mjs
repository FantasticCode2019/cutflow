// Drive the real editor, IPC bridge and FFmpeg extraction. All media and
// settings are disposable. The ASR stub never contacts a network service.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-转录范围-'))
const video = join(dir, 'private.mov')
const project = join(dir, '转录范围.cutflow')
const subtitles = join(dir, '成片.srt')
const executablePath = process.env.CUTFLOW_APP
let app
try {
  // Trim the first and last seconds, cut out the second retained second,
  // then play the final four at 2x. Output 1.5–2.5 maps to file 4–6.
  // Only the selected region (+ a small pointer tolerance) has level 0.5.
  execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', [
    '-v',
    'error',
    '-nostdin',
    '-f',
    'lavfi',
    '-i',
    'color=s=320x180:r=30:d=8',
    '-f',
    'lavfi',
    '-i',
    "aevalsrc='if(between(t,3.75,6.25),0.5,0.1)':s=48000:d=8",
    '-c:v',
    'libx264',
    '-c:a',
    'pcm_s16le',
    video,
  ])
  const transcript = [
    { id: 'outside', start: 0.1, end: 0.8, text: '保留原句' },
    { id: 'inside', start: 3.8, end: 4.2, text: '旧台词' },
  ]
  await writeFile(
    project,
    JSON.stringify({
      version: 4,
      revision: 0,
      name: '转录范围',
      ratio: '16:9',
      sequence: ['clip'],
      assets: [{ id: 'clip', path: video }],
      ranges: [{ in: 1, out: 7 }],
      transcript,
      operations: [
        { id: 'cut', kind: 'cut', status: 'applied', start: 1, end: 2 },
        { id: 'fast', kind: 'speed', status: 'applied', start: 2, end: 6, value: 2 },
        ...transcript.map(({ id, ...line }) => ({
          ...line,
          id: 'op-' + id,
          kind: 'caption',
          cueId: id,
          status: 'applied',
        })),
      ],
    }),
  )

  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^CUTFLOW_(ASR_|WHISPER_|LLM_|DEV)/.test(k)),
  )
  app = await electron.launch({
    executablePath,
    env: {
      ...env,
      CUTFLOW_ASR_MODE: 'remote',
      CUTFLOW_ASR_URL: 'https://speech.invalid/v1',
      CUTFLOW_ASR_MODEL: 'mock-asr',
      CUTFLOW_ASR_KEY: 'mock-only',
      CUTFLOW_LLM_MODE: 'off',
    },
    args: [
      '--mute-audio',
      '--user-data-dir=' + join(dir, 'profile'),
      ...(executablePath ? [] : [resolve('.')]),
    ],
    timeout: 30000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(16000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await app.evaluate(
    ({ BrowserWindow, dialog }, { project, subtitles }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setContentSize(1300, 840)
      win.webContents.setBackgroundThrottling(false)
      win.webContents.on('will-prevent-unload', (e) => e.preventDefault())
      dialog.showMessageBoxSync = () => 1
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [project] })
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: subtitles })
      const state = (globalThis.scopeTest = { allow: false, prompts: [], calls: [] })
      dialog.showMessageBox = async (_, opts) => {
        state.prompts.push({ detail: opts.detail, defaultId: opts.defaultId, cancelId: opts.cancelId })
        return { response: state.allow ? 1 : 0 }
      }
      globalThis.fetch = async (url, req) => {
        const call = { url: String(url) }
        state.calls.push(call)
        if (
          !state.allow ||
          call.url !== 'https://speech.invalid/v1/audio/transcriptions' ||
          req.redirect !== 'error' ||
          req.headers.get('Authorization') !== 'Bearer mock-only'
        )
          throw Error('Unexpected request')
        const audio = req.body.get('file')
        const wav = Buffer.from(await audio.arrayBuffer())
        const pcm = wav.subarray(wav.indexOf('data') + 8)
        let matches = true
        for (let i = 0; i < pcm.length; i += 2)
          if (Math.abs(pcm.readInt16LE(i) / 32768 - 0.5) > 0.001) matches = false
        Object.assign(call, {
          matches,
          seconds: pcm.length / 32000,
          rate: wav.readUInt32LE(24),
          channels: wav.readUInt16LE(22),
          name: audio.name,
          language: req.body.get('language'),
          model: req.body.get('model'),
          leaked: wav.includes('private'),
        })
        return Response.json({ segments: [{ start: 0, end: call.seconds, text: '选区新台词' }] })
      }
    },
    { project, subtitles },
  )
  await page.evaluate(() => {
    window.confirm = () => true
  })
  const state = () => app.evaluate(() => globalThis.scopeTest)
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const scope = page.getByLabel('转录范围', { exact: true })
  const recognize = page.getByTitle('语音服务转录')
  const lines = page.locator('.line-text > span')
  await click('打开工程 ⌘/Ctrl O')
  await page.locator('.video-lane .clip').nth(1).waitFor()
  await click('逐字稿')
  await scope.waitFor()
  assert.equal(await scope.inputValue(), 'output')
  await page.getByLabel('识别语言').selectOption('zh')
  await recognize.click()
  const cancelled = page.getByRole('status').filter({ hasText: '已取消转录' })
  await cancelled.waitFor()
  const denied = await state()
  assert.deepEqual(denied.calls, [])
  assert.equal(denied.prompts.length, 1)
  assert.equal(denied.prompts[0].cancelId, 0)
  assert.equal(denied.prompts[0].defaultId, 0)
  assert.match(denied.prompts[0].detail, /仅成片.*speech\.invalid.*5\.000 秒.*2 段/)
  assert.deepEqual(await lines.allInnerTexts(), ['保留原句', '旧台词'])

  await scope.selectOption('selection')
  assert(await recognize.isDisabled(), 'Selection requires a timeline range')
  const box = await page.locator('.video-lane .clip').nth(1).boundingBox()
  const y = box.y + box.height * 0.65
  await page.mouse.move(box.x + box.width * 0.25, y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.75, y, { steps: 10 })
  await page.mouse.up()
  await page.locator('.selection').waitFor()
  assert(await recognize.isEnabled())
  await app.evaluate(() => {
    globalThis.scopeTest.allow = true
  })
  await recognize.click()
  await page.locator('.transcription-review').getByText('选区新台词').waitFor()
  assert.deepEqual(await lines.allInnerTexts(), ['保留原句', '旧台词'])
  await click('确认替换')
  await lines.filter({ hasText: '选区新台词' }).waitFor()
  assert.deepEqual(await lines.allInnerTexts(), ['保留原句', '选区新台词'])
  const approved = await state()
  assert.equal(approved.calls.length, 1)
  assert.equal(approved.prompts.length, 2)
  const detail = approved.prompts[1].detail
  const [, a, b, duration] = detail.match(/仅成片选区 ([\d.]+) 至 ([\d.]+) 秒.*发送约 ([\d.]+) 秒/) ?? []
  assert.ok(Math.abs(+a - 1.5) < 0.04 && Math.abs(+b - 2.5) < 0.04, detail)
  const { seconds, ...request } = approved.calls[0]
  assert.ok(Math.abs(seconds - 2 * (+b - +a)) < 0.001, 'Unexpected audio duration ' + seconds)
  assert.ok(Math.abs(seconds - Number(duration)) < 0.001, detail)
  assert.deepEqual(request, {
    url: 'https://speech.invalid/v1/audio/transcriptions',
    name: 'audio.wav',
    rate: 16000,
    channels: 1,
    matches: true,
    leaked: false,
    language: 'zh',
    model: 'mock-asr',
  })

  await page.getByTitle('导出成片 SRT').click()
  await page.getByText('已导出成片字幕').waitFor()
  const srt = await readFile(subtitles, 'utf8')
  const stamp = (s) => '00:00:0' + Number(s).toFixed(3).replace('.', ',')
  assert.ok(srt.includes(stamp(a) + ' --> ' + stamp(b)), srt)
  assert.match(srt, /保留原句/)
  assert.match(srt, /选区新台词/)
  assert.doesNotMatch(srt, /旧台词/)

  await app.evaluate(() => {
    globalThis.scopeTest.allow = false
  })
  await scope.selectOption('full')
  await recognize.click()
  await cancelled.waitFor()
  const full = await state()
  assert.equal(full.prompts.length, 3)
  assert.match(full.prompts[2].detail, /整轨.*已剪掉.*8\.000 秒.*1 段/)
  assert.equal(full.calls.length, 1)
  assert.deepEqual(errors, [])
  console.log(
    'Remote ASR GUI passed: default and full declined, one verified selection upload (' +
      seconds +
      ' s), output SRT aligned.',
  )
} catch (e) {
  if (app)
    console.error(
      await app.evaluate(() => globalThis.scopeTest).catch(() => null),
      await app
        .windows()[0]
        ?.evaluate(() => document.body.innerText.slice(-800))
        .catch(() => null),
    )
  throw e
} finally {
  await app?.close()
  await rm(dir, { recursive: true, force: true })
}
