import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { GifFrames, gifFrameAt } from '../src/ui/gifFrames'

test('GIF preview follows variable frame times, split offsets and exact loop boundaries', () => {
  const starts = [0, 0.03, 0.2, 0.22]
  const frame = (t: number, loop = true) => gifFrameAt(starts, 0.3, t, loop)
  assert.deepEqual(
    [0, 0.029, 0.03, 0.199, 0.2, 0.22, 0.299].map((t) => frame(t)),
    [0, 0, 1, 1, 2, 3, 3],
  )
  assert.equal(frame(0.3), 0)
  assert.equal(frame(0.3, false), 3)
  assert.equal(frame(11.2 - 11 + 0.7), 0)
  assert.equal(frame(3600 + 0.03), 1)
  assert.equal(gifFrameAt([0], 0.1, 80, true), 0)
})

function decoder() {
  const reads: number[] = []
  const closed: number[] = []
  let release: (() => void) | undefined
  const source = {
    decode: async ({ frameIndex = 0 } = {}) => {
      reads.push(frameIndex)
      await new Promise<void>((done) => {
        release = done
      })
      return {
        complete: true,
        image: {
          close() {
            closed.push(frameIndex)
          },
        } as VideoFrame,
      }
    },
    close: () => closed.push(-1),
  }
  return {
    reads,
    closed,
    source,
    send: async () => {
      release!()
      await setImmediate()
    },
  }
}

test('two GIF layers share one pending decode and one bounded frame cache while scrubbing', async () => {
  const d = decoder()
  const frames = new GifFrames(async () => d.source, 2)
  const output: string[] = []
  const a = frames.subscribe(
    (_, i) => output.push('A' + i),
    () => output.push('error'),
  )
  const b = frames.subscribe(
    (_, i) => output.push('B' + i),
    () => output.push('error'),
  )
  a.seek(0)
  b.seek(0)
  await setImmediate()
  await d.send()
  assert.deepEqual(output, ['A0', 'B0'])
  assert.deepEqual(d.reads, [0])
  a.seek(1)
  a.seek(2)
  a.seek(3)
  b.seek(3)
  await d.send()
  assert.deepEqual(output, ['A0', 'B0'])
  assert.deepEqual(d.reads, [0, 1, 3])
  await d.send()
  assert.deepEqual(output, ['A0', 'B0', 'A3', 'B3'])
  assert.deepEqual(d.closed, [0])
  b.seek(1)
  b.seek(1)
  assert.deepEqual(output, ['A0', 'B0', 'A3', 'B3', 'B1'])
  a.seek(4)
  a.remove()
  await d.send()
  assert.deepEqual(output, ['A0', 'B0', 'A3', 'B3', 'B1'])
  assert.deepEqual(d.closed, [0, 3])
  frames.close()
  assert.deepEqual(d.closed, [0, 3, -1, 1, 4])
})

test('closing the GIF preview drops delayed source loads and pending frame decodes', async () => {
  for (const beforeOpen of [true, false]) {
    const d = decoder()
    const frames = new GifFrames(async () => d.source, 2)
    let events = 0
    const notify = () => {
      events++
    }
    const layer = frames.subscribe(notify, notify)
    layer.seek(2)
    if (!beforeOpen) await setImmediate()
    frames.close()
    if (beforeOpen) await setImmediate()
    else await d.send()
    assert.deepEqual(d.closed, beforeOpen ? [-1] : [-1, 2])
    assert.equal(events, 0)
  }
})
