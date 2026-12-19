import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-queue-'))
const red = join(dir, '红色原片.mp4')
const blue = join(dir, '蓝色原片.mp4')
const first = join(dir, '第一版.mp4')
const second = join(dir, '换序版.mp4')
const seconds = 12
const executablePath = process.env.CUTFLOW_APP
const ffmpeg = (...args) =>
  execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', ['-v', 'error', '-nostdin', ...args])

function source(file, color, hz) {
  // Moving detail keeps the encoder busy while the editor remains interactive.
  ffmpeg(
    '-f',
    'lavfi',
    '-i',
    `testsrc2=s=320x180:r=30:d=${seconds},drawbox=color=${color}@0.78:t=fill`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=${hz}:duration=${seconds}`,
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-c:a',
    'aac',
    file,
  )
}

function verify(file, order) {
  const { streams, format } = JSON.parse(
    execFileSync(
      process.env.CUTFLOW_FFPROBE || 'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration:stream=codec_name,width,height', '-of', 'json', file],
      { encoding: 'utf8' },
    ),
  )
  assert.ok(Math.abs(Number(format.duration) - 2 * seconds) < 0.15)
  assert.ok(streams.some((s) => s.codec_name === 'h264' && s.width === 1280 && s.height === 720))
  assert.ok(streams.some((s) => s.codec_name === 'aac'))
  for (const [index, clip] of order.entries()) {
    const input = ['-ss', String(seconds * index + 0.5), '-i', file]
    const rgb = ffmpeg(
      ...input,
      '-frames:v',
      '1',
      '-vf',
      'scale=1:1',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      '-',
    )
    const primary = clip === red ? 0 : 2
    assert.ok(rgb[primary] > 170 && rgb[2 - primary] < 90, 'Wrong picture in ' + basename(file))
    const pcm = ffmpeg(...input, '-t', '0.2', '-ac', '1', '-ar', '8000', '-f', 's16le', '-')
    let cycles = 0
    for (let i = 2; i < pcm.length; i += 2)
      if (pcm.readInt16LE(i - 2) <= 0 && pcm.readInt16LE(i) > 0) cycles++
    assert.ok(Math.abs(cycles - (clip === red ? 88 : 176)) < 10, 'Wrong audio in ' + basename(file))
  }
}

let app
try {
  source(red, 'red', 440)
  source(blue, 'blue', 880)
  await writeFile(first, 'previous export')
  app = await electron.launch({
    executablePath,
    args: [
      '--disable-gpu',
      '--user-data-dir=' + join(dir, 'profile'),
      ...(executablePath ? [] : [resolve('.')]),
    ],
    timeout: 30000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await app.evaluate(
    ({ BrowserWindow, dialog }, { inputs, outputs }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.webContents.setBackgroundThrottling(false)
      win.setContentSize(1060, 700)
      win.hide()
      dialog.showOpenDialog = async () => ({ filePaths: inputs })
      dialog.showSaveDialog = async () => ({ filePath: outputs.shift() })
      dialog.showMessageBox = async () => ({ response: 0 })
      dialog.showMessageBoxSync = () => 1
    },
    { inputs: [red, blue], outputs: [first, second] },
  )

  // A hidden Chromium window may throttle animation frames to one per second.
  // Activate native buttons by keyboard so cancellation doesn't wait on layout frames.
  const activate = (name) =>
    page.getByRole('button', { name, exact: true, disabled: false }).first().press('Enter')
  const row = (file) => page.locator('.export-queue [data-queue-id]').filter({ hasText: basename(file) })
  const action = (file, name) =>
    row(file).getByRole('button', { name, exact: true, disabled: false }).press('Enter')
  async function status(file, expected) {
    await page.locator('.export-queue').waitFor()
    try {
      await page.waitForFunction(
        ({ name, expected }) => {
          const item = [...document.querySelectorAll('[data-queue-id]')].find((el) =>
            el.textContent.includes(name),
          )
          if (
            item?.dataset.status === 'failed' ||
            (expected === 'cancelled' && item?.dataset.status === 'done')
          )
            throw Error(item.textContent)
          return item?.dataset.status === expected
        },
        { name: basename(file), expected },
        { timeout: 120000, polling: 50 },
      )
    } catch (error) {
      const states = await page.evaluate(async () =>
        (await window.cutflow.exportQueue()).map(({ status, progress, error }) => ({
          status,
          progress,
          error,
        })),
      )
      console.error('Expected', basename(file), expected, 'queue state', states)
      throw error
    }
  }
  const order = (...files) =>
    page.waitForFunction(
      (names) =>
        [...document.querySelectorAll('.clip > span')].map((el) => el.textContent).join('|') ===
        names.join('|'),
      files.map((file) => basename(file)),
      { polling: 50 },
    )
  async function enqueue() {
    await activate('导出')
    await page.getByLabel('画面尺寸').selectOption('720')
    await activate('加入后台队列')
    await page.locator('dialog').waitFor({ state: 'detached' })
    await activate('导出队列')
  }

  await activate('导出队列')
  await page.getByText('暂无导出任务').waitFor()
  await activate('继续剪辑')
  await activate('导入素材')
  await order(red, blue)
  await enqueue()
  await row(first).locator('progress').waitFor()
  assert.match(await page.locator('.queue-button').textContent(), /\d+%/)
  await action(first, '取消导出')
  await status(first, 'cancelled')
  assert.equal(await readFile(first, 'utf8'), 'previous export')

  // Editing between cancellation and retry must not rewrite the queued snapshot.
  await activate('继续剪辑')
  const clip = await page.locator('.clip').first().boundingBox()
  await page.mouse.click(clip.x + clip.width / 2, clip.y + clip.height / 2)
  await activate('所选片段后移一位')
  await order(blue, red)
  await activate('导出队列')
  await action(first, '重试')
  await row(first).locator('progress').waitFor()
  await activate('继续剪辑')
  await enqueue()
  await row(second).waitFor()
  assert.equal(await page.locator('.export-queue [data-queue-id]').count(), 2)
  assert.equal(await row(first).getAttribute('data-status'), 'running')
  assert.equal(await row(second).getAttribute('data-status'), 'waiting')
  await action(second, '取消导出')
  await status(second, 'cancelled')
  await action(second, '重试')
  await row(second).getByRole('button', { name: '取消导出' }).waitFor()
  // Changing the live timeline while both jobs are queued must not alter either export.
  await activate('继续剪辑')
  await activate('撤销 ⌘/Ctrl Z')
  await order(red, blue)
  await activate('导出队列')
  await status(first, 'done')
  await status(second, 'done')
  await action(first, '移除记录')
  await row(first).waitFor({ state: 'detached' })
  assert.equal(await row(second).count(), 1)
  await activate('清除已结束')
  await page.getByText('暂无导出任务').waitFor()
  // Decode both files after history cleanup to check that only the records were removed.
  verify(first, [red, blue])
  verify(second, [blue, red])
  assert.deepEqual(errors, [])
  console.log(
    'Desktop queue cancellation, retry, independent edit snapshots and retained MP4 video/audio passed',
  )
} finally {
  if (app) {
    const closed = app.waitForEvent('close', { timeout: 15000 })
    await app
      .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((win) => win.destroy()))
      .catch(() => {})
    await closed
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
