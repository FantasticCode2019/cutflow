import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

// Reuse the red source, blue still and temporary profile from the arrangement flow.
export async function verifyLayers({ app, page, savePath, output, click, ffmpeg, undo }) {
  const block = page.locator('.layer-block')
  const input = (name) => page.getByLabel(name, { exact: true })
  async function set(name, value) {
    await input(name).fill(String(value))
    await input(name).press('Enter')
  }
  async function drag(handle, dx, dy, cancel = false) {
    const b = await handle.boundingBox()
    assert.ok(b)
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
    await page.mouse.down()
    await page.mouse.move(b.x + b.width / 2 + dx, b.y + b.height / 2 + dy, { steps: 10 })
    if (cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
  }
  await click('全部')
  const picture = page.locator('.asset').filter({ hasText: '静帧.png' })
  const video = page.locator('.asset').filter({ hasText: '原片.mp4' })
  await video.locator('button').first().click()
  const add = async (asset) => {
    await asset.hover()
    await asset.getByTitle('叠加到视频轨').click()
  }
  await add(picture)
  await page.waitForFunction(() => document.querySelector('.preview-layer img')?.naturalWidth > 0)
  await add(video)
  // A synchronous video layer on Apple Silicon can reuse the main picture.
  const waitForLayer = (track) =>
    page.waitForFunction((track) => {
      const row = document.querySelector('.preview-layer[data-track="' + track + '"]')
      if (row?.querySelector('canvas'))
        return Array.from(document.querySelectorAll('.screen > video')).some(
          (v) => v.style.visibility === 'visible' && v.readyState >= 2,
        )
      return row?.querySelector('video')?.readyState >= 2
    }, track)
  await waitForLayer(2)
  assert.equal(await block.count(), 2)
  const layer = page.locator('.preview-layer[data-track="2"]')
  assert.equal(await layer.locator('video').evaluate((el) => el.muted), true)
  assert.equal(await input('叠加轨道').inputValue(), '2')
  await input('叠加轨道').selectOption('1')
  await page.getByText(/在这段时间已有画面/).waitFor()
  assert.equal(await input('叠加轨道').inputValue(), '2')
  await drag(layer, 35, 22, true)
  assert.equal(await input('水平').inputValue(), '25')
  await drag(layer, 35, 22)
  assert.ok(Number(await input('水平').inputValue()) > 25)
  await undo()
  assert.equal(await input('水平').inputValue(), '25')
  await drag(page.locator('[data-handle="se"]'), 25, 10)
  assert.ok(Number(await input('缩放').inputValue()) > 42)
  await undo()
  await drag(page.locator('[data-handle="rotate"]'), 40, 20)
  assert.ok(Math.abs(Number(await input('旋转').inputValue())) > 3)
  await undo()
  await click('隐藏叠加画面')
  await layer.waitFor({ state: 'hidden' })
  await click('显示叠加画面')
  await layer.waitFor()
  await click('添加关键帧')
  const seek = input('叠加画面播放位置')
  const curve = (name) =>
    page.getByRole('group', { name: '关键帧缓动' }).getByRole('button', { name, exact: true })
  await curve('缓入').click()
  await seek.fill('0.5')
  await set('水平', 75)
  await set('缩放', 60)
  await set('旋转', 40)
  await set('不透明度', 85)
  assert.equal(await page.locator('.key-strip button').count(), 2)
  await click('上一个关键帧')
  assert.equal(await curve('缓入').getAttribute('aria-pressed'), 'true')
  await seek.fill('0.25')
  // Halfway in time is only a quarter of the movement with ease-in.
  for (const [label, value] of [
    ['水平', 37.5],
    ['缩放', 46.5],
    ['旋转', 10],
    ['不透明度', 96.25],
  ])
    assert.equal(Number(await input(label).inputValue()), value, label)
  assert.ok(Math.abs((await layer.evaluate((el) => Number(el.style.opacity))) - 0.9625) < 0.001)
  await drag(input('不透明度滑块'), -15, 0)
  assert.equal(await page.locator('.key-strip button').count(), 3)
  await undo()
  assert.equal(await page.locator('.key-strip button').count(), 2)
  assert.equal(await input('不透明度').inputValue(), '96.25')
  await click('上一个关键帧')
  await curve('保持').click()
  await seek.fill('0.25')
  assert.equal(await input('水平').inputValue(), '25')
  await click('上一个关键帧')
  await curve('缓入').click()
  await click('下一个关键帧')
  assert.equal(await input('不透明度').inputValue(), '85')
  await click('分割画面')
  assert.equal(await block.count(), 3)
  await undo()
  await block.filter({ hasText: '原片.mp4' }).click()
  await drag(block.filter({ hasText: '原片.mp4' }), 85, 0)
  assert.ok(Number(await input('开始').inputValue()) > 0)
  await undo()
  await input('叠加轨道').selectOption('3')
  await page.locator('.key-strip button').first().click()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1060, 700))
  await page.waitForFunction(() => window.innerWidth === 1060)
  const panel = page.locator('.layer-inspector')
  assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  if (process.env.CUTFLOW_LAYER_SHOT)
    await page.screenshot({ path: process.env.CUTFLOW_LAYER_SHOT, scale: 'css' })
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  const doc = JSON.parse(await readFile(savePath, 'utf8'))
  assert.equal(doc.version, 4)
  const top = doc.operations.find((o) => o.layer?.track === 3)
  assert.deepEqual(
    top.layer.keys.map((k) => k.x),
    [25, 75],
  )
  assert.ok(Math.abs(top.layer.keys[1].time - 2) < 0.2)
  assert.equal(top.layer.keys[0].easing, 'ease-in')
  assert.deepEqual(top.layer.keys[1], { time: 2, x: 75, y: 25, scale: 60, rotation: 40, opacity: 85 })
  assert.equal(top.layer.opacity, 100)
  await click('新建工程')
  await block.first().waitFor({ state: 'detached' })
  await click('打开工程 ⌘/Ctrl O')
  await block.nth(1).waitFor()
  await waitForLayer(3)
  await block.filter({ hasText: '原片.mp4' }).click()
  await seek.fill('0.25')
  assert.equal(await input('旋转').inputValue(), '10')
  await click('合成预览')
  await page.waitForFunction(() => document.querySelector('.proof video')?.readyState >= 2, null, {
    timeout: 90000,
  })
  const proof = await page.locator('.proof video').evaluate((v) => [v.videoWidth, v.videoHeight, v.duration])
  assert.deepEqual(proof.slice(0, 2), [640, 360])
  assert.ok(Math.abs(proof[2] - 14) < 0.1)
  await click('返回编辑')
  await click('导出')
  await page.getByLabel('画面尺寸').selectOption('720')
  await click('选择位置并导出')
  await page.getByText(/已导出至/).waitFor({ timeout: 120000 })
  function pixel(time) {
    return ffmpeg(
      '-ss',
      String(time),
      '-i',
      output,
      '-frames:v',
      '1',
      '-vf',
      'crop=12:12:954:174,scale=1:1',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      '-',
    )
  }
  const blue = pixel(0.2),
    blend = pixel(2.8)
  assert.ok(blue[2] > 210 && blue[0] < 30, 'Blue still is visible under the moving shot')
  assert.ok(blend[0] > 180 && blend[2] >= 20 && blend[2] < 80, 'Red shot blends over blue at its final key')
  console.log('Canvas gestures, layer dragging, v4 poses, easing, opacity undo and encoded pixels passed')
}
