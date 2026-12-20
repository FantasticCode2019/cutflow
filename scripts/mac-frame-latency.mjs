import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

// This function runs in the renderer. DOM input timestamps and video frame
// metadata share a time origin, so Playwright round trips aren't in the timings.
export function observePresentation(open) {
  const watch = (video, receive) => {
    let id
    const tick = (now, { mediaTime, presentedFrames, presentationTime, expectedDisplayTime }) => {
      if (
        video.style.visibility !== 'visible' ||
        receive({ mediaTime, presentedFrames, presentationTime, expectedDisplayTime, callbackTime: now })
      )
        id = video.requestVideoFrameCallback(tick)
    }
    id = video.requestVideoFrameCallback(tick)
    return () => video.cancelVideoFrameCallback(id)
  }
  open.addEventListener(
    'click',
    ({ timeStamp }) => {
      const stop = Array.from(document.querySelectorAll('.screen > video'), (video) =>
        watch(video, (frame) => {
          if (frame.presentationTime < timeStamp) return true
          window.firstPresentation = {
            inputTime: timeStamp,
            ...frame,
            ms: frame.expectedDisplayTime - timeStamp,
          }
          for (const cancel of stop) cancel()
        }),
      )
    },
    { capture: true, once: true },
  )

  window.beginScrub = ({ duration, tolerance }) => {
    const { left, width } = document.querySelector('.ruler').getBoundingClientRect()
    const surface = document.querySelector('.scrubber .content')
    const samples = []
    const trace = { samples, tolerance, unmatchedFrames: [] }
    const move = (e) => {
      if (!e.isTrusted || !(e.buttons & 1) || !e.altKey) return
      // Both fixtures have a 30 fps edit clock. Alt disables snapping.
      const target = Math.round((((e.clientX - left) * duration) / width) * 30) / 30
      samples.push({ inputTime: e.timeStamp, x: e.clientX, target })
    }
    surface.addEventListener('pointermove', move, true)
    const cancel = watch(window.streams()[0], (frame) => {
      // Targets are farther apart than two source frame intervals. Match
      // by decoded PTS, never by currentTime (which jumps before decoding).
      const input = samples.find(
        (s) =>
          !s.frame &&
          s.inputTime <= frame.presentationTime &&
          Math.abs(s.target - frame.mediaTime) <= tolerance,
      )
      if (input) {
        input.frame = frame
        input.ms = frame.expectedDisplayTime - input.inputTime
      } else trace.unmatchedFrames.push(frame)
      return true
    })
    window.scrubTrace = trace
    window.endScrub = () => {
      cancel()
      surface.removeEventListener('pointermove', move, true)
      return trace
    }
  }
}

export function summarizeScrub(trace) {
  const measured = trace.samples.filter((s) => s.frame).map((s) => s.ms)
  assert(measured.length && measured.every((ms) => Number.isFinite(ms) && ms >= 0), 'Missing frame timings')
  measured.sort((a, b) => a - b)
  const percentile = (p) => measured[Math.ceil(measured.length * p) - 1]
  return {
    ...trace,
    presented: measured.length,
    unmatchedInputs: trace.samples.length - measured.length,
    p50Ms: percentile(0.5),
    p95Ms: percentile(0.95),
  }
}

export async function measureScrub(page, ruler, duration, layers, quick, lastSeek) {
  const steps = quick ? 32 : 64
  const intervalMs = 50
  const start = Math.round(ruler.x + ruler.width * 0.75)
  // Return to the last random seek so the playback workload stays unchanged.
  const end = Math.round(ruler.x + (ruler.width * lastSeek) / duration)
  const y = ruler.y + 8
  const tolerance = (layers ? 2 : 1) / 30 + 0.001 // VFR or CFR, in seconds
  assert((lastSeek + 2 * tolerance * steps) / duration < 0.75)
  await page.mouse.move(start, y)
  await page.mouse.down()
  try {
    await page.evaluate((args) => window.beginScrub(args), { duration, tolerance })
    // Keep the button held. Do not wait for a seek or a frame between moves.
    for (let i = 1; i <= steps; i++) {
      await delay(intervalMs)
      await page.mouse.move(Math.round(start + ((end - start) * i) / steps), y)
    }
  } finally {
    await page.mouse.up()
  }
  await page.waitForFunction(
    (args) => window.settled(args) && !!window.scrubTrace.samples.at(-1)?.frame,
    { target: lastSeek, n: layers + 1 },
    { timeout: 7000 },
  )
  const trace = await page.evaluate(() => window.endScrub())
  assert.equal(trace.samples.at(-1).x, end)
  return summarizeScrub({ steps, intervalMs, ...trace })
}
