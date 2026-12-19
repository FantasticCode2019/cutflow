import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultEncoding } from '../src/core/encoding'
import { InvalidMovie, resolveOutput, verifyTracks } from '../src/desktop/media/output'

const size = { width: 1280, height: 720 }
const timeline = {
  duration: 2,
  clips: [
    {
      assetId: 'a',
      in: 0,
      out: 2,
      sourceStart: 0,
      sourceEnd: 2,
      start: 0,
      end: 2,
      speed: 1,
      volume: 1,
      zoom: 1,
      opIds: [],
    },
  ],
}
const encoding = { ...defaultEncoding, codec: 'hevc' as const, fps: 29.97, macHardware: true }
const video = {
  ...size,
  codec_type: 'video',
  codec_name: 'hevc',
  avg_frame_rate: '30000/1001',
  nb_frames: '60',
}
const audio = { codec_type: 'audio', codec_name: 'aac', duration: '2' }

test('both encoder paths must satisfy the requested tracks including fractional rate and duration', () => {
  const output = resolveOutput(timeline, size, { encoding })
  assert.equal(output.clock.rate, '30000/1001')
  assert.equal(output.expectedFrames, 60)
  verifyTracks([video, audio], output)
  for (const streams of [
    [video],
    [audio],
    [video, { ...audio, codec_name: 'alac' }],
    [video, { ...audio, duration: '1.89' }],
    [video, { ...audio, duration: 'N/A' }],
    ...[
      { codec_name: 'h264' },
      { width: 1920 },
      { height: 1080 },
      { avg_frame_rate: '30/1' },
      { nb_frames: '59' },
    ].map((change) => [{ ...video, ...change }, audio]),
  ])
    assert.throws(() => verifyTracks(streams, output), InvalidMovie)
})

test('range previews use their own frame clock and lossless intermediate audio', () => {
  const preview = { scale: 1, intermediate: true, window: { fromFrame: 12, toFrame: 27 } }
  const output = resolveOutput(timeline, size, { encoding, preview })
  assert.deepEqual(output.encoding, defaultEncoding)
  assert.equal(output.duration, 0.5)
  assert.equal(output.expectedFrames, 15)
  const sample = { ...video, codec_name: 'h264', avg_frame_rate: '30/1', nb_frames: '15' }
  const sound = { ...audio, codec_name: 'alac', duration: '0.5' }
  verifyTracks([sample, sound], output)
  assert.throws(() => verifyTracks([sample, { ...sound, duration: '0.501' }], output), InvalidMovie)
  assert.throws(() => verifyTracks([sample, { ...sound, codec_name: 'aac' }], output), InvalidMovie)
  assert.deepEqual(resolveOutput(timeline, size, { preview: { scale: 1, intermediate: true } }).window, {
    fromFrame: 0,
    toFrame: 60,
  })
})

test('invalid dimensions, empty timelines and invalid proof ranges fail before any media I/O', () => {
  assert.throws(() => resolveOutput(timeline, { ...size, width: 3 }, {}), /偶数/)
  assert.throws(() => resolveOutput(timeline, { ...size, height: 14 }, { encoding }), /HEVC/)
  assert.throws(() => resolveOutput({ ...timeline, clips: [] }, size, {}), /没有可导出/)
  assert.throws(() => resolveOutput({ ...timeline, duration: 0.001 }, size, {}), /不足一帧/)
  for (const [fromFrame, toFrame] of [
    [-1, 30],
    [0.5, 3],
    [0, 61],
    [4, 4],
    [9, 2],
  ]) {
    assert.throws(
      () => resolveOutput(timeline, size, { preview: { scale: 1, window: { fromFrame, toFrame } } }),
      /预览帧范围/,
    )
  }
})
