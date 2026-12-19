import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-story-'))
console.log('Workflow output', dir)
const sample = resolve('samples/veo_sea.mp4')
await writeFile(
  join(dir, 'lines.srt'),
  `1
00:00:00,500 --> 00:00:02,500
沿海公路上的第一缕阳光

2
00:00:02,500 --> 00:00:03,500
嗯

3
00:00:04,000 --> 00:00:06,000
海浪拍打着岸边的礁石

4
00:00:07,000 --> 00:00:09,000
我们在海边停了下来
`,
)
execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', [
  '-v',
  'error',
  '-f',
  'lavfi',
  '-i',
  'sine=frequency=330:duration=18',
  join(dir, 'calm.wav'),
])
const executablePath = process.env.CUTFLOW_APP
const env = { ...process.env }
for (const key of Object.keys(env)) if (/^CUTFLOW_(ASR|LLM|WHISPER)_/.test(key)) delete env[key]
const app = await electron.launch({
  executablePath,
  args: ['--user-data-dir=' + dir, ...(executablePath ? [] : [resolve('.')])],
  env,
  timeout: 20000,
})
try {
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (e) => {
    console.error(e.message)
    errors.push(e.message)
  })
  await page.evaluate(() => {
    window.confirm = () => true
  })
  page.setDefaultTimeout(9000)
  await app.evaluate(
    ({ dialog, BrowserWindow }, { dir, sample }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setContentSize(1400, 850)
      win.webContents.on('will-prevent-unload', (e) => e.preventDefault())
      dialog.showMessageBoxSync = () => 1
      dialog.showMessageBox = async () => ({ response: 0 }) // Never consent to a remote transcription.
      dialog.showSaveDialog = async (_, { defaultPath }) => ({
        filePath: dir + '/story.' + defaultPath.split('.').at(-1),
      })
      dialog.showOpenDialog = async (_, { filters }) => {
        const exts = filters[0].extensions
        return {
          filePaths: exts.includes('cutflow')
            ? [dir + '/story.cutflow']
            : exts.includes('srt')
              ? [dir + '/lines.srt']
              : [sample, dir + '/calm.wav'],
        }
      }
    },
    { dir, sample },
  )
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const click = (name) => button(name).click()
  const title = (name) => page.getByTitle(name, { exact: true }).first().click()
  const shot = (name) => page.screenshot({ path: join(dir, name + '.png'), scale: 'css' })
  const until = (selector) => page.locator(selector).first().waitFor()
  const lines = page.locator('.line')
  await click('试用口播样例')
  await page.getByLabel('识别语言').selectOption('en')
  await page.getByTitle('本地 Whisper 转录').waitFor()
  if (process.env.CUTFLOW_COMMAND_FIXTURE) {
    // Feed synthesized Mandarin through Chromium's real recorder. Never access a microphone.
    const audio = await readFile(process.env.CUTFLOW_COMMAND_FIXTURE, 'base64')
    const duration = await page.evaluate(async (audio) => {
      const context = new AudioContext()
      const buffer = await context.decodeAudioData(
        Uint8Array.from(atob(audio), (c) => c.charCodeAt(0)).buffer,
      )
      const output = context.createMediaStreamDestination()
      navigator.mediaDevices.getUserMedia = async () => {
        await context.resume()
        const source = context.createBufferSource()
        source.buffer = buffer
        source.connect(output)
        source.start(context.currentTime + 0.15)
        return output.stream
      }
      return buffer.duration
    }, audio)
    await page.getByTitle('按住说话 · 本地识别').hover()
    await page.mouse.down()
    await until('.recording')
    await page.waitForTimeout(duration * 1000 + 400)
    await page.mouse.up()
    await until('.task.applied')
    const edited = await page.locator('.times').innerText()
    assert.match(edited, /13\.04/)
    console.log('Mandarin push-to-talk', edited)
    await title('撤销 ⌘/Ctrl Z')
    await title('撤销 ⌘/Ctrl Z')
    assert.equal(await page.locator('.task').count(), 0)
  }
  await title('本地 Whisper 转录')
  await click('暂停')
  await page.getByText('已暂停 · 转录', { exact: true }).waitFor()
  await click('继续')
  await page.locator('.line-text').filter({ hasText: /hello/i }).waitFor({ timeout: 120000 })
  // Decoder builds may split "hello" and "morning" into different cues.
  assert.ok((await lines.count()) >= 2)
  const phrases = await page.locator('.line-text').allInnerTexts()
  const removeIndex = phrases.findIndex((s) => /morning/i.test(s) && !/hello/i.test(s))
  const index = removeIndex < 0 ? phrases.findIndex((s) => /day/i.test(s) && !/hello/i.test(s)) : removeIndex
  assert.ok(index >= 0)
  const removed = phrases[index]
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll('video')).some(
      (v) => v.readyState >= 2 && v.style.visibility === 'visible',
    ),
  )
  await title('关闭提示')
  await page.waitForTimeout(200)
  await shot('speech')
  console.log('Offline captions', await lines.count())
  await lines.nth(index).getByRole('checkbox').check()
  await click('删除所选')
  await until('.line.gone')
  await title('导出成片 SRT')
  await page.getByText('已导出成片字幕').waitFor()
  const text = await readFile(join(dir, 'story.srt'), 'utf8')
  assert.match(text, /hello/i)
  for (const word of [/morning/i, /day/i]) {
    if (word.test(removed)) assert.doesNotMatch(text, word)
    else assert.match(text, word)
  }
  await title('恢复语句')
  assert.equal(await page.locator('.line.gone').count(), 0)
  await click('方案')
  await page.getByLabel('方案名称').fill('口播完整版')
  await click('保存')
  await click('逐字稿')
  await title('导入 SRT / VTT')
  await page.locator('.line-text').filter({ hasText: '沿海公路' }).waitFor()
  await title('修改语句和字幕')
  await page.locator('dialog textarea').fill('清晨，沿着海岸出发')
  await click('保存修改')
  await page.locator('.line-text').filter({ hasText: '清晨' }).waitFor()
  await page.locator('.line-text').filter({ hasText: '清晨' }).click()
  const prompt = page.locator('.composer textarea')
  await prompt.fill('把这句话放大显示在画面中间')
  await prompt.press('Enter')
  await page.locator('.task').filter({ hasText: '重点字幕' }).first().waitFor()
  await click('查口误')
  assert.equal(await page.locator('.line.marked').count(), 1)
  await click('删除所选')
  await until('.line.gone')
  await page.getByLabel('精简时长').fill('4')
  await click('提取重点')
  assert.ok((await page.locator('.line.marked').count()) >= 1)
  await click('仅保留')
  await title('撤销 ⌘/Ctrl Z')
  assert.equal(await page.locator('.line.gone').count(), 1)
  await click('方案')
  await click('对比')
  await until('.return-to-edit')
  assert.equal(await page.locator('.task .actions').count(), 0)
  await click('返回')
  await click('采用')
  await click('逐字稿')
  await page.locator('.line-text').filter({ hasText: /hello/i }).waitFor()
  await title('撤销 ⌘/Ctrl Z')
  await until('.line.gone')
  await click('素材')
  await click('导入补充画面或配乐')
  await page.waitForFunction(() => document.querySelectorAll('.asset').length === 3)
  for (const [name, selector] of [
    ['智能转场', '.effect-fade'],
    ['渐进推镜', '.effect-motion'],
    ['匹配画面', '.effect-overlay'],
    ['自动配乐', '.music-lane .cue'],
  ]) {
    await click(name)
    await until(selector)
    await page.waitForFunction(() => !document.querySelector('.task.pending'))
  }
  await page.locator('.effect-overlay').first().click()
  await page.waitForFunction(() => {
    const video = document.querySelector('.preview-overlay')
    return video?.style.visibility === 'visible' && video.readyState >= 2 && video.muted
  })
  console.log('Supplementary video and effects', await page.locator('.effects-lane .cue').count())
  await click('逐字稿')
  await title('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程').waitFor()
  const saved = JSON.parse(await readFile(join(dir, 'story.cutflow'), 'utf8'))
  assert.ok(saved.operations.some((o) => o.kind === 'caption' && o.emphasis))
  assert.equal(saved.sequence.length, 1)
  assert.equal(saved.versions.length, 1)
  assert.match(saved.versions[0].transcript[0].text, /hello/i)
  assert.equal(saved.transcript[0].text, '清晨，沿着海岸出发')
  await title('新建工程')
  await click('试用口播样例')
  await page.getByLabel('识别语言').waitFor()
  await prompt.fill('帮我剪辑成一个 6 秒的口播视频，去掉无效停顿，添加英文字幕，最后输出 9:16 的视频')
  await prompt.press('Enter')
  await page.getByText(/按完整语句粗剪/).waitFor({ timeout: 120000 })
  await page.waitForFunction(() => !document.querySelector('.task.pending'))
  assert.equal(await page.getByLabel('画面比例').inputValue(), '9:16')
  const summary = await page.locator('.times').innerText()
  console.log('Spoken rough cut', summary)
  const total = Number(summary.split(':').at(-1))
  assert.ok(total > 0 && total <= 6)
  await title('打开工程 ⌘/Ctrl O')
  await until('.effect-overlay')
  await click('方案')
  await until('.variant-row')
  await click('逐字稿')
  await until('.line.gone')
  await page.locator('.effect-overlay').first().click()
  await page.waitForFunction(() => document.querySelector('.preview-overlay')?.readyState >= 2)
  await page.waitForTimeout(300)
  await shot('effects')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1060, 700))
  await page.waitForTimeout(300)
  await shot('compact')
  const music = await page.locator('.music-lane').boundingBox()
  assert.ok(music.y + music.height <= 700, 'Music track must fit on a compact window')
  await click('导出')
  await page.getByLabel('画面尺寸').selectOption('720')
  await click('选择位置并导出')
  await page.getByText(/已导出至/).waitFor({ timeout: 120000 })
  const streams = JSON.parse(
    execFileSync(
      process.env.CUTFLOW_FFPROBE || 'ffprobe',
      [
        '-v',
        'error',
        '-of',
        'json',
        '-show_entries',
        'stream=codec_name,width,height,duration',
        join(dir, 'story.mp4'),
      ],
      { encoding: 'utf8' },
    ),
  ).streams
  console.table(streams)
  assert.equal(streams[0].width, 1280)
  assert.equal(streams[0].height, 720)
  assert.equal(streams[0].codec_name, 'h264')
  assert.equal(streams[1].codec_name, 'aac')
  for (const stream of streams) assert.ok(Math.abs(Number(stream.duration) - 14.042) < 0.08)
  assert.deepEqual(errors, [])
  console.log('Workflow passed')
} catch (error) {
  const page = app.windows()[0]
  if (page) {
    console.error((await page.locator('body').innerText()).slice(-1050))
    await page.screenshot({ path: join(dir, 'error.png'), scale: 'css' })
  }
  throw error
} finally {
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
}
