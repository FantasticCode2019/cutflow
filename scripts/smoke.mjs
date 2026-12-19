import { _electron as electron } from 'playwright-core'
import { mkdtemp, stat, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
const dir = await mkdtemp(join(tmpdir(), 'cutflow-test-'))
console.log('Smoke output', dir)
const executablePath = process.env.CUTFLOW_APP
const long = join(dir, 'long.mp4')
execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', [
  '-v',
  'error',
  '-stream_loop',
  '79',
  '-i',
  'samples/veo_sea.mp4',
  '-t',
  '600',
  '-c',
  'copy',
  '-movflags',
  '+faststart',
  long,
])
const app = await electron.launch({
  executablePath,
  args: ['--user-data-dir=' + dir, ...(executablePath ? [] : [resolve('.')])],
  timeout: 18000,
})
const errors = []
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(7500)
  page.on('pageerror', (err) => {
    errors.push(err.message)
    console.error(err.message)
  })
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error(msg.text())
  })
  await app.evaluate(({ dialog, BrowserWindow }, dir) => {
    const preview = BrowserWindow.getAllWindows()[0]
    preview.setContentSize(1400, 850)
    preview.webContents.on('will-prevent-unload', (e) => e.preventDefault())
    dialog.showMessageBoxSync = () => 1
    dialog.showSaveDialog = async (_w, { defaultPath }) => ({
      filePath: dir + (defaultPath.endsWith('.mp4') ? '/output.mp4' : '/test.cutflow'),
    })
    dialog.showOpenDialog = async (_w, { filters }) => ({
      filePaths: [filters[0].extensions.includes('cutflow') ? dir + '/test.cutflow' : dir + '/long.mp4'],
    })
  }, dir)
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const byTitle = (name) => page.getByTitle(name, { exact: true }).first().click()
  const shot = (name) => page.screenshot({ path: join(dir, name + '.png'), scale: 'css' })
  const waitVideo = () =>
    page.waitForFunction(() =>
      [...document.querySelectorAll('video')].some(
        (v) => v.style.visibility === 'visible' && v.readyState >= 2 && v.videoWidth,
      ),
    )
  const tasks = page.locator('.task')
  await page.waitForSelector('.preview')
  await shot('blank')
  await click('试用示例工程')
  await waitVideo()
  await page.waitForFunction(() => document.querySelectorAll('.clip canvas').length === 4)
  const initialSrc = await page.evaluate(
    () => [...document.querySelectorAll('video')].find((v) => v.style.visibility === 'visible').src,
  )
  console.log('Demo tasks:', await tasks.count())
  await shot('demo')
  await click('播放 Space')
  await page.waitForTimeout(600)
  await click('暂停 Space')
  console.log('Time after playback', await page.locator('.times').innerText())
  const ruler = await page.locator('.ruler').boundingBox()
  await page.mouse.click(ruler.x + ruler.width * 0.265, ruler.y + 15)
  await click('播放 Space')
  await page.waitForTimeout(1300)
  await click('暂停 Space')
  const visibleSrc = await page.evaluate(
    () => [...document.querySelectorAll('video')].find((v) => v.style.visibility === 'visible').src,
  )
  assert.ok(visibleSrc.startsWith('cutmedia://'))
  assert.notEqual(visibleSrc, initialSrc)
  console.log('After first cut', await page.locator('.times').innerText())
  await byTitle('在播放头处分割 S')
  assert.equal(await tasks.count(), 6)
  await byTitle('撤销 ⌘/Ctrl Z')
  assert.equal(await tasks.count(), 5)
  await click('原片')
  assert.equal(await page.locator('.clip').count(), 4)
  await click('成片')
  const input = page.locator('.composer textarea')
  await input.fill('删除第 1 秒到第 2 秒，然后把这段放慢到 0.8 倍速')
  await input.press('Enter')
  await click('暂停')
  assert.equal(await page.locator('.pending').count(), 2)
  await click('继续')
  await click('确认并继续')
  await page.waitForFunction(() => document.querySelectorAll('.task.applied').length === 7)
  await page.locator('.cut-point').last().click()
  await click('恢复这段')
  assert.equal(await page.locator('.task.disabled').count(), 1)
  await byTitle('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程').waitFor()
  const doc = JSON.parse(await readFile(join(dir, 'test.cutflow'), 'utf8'))
  assert.equal(doc.operations.length, 7)
  assert.equal(doc.assets[0].poster, undefined)
  await byTitle('新建工程')
  const importStart = Date.now()
  await click('导入素材')
  await waitVideo()
  await page.waitForFunction(() =>
    [...document.querySelectorAll('video')].some(
      (v) => v.style.visibility === 'visible' && v.duration > 599 && v.readyState >= 2,
    ),
  )
  console.log('10 min H.264 import to first frame (ms)', Date.now() - importStart)
  await click('播放 Space')
  await page.waitForTimeout(4000)
  await click('暂停 Space')
  const stats = await page.evaluate(() => {
    const v = [...document.querySelectorAll('video')].find((v) => v.style.visibility === 'visible')
    const { totalVideoFrames, droppedVideoFrames } = v.getVideoPlaybackQuality()
    return { duration: v.duration, currentTime: v.currentTime, totalVideoFrames, droppedVideoFrames }
  })
  console.log('Long file playback', stats)
  assert.ok(stats.duration > 599 && stats.currentTime > 3)
  const timings = []
  for (let i = 1; i <= 12; i++) {
    const start = Date.now()
    const pos = ((i * 17) % 29) / 29
    await page.mouse.click(ruler.x + ruler.width * pos, ruler.y + 15)
    await page.waitForFunction(
      (pos) =>
        [...document.querySelectorAll('video')].some(
          (v) =>
            v.style.visibility === 'visible' && !v.seeking && Math.abs(v.currentTime - v.duration * pos) < 1,
        ),
      pos,
    )
    timings.push(Date.now() - start)
  }
  console.log('12 seek latencies incl. automation (ms)', timings)
  const strip = await page.locator('.clip').first().boundingBox()
  await page.mouse.move(strip.x + 8, strip.y + 20)
  await page.mouse.down()
  await page.mouse.move(strip.x + 90, strip.y + 20, { steps: 5 })
  await page.mouse.up()
  await byTitle('删除所选区域或片段 ⌫')
  assert.equal(await page.locator('.cut-point').count(), 1)
  await byTitle('撤销 ⌘/Ctrl Z')
  assert.equal(await page.locator('.cut-point').count(), 0)
  await page.getByRole('button', { name: '保存工程 ⌘/Ctrl S' }).waitFor()
  page.once('dialog', (d) => d.accept())
  await byTitle('打开工程 ⌘/Ctrl O')
  await page.waitForFunction(() => document.querySelectorAll('.task').length === 7)
  await waitVideo()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1060, 700))
  await page.waitForTimeout(300)
  await shot('compact')
  await click('导出')
  await page.getByLabel('画面尺寸').selectOption('720')
  await click('选择位置并导出')
  await page.getByText(/已导出至/).waitFor({ timeout: 90000 })
  const output = join(dir, 'output.mp4')
  assert.ok((await stat(output)).size > 5000)
  console.log(
    execFileSync(
      process.env.CUTFLOW_FFPROBE || 'ffprobe',
      ['-v', 'error', '-show_entries', 'stream=codec_name,width,height,duration', output],
      { encoding: 'utf8' },
    ),
  )
  assert.deepEqual(errors, [])
  console.log('Desktop smoke passed')
} catch (err) {
  const page = app.windows()[0]
  if (page) {
    console.error((await page.locator('body').innerText()).slice(-900))
    await page.screenshot({ path: join(dir, 'error.png') })
  }
  throw err
} finally {
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
}
