import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultEncoding, validateEncoding, frameClock } from '../src/core/encoding'
import { appleVideoArgs, encodeMovie, InvalidMovie } from '../src/desktop/macEncoding'

test('VideoToolbox uses explicit codec, GOP and quality or Mbps, no implicit software fallback', () => {
  const e = validateEncoding({
    ...defaultEncoding,
    macHardware: true,
    codec: 'hevc',
    fps: 29.97,
    bitrate: 23.5,
  })
  assert.equal(e.macHardware, true)
  assert.throws(
    () => validateEncoding({ ...defaultEncoding, macHardware: 'true' as unknown as boolean }),
    /硬件/,
  )
  const hevc = appleVideoArgs(e, frameClock(e.fps))
  assert.deepEqual(hevc, [
    '-c:v',
    'hevc_videotoolbox',
    '-allow_sw',
    '0',
    '-tag:v',
    'hvc1',
    '-b:v',
    '23500k',
    '-g',
    '60',
    '-pix_fmt',
    'yuv420p',
    '-r',
    '30000/1001',
  ])
  const h264 = appleVideoArgs(defaultEncoding, frameClock(30))
  assert.ok(h264.includes('h264_videotoolbox') && h264.includes('-q:v') && !h264.includes('-b:v'))
})
test('unavailable hardware and a failed media check each retry once using software', async () => {
  for (const cause of [
    new Error('Cannot create compression session: -12908'),
    new Error("Unknown encoder 'hevc_videotoolbox'"),
    new InvalidMovie(),
  ]) {
    const attempts: string[] = []
    const result = await encodeMovie(true, new AbortController().signal, async (engine) => {
      attempts.push(engine)
      if (engine === 'videotoolbox') throw cause
    })
    assert.equal(result, 'software')
    assert.deepEqual(attempts, ['videotoolbox', 'software'])
  }
  for (const requested of [true, false]) {
    const attempts: string[] = []
    await encodeMovie(requested, new AbortController().signal, async (engine) => {
      attempts.push(engine)
    })
    assert.deepEqual(attempts, [requested ? 'videotoolbox' : 'software'])
  }
})
test('cancelled hardware exports, invalid filters and disk errors never retry', async () => {
  for (const message of ['No space left on device', 'No such filter', 'cancel']) {
    const controller = new AbortController()
    let count = 0
    await assert.rejects(
      encodeMovie(true, controller.signal, async () => {
        count++
        if (message === 'cancel') controller.abort()
        throw Error(message === 'cancel' ? 'videotoolbox failed' : message)
      }),
      message === 'cancel' ? { name: 'AbortError' } : { message },
    )
    assert.equal(count, 1)
  }
})

test('stalled hardware is stopped and closed before the software retry', async () => {
  const attempts: string[] = []
  const controller = new AbortController()
  const result = await encodeMovie(
    true,
    controller.signal,
    async (engine, signal, frame) => {
      attempts.push(engine)
      if (engine === 'videotoolbox') {
        frame(1)
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        )
        attempts.push('closed')
        signal.throwIfAborted()
      } else {
        assert.equal(signal.aborted, false)
      }
    },
    10,
  )
  assert.equal(result, 'software')
  assert.deepEqual(attempts, ['videotoolbox', 'closed', 'software'])
  assert.equal(controller.signal.aborted, false)
})
