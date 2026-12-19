import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { blank, checkProject } from '../src/core/document.ts'
import { newLayer } from '../src/core/layerEditing.ts'
import { frameSize } from '../src/core/bridge.ts'
import { binary, probe, render } from '../src/desktop/media.ts'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-stress-'))
const apple = process.platform === 'darwin' && process.arch === 'arm64'
const full = process.argv.includes('--full')
const run = (...args) => execFileSync(binary('ffmpeg'), ['-v', 'error', '-xerror', '-nostdin', ...args])
try {
  const src = join(dir, 'long.mp4')
  // Seek into the end of a ten-minute track, keeping test disk usage small.
  run('-stream_loop', '-1', '-i', 'samples/ai_talk_en.mp4', '-t', '600', '-c', 'copy', src)
  const video = await probe(src),
    insert = await probe('samples/veo_sea.mp4')
  const seconds = full ? 4 : 1
  const p = {
    ...blank(),
    assets: [video, insert],
    sequence: [video.id],
    ranges: [{ in: 587, out: 587 + seconds }],
  }
  for (let i = 0; i < 4; i++) {
    const layer = newLayer(checkProject(p), insert, 0, seconds)
    Object.assign(layer.layer, { scale: 30, x: i % 2 ? 78 : 22, y: i < 2 ? 22 : 78 })
    layer.mediaOffset = i * 0.45
    p.operations.push(layer)
  }
  const timeline = checkProject(p)
  assert.equal(timeline.overlays.length, 4)
  const size = frameSize(p, full ? 2160 : 720)
  const measurements = []
  for (const codec of ['h264', 'hevc'])
    for (const hardware of apple ? [false, true] : [false]) {
      const encoding = { codec, quality: 'high', fps: 29.97, macHardware: hardware, bitrate: full ? 30 : 5 }
      const out = join(dir, codec + '-' + hardware + '.mp4')
      const start = performance.now()
      let progress = 0
      const encoder = await render(
        p,
        timeline,
        out,
        size,
        {},
        (value) => {
          assert.ok(value >= progress && value <= 1)
          progress = value
        },
        AbortSignal.timeout(180000),
        { encoding },
      )
      const ms = Math.round(performance.now() - start)
      assert.equal(progress, 1)
      if (!hardware) assert.equal(encoder, 'software')
      run('-i', out, '-map', '0:v:0', '-map', '0:a:0', '-f', 'null', '-')
      const {
        streams: [v, a],
      } = JSON.parse(
        execFileSync(binary('ffprobe'), ['-v', 'error', '-of', 'json', '-show_streams', out], {
          encoding: 'utf8',
        }),
      )
      assert.equal(v.codec_name, codec)
      assert.equal(v.avg_frame_rate, '30000/1001')
      assert.equal(Number(v.nb_frames), seconds * 30)
      assert.equal(v.width, size.width)
      assert.equal(v.height, size.height)
      assert.equal(a.codec_name, 'aac')
      assert.ok(Math.abs(Number(a.duration) - Number(v.duration)) < 0.04)
      measurements.push({
        codec,
        hardware,
        encoder,
        ms,
        bytes: (await stat(out)).size,
        frames: v.nb_frames,
        audio: a.duration,
        video: v.duration,
      })
    }
  console.log(size)
  console.table(measurements)
} finally {
  await rm(dir, { recursive: true, force: true, maxRetries: 4 })
}
