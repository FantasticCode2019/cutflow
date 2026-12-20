import { _electron as electron } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { verifyLayers } from './layers.mjs'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-arrange-'))
const savePath = join(dir, '剪辑.cutflow')
const video = join(dir, '原片.mp4')
const picture = join(dir, '静帧.png')
const output = join(dir, '成片.mp4')
const errors = []
const executablePath = process.env.CUTFLOW_APP
const ffmpeg = (...args) =>
  execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', ['-v', 'error', '-nostdin', ...args])
let app
try {
  ffmpeg(
    '-f',
    'lavfi',
    '-i',
    'color=c=red:s=320x180:r=30:d=4',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=4',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    video,
  )
  ffmpeg('-f', 'lavfi', '-i', 'color=c=blue:s=320x180', '-frames:v', '1', picture)
  app = await electron.launch({
    executablePath,
    args: ['--user-data-dir=' + join(dir, 'profile'), ...(executablePath ? [] : [resolve('.')])],
    timeout: 30000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('dialog', (d) => d.accept())
  const chooseProject = (savePath) =>
    app.evaluate(
      ({ dialog }, files) => {
        dialog.showSaveDialog = async (_, options) => ({
          filePath: options.filters[0].extensions.includes('cutflow') ? files.savePath : files.output,
        })
        dialog.showMessageBox = async () => ({ response: 0 })
        dialog.showOpenDialog = async (_, { filters, properties }) => ({
          filePaths: properties.includes('openDirectory')
            ? [files.dir]
            : filters[0].extensions.includes('cutflow')
              ? [files.savePath]
              : [files.video, files.picture],
        })
      },
      { dir, savePath, video, picture, output },
    )
  await chooseProject(savePath)
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const order = (...labels) =>
    page.waitForFunction(
      (labels) =>
        [...document.querySelectorAll('.clip > span')].map((el) => el.textContent).join('|') ===
        labels.join('|'),
      labels,
    )
  const clips = page.locator('.clip')
  const sound = page.locator('.music-lane .cue')
  const undo = () => click('撤销 ⌘/Ctrl Z')
  const v = '原片.mp4',
    p = '静帧.png'
  await click('导入素材')
  await order(v, p)
  await click('图片')
  assert.equal(await page.locator('.asset').count(), 1)
  await clips.first().locator('[data-move]').hover()
  const last = await clips.last().boundingBox()
  await page.mouse.down()
  await page.mouse.move(last.x + last.width - 4, last.y + last.height / 2, { steps: 10 })
  await page.mouse.up()
  await order(p, v)
  await undo()
  await order(v, p)
  await page
    .locator('.asset > button')
    .first()
    .dragTo(clips.first(), { targetPosition: { x: 4, y: 15 } })
  await order(p, v, p)
  await undo()
  await order(v, p)
  await clips.first().click()
  await page.getByTitle('插入到播放头', { exact: false }).first().click()
  await order(v, p, v, p)
  await clips.nth(2).click()
  await click('分离音频')
  await sound.waitFor()
  await undo()
  await sound.waitFor({ state: 'detached' })
  await click('重做 ⌘/Ctrl ⇧ Z')
  await sound.waitFor()
  await clips.nth(2).click()
  await click('变速')
  await page.getByLabel('调整数值').press('End')
  await click('应用')
  await order(v, p, '4× · ' + v, p)
  assert.match(await sound.innerText(), /4×/)
  const [videoWidth, recordingWidth] = await Promise.all(
    [clips.nth(2), sound].map(async (el) => (await el.boundingBox()).width),
  )
  assert.ok(Math.abs(videoWidth - recordingWidth) < 2)
  await undo()
  await order(v, p, v, p)
  await clips.nth(2).click()
  await click('所选片段前移一位')
  await order(v, v, p, p)
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  const doc = JSON.parse(await readFile(savePath, 'utf8'))
  assert.equal(doc.version, 2)
  assert.equal(doc.assets.length, 3)
  assert.equal(doc.assets[2].recording, true)
  const audio = doc.operations.find((o) => o.detached)
  assert.ok(audio.mediaOffset > 1 && audio.mediaOffset < 3)
  assert.equal(audio.mediaOffset, doc.ranges[1].in)
  assert.equal(audio.start, doc.ranges[0].out)
  assert.equal(audio.end, 4)
  assert.equal(doc.ranges[2].out, 5)
  await click('新建工程')
  await order()
  await click('打开工程 ⌘/Ctrl O')
  await order(v, v, p, p)
  await sound.waitFor()
  await undo()
  await order(v, p, v, p)
  await click('重做 ⌘/Ctrl ⇧ Z')
  await order(v, v, p, p)
  await click('导出')
  await page.getByLabel('画面尺寸').selectOption('720')
  await click('选择位置并导出')
  await page.getByText(/已导出至/).waitFor({ timeout: 120000 })
  const rgb = ffmpeg(
    '-ss',
    '6',
    '-i',
    output,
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
  assert.ok(rgb[2] > 210 && rgb[0] < 30, 'Expected the imported blue still in the MP4')
  const samples = ffmpeg('-ss', '3.2', '-i', output, '-t', '0.2', '-ac', '1', '-f', 's16le', '-')
  assert.ok(
    new Int16Array(samples.buffer, samples.byteOffset, samples.length / 2).some((s) => s > 1000),
    'Expected the detached source in the MP4',
  )
  assert.deepEqual(errors, [])
  console.log('Desktop reordering, insert, images, detach, v2 recovery and rendered picture/audio passed')
  await verifyLayers({ app, page, savePath, output, click, ffmpeg, undo })
  await chooseProject(join(dir, '变速.cutflow'))
  // A retimed shot meets a second occurrence of the same file. Exercise the
  // real media elements so changing the visible video can't silence one side.
  await click('新建工程')
  await order()
  await click('导入素材')
  await order(v, p)
  await clips.last().click()
  await click('删除所选区域或片段 ⌫')
  await order(v)
  const asset = page.locator('.asset').filter({ hasText: v })
  await asset.hover()
  await asset.getByTitle('追加到时间线').click()
  await order(v, v)
  await clips.first().click()
  await click('变速')
  await page.getByLabel('调整数值').fill('2')
  await click('应用')
  await order('2× · ' + v, v)
  await click('效果')
  await page.getByLabel('转场样式').selectOption('fade')
  await click('应用效果')
  await page.waitForFunction(() => document.querySelector('.times')?.textContent.includes('05.60'))
  await page.evaluate(() => {
    window.takes = []
    window.Audio = class extends Audio {
      constructor(...args) {
        super(...args)
        window.takes.push(this)
      }
    }
  })
  const ruler = page.locator('.ruler')
  const seek = async (time) => {
    const { width } = await ruler.boundingBox()
    await ruler.click({ position: { x: (width * time) / 5.6, y: 8 }, modifiers: ['Alt'] })
  }
  for (const i of [0, 1]) {
    await clips.nth(i).click()
    await click('分离音频')
    await sound.nth(i).waitFor()
    await seek(1.8)
    await page.waitForFunction(() => {
      const live = window.takes.filter((a) => a.hasAttribute('src'))
      return live.length === 2 && live.every((a) => a.readyState >= 2 && !a.seeking)
    })
    const levels = await page.evaluate(() =>
      window.takes.filter((a) => a.hasAttribute('src')).map((a) => [a.playbackRate, a.volume, a.currentTime]),
    )
    assert.deepEqual(
      levels.map(([speed]) => speed),
      [2, 1],
    )
    assert.ok(
      levels.every(([, volume]) => Math.abs(volume - 0.5) < 0.05),
      JSON.stringify(levels),
    )
    assert.ok(
      Math.abs(levels[0][2] - 3.6) < 0.04 && Math.abs(levels[1][2] - 0.2) < 0.04,
      JSON.stringify(levels),
    )
  }
  assert.equal(await page.locator('.music-lane.detached').count(), 2)
  await seek(1.4)
  await click('播放 Space')
  await page.waitForFunction(() =>
    window.takes.some(
      (a) => a.hasAttribute('src') && !a.paused && a.currentTime > 0.65 && a.playbackRate === 1,
    ),
  )
  await click('暂停 Space')
  assert.ok(await page.evaluate(() => window.takes.every((a) => a.paused)))
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  await click('新建工程')
  await order()
  await click('打开工程 ⌘/Ctrl O')
  await sound.nth(1).waitFor()
  assert.match(await sound.first().innerText(), /2×/)
  console.log('Retimed one- and two-sided detached preview, real audio clocks, fade levels and reopen passed')
  assert.deepEqual(errors, [])
} finally {
  if (app) {
    const closed = app.waitForEvent('close', { timeout: 15000 })
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
    await closed
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
