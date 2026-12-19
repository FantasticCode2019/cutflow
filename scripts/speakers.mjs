import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-speakers-'))
const executablePath = process.env.CUTFLOW_APP
let app
try {
  const source = join(dir, '圆桌.mp4')
  const project = join(dir, '圆桌.cutflow')
  const rate = 16000
  const pitches = [100, 148, 230, 103, 145, 225, 100]
  const pcm = Buffer.alloc(rate * pitches.length * 2)
  for (let i = 0; i < pcm.length / 2; i++) {
    const phase = (2 * Math.PI * pitches[Math.floor(i / rate)] * (i % rate)) / rate
    const wave = Math.sin(phase) + 0.32 * Math.sin(2 * phase) + 0.21 * Math.sin(3 * phase)
    pcm.writeInt16LE(wave * 8000, i * 2)
  }
  execFileSync(
    process.env.CUTFLOW_FFMPEG || 'ffmpeg',
    [
      '-v',
      'error',
      '-nostdin',
      '-f',
      'lavfi',
      '-i',
      'color=c=0x26363e:s=640x360:d=7',
      '-f',
      's16le',
      '-ar',
      String(rate),
      '-ac',
      '1',
      '-i',
      'pipe:0',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      source,
    ],
    { input: pcm },
  )
  const text = [
    '今天我们聊一聊沿海拍摄。',
    '先从选景开始吧。',
    '起风时怎么固定机位？',
    '我们从渔港出发。',
    '海边的日落适合逆光剪影。',
    '最后补录一段环境声。',
    '本期节目到这里结束。',
  ]
  const transcript = text.map((line, i) => ({
    id: 'c' + i,
    text: line,
    start: i + 0.1,
    end: i + 0.9,
    ...(i === 6 ? { speaker: '旁白' } : {}),
  }))
  await writeFile(
    project,
    JSON.stringify({
      version: 2,
      revision: 1,
      name: '圆桌讨论',
      ratio: '16:9',
      assets: [{ id: 'asset', path: source }],
      sequence: ['asset'],
      operations: [],
      transcript,
    }),
  )
  app = await electron.launch({
    executablePath,
    args: [
      '--mute-audio',
      '--user-data-dir=' + join(dir, 'profile'),
      ...(executablePath ? [] : [resolve('.')]),
    ],
    timeout: 30000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await app.evaluate(({ dialog, BrowserWindow }, file) => {
    dialog.showOpenDialog = async () => ({ filePaths: [file] })
    BrowserWindow.getAllWindows()[0].setContentSize(1060, 700)
  }, project)
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const labels = () => page.locator('.line-text small b').allTextContents()
  const field = (n) => page.getByLabel('第 ' + n + ' 句说话人', { exact: true })
  const review = page.locator('.speakers')
  const status = review.getByRole('status')
  const rttm = (contents) =>
    review
      .locator('input[type=file]')
      .setInputFiles({ name: 'timeline.rttm', mimeType: 'text/plain', buffer: Buffer.from(contents) })
  await click('打开工程 ⌘/Ctrl O')
  await page.locator('.asset').first().waitFor()
  await click('逐字稿')
  await page.locator('.line').nth(6).waitFor()
  assert.deepEqual(await labels(), ['旁白'])
  await click('说话人')
  await click('混合音轨初分')
  await status.waitFor()
  assert.match(await status.innerText(), /新标注 6 句/)
  assert.equal(await field(4).inputValue(), '说话人 1')
  assert.equal(await field(3).inputValue(), '说话人 3')
  assert.ok(await review.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await click('下一页')
  assert.equal(await field(5).inputValue(), '说话人 2')
  assert.equal(await field(7).inputValue(), '旁白')
  await click('还原')
  await rttm('invalid')
  await review.getByText(/第 1 行/).waitFor()
  await rttm('SPEAKER rec 1 0 2 <NA> <NA> 主持人 <NA> <NA>\nSPEAKER rec 1 2 5 <NA> <NA> 嘉宾 <NA> <NA>')
  await review.getByText(/新标注 6 句/).waitFor()
  assert.equal(await field(1).inputValue(), '主持人')
  assert.equal(await field(4).inputValue(), '嘉宾')
  await field(2).selectOption('嘉宾')
  await click('应用标注')
  assert.deepEqual(await labels(), ['主持人', '嘉宾', '嘉宾', '嘉宾', '嘉宾', '嘉宾', '旁白'])
  await click('撤销 ⌘/Ctrl Z')
  assert.deepEqual(await labels(), ['旁白'])
  assert.deepEqual(errors, [])
  console.log('Mixed voice drafts, RTTM validation, review, manual corrections and undo passed')
} finally {
  if (app) {
    const closed = app.waitForEvent('close', { timeout: 15000 })
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
    await closed
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
