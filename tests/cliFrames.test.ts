import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { blank } from '../src/core/document'
import { compile } from '../src/core/timeline'
import { graphicCues, graphicStyles, subtitleStyles } from '../src/core/graphics'
import type { Timeline, Operation } from '../src/core/types'
import { cliFrames } from '../src/cli/frames'
import { binary, probe, render } from '../src/desktop/media'

const size = { width: 320, height: 180 }
const signal = () => AbortSignal.timeout(30000)
const empty = (): Timeline => ({ clips: [], music: [], captions: [], sourceDuration: 2, duration: 2 })
function graphic(style: string, start: number, end: number): Operation {
  return {
    id: style,
    kind: 'effect',
    status: 'applied',
    effect: Object.hasOwn(subtitleStyles, style) ? 'subtitle' : 'graphic',
    text: 'Cutflow\n画面标注',
    params: { style },
    start,
    end,
  }
}
function verifyPng(value: string, width: number, height: number) {
  const prefix = 'data:image/png;base64,'
  assert(value.startsWith(prefix))
  const bytes = Buffer.from(value.slice(prefix.length), 'base64')
  assert.equal(bytes.readUint32BE(0), 0x89504e47)
  assert.equal(bytes.readUint32BE(16), width)
  assert.equal(bytes.readUint32BE(20), height)
  assert.equal(bytes[25], 6)
}

test('headless caption frames support CJK, repeated lines, reserved object keys and emphasis poses', async () => {
  const t = empty()
  t.captions = ['口', '日', '口', '第一行\nSecond line'].map((text, i) => ({
    text,
    id: i === 0 ? '__proto__' : String(i),
    start: i / 2,
    end: (i + 1) / 2,
    emphasis: i === 3,
  }))
  const frames = await cliFrames(t, size, signal())
  assert.equal(Object.keys(frames).length, 13)
  assert.equal(frames.__proto__, frames[2])
  if (process.platform === 'darwin') assert.notEqual(frames[1], frames[2], 'Chinese glyphs must be distinct')
  for (let n = 0; n < 9; n++) verifyPng(frames['3@' + n], size.width, size.height)
  assert.notEqual(frames['3@0'], frames[3])
})

test('headless graphically animated subtitles and templates use the desktop sparse clock', async () => {
  const styles = [...Object.keys(graphicStyles), ...Object.keys(subtitleStyles)]
  const t = { ...empty(), effects: styles.map((s, i) => graphic(s, i / 30, (i + 1) / 30)) }
  const frames = await cliFrames(t, { width: 180, height: 320 }, signal())
  assert.equal(Object.keys(frames).length, styles.length)
  for (const cue of graphicCues(t)) verifyPng(frames[cue.id], 180, 320)
  assert.deepEqual(await cliFrames(empty(), size, signal()), {})
  await assert.rejects(cliFrames(t, size, AbortSignal.abort()), /abort/i)
})

test('FFmpeg burns two lines and title graphics into the expected frames without leakage', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-cli-caption-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const source = join(dir, 'blank.mp4'),
    dest = join(dir, 'out.mp4')
  const ff = (...args: string[]) =>
    execFileSync(binary('ffmpeg'), ['-nostdin', '-v', 'error', ...args], { maxBuffer: 4 * 1024 ** 2 })
  ff('-f', 'lavfi', '-i', 'color=black:s=320x180:r=30:d=1', '-c:v', 'libx264', source)
  const asset = await probe(source)
  const project = blank()
  project.assets = [asset]
  project.sequence = [asset.id]
  project.operations = [
    { id: 'sub', kind: 'caption', start: 0.1, end: 0.4, text: 'Hello\n你好 World', status: 'applied' },
    graphic('title', 0.6, 0.9),
  ]
  const timeline = compile(project)
  const images = await cliFrames(timeline, size, signal())
  await render(project, timeline, dest, size, images, () => {}, signal())
  const gray = ff('-i', dest, '-pix_fmt', 'gray', '-f', 'rawvideo', '-')
  const rows = (n: number, y = 0, to = size.height) =>
    gray.subarray((n * size.height + y) * size.width, (n * size.height + to) * size.width)
  for (const n of [0, 14, 29]) assert(rows(n).every((c) => c < 64))
  assert(rows(5, 135, 150).some((c) => c > 140))
  assert(rows(5, 151, 167).some((c) => c > 140))
  assert(rows(22, 60, 120).some((c) => c > 140))
})
