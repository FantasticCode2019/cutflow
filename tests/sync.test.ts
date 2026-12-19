import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { binary, probe } from '../src/desktop/media'
import { alignCamera } from '../src/desktop/sync'

const speech = 'samples/ai_talk_en.mp4'
const ff = (...args: string[]) => execFileSync(binary('ffmpeg'), ['-nostdin', '-v', 'error', ...args])
const signal = () => AbortSignal.timeout(10_000)
async function recording(t: TestContext, name: string, input: string[], duration = 12) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow 对齐-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const out = join(dir, name + '.mp4')
  ff(
    '-f',
    'lavfi',
    '-i',
    'color=black:s=96x64:r=10',
    ...input,
    '-map',
    '0:v:0',
    '-map',
    '1:a:0',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    '-ar',
    '44100',
    '-t',
    String(duration),
    out,
  )
  return probe(out)
}

test('camera sync finds positive and negative offsets through re-encoding, gain changes and polarity inversion', async (t) => {
  const main = await probe(speech)
  const other = await recording(t, '先开机', [
    '-i',
    speech,
    '-af',
    'adelay=1375:all=1,volume=-0.4,lowpass=f=2600',
  ])
  const ahead = await alignCamera(main, other, signal())
  assert.ok(Math.abs(ahead - 1.375) < 0.012, String(ahead))
  const reverse = await alignCamera(other, main, signal())
  assert.ok(Math.abs(reverse + 1.375) < 0.012, String(reverse))
  const later = await recording(t, '晚开机', [
    '-i',
    speech,
    '-af',
    'atrim=start=2.437,asetpts=PTS-STARTPTS,volume=0.2',
  ])
  const behind = await alignCamera(main, later, signal())
  assert.ok(Math.abs(behind + 2.437) < 0.012, String(behind))
})

test('camera sync rejects missing, silent, too short, unrelated and ambiguous repeated audio', async (t) => {
  const main = await probe(speech)
  await assert.rejects(alignCamera(main, { ...main, hasAudio: false }, signal()), /原声/)
  const silent = await recording(t, '静音', ['-f', 'lavfi', '-i', 'anullsrc=r=48000'], 4)
  await assert.rejects(alignCamera(main, silent, signal()), /静音/)
  const short = await recording(t, '过短', ['-i', speech], 1.5)
  await assert.rejects(alignCamera(main, short, signal()), /2 秒/)
  await assert.rejects(alignCamera(main, await probe('samples/veo_rain.mp4'), signal()), /共同原声/)
  const tone = await recording(t, '单音', ['-f', 'lavfi', '-i', 'sine=f=400'], 4)
  await assert.rejects(alignCamera(tone, tone, signal()), /可靠/)
  const loop = await recording(
    t,
    '节拍',
    ['-f', 'lavfi', '-i', "aevalsrc='sin(880*PI*t)*if(lt(mod(t,0.5),0.2),0.3,0)':s=48000"],
    8,
  )
  await assert.rejects(alignCamera(loop, loop, signal()), /可靠/)
})

test('camera sync bounds starting offset and propagates cancellation before or during decode', async (t) => {
  const main = await probe(speech)
  const far = await recording(t, '迟到', ['-i', speech, '-af', 'adelay=22500:all=1'], 36)
  await assert.rejects(alignCamera(main, far, signal()), /可靠/)
  await assert.rejects(alignCamera(main, far, AbortSignal.abort()), { name: 'AbortError' })
  const c = new AbortController()
  const pending = alignCamera(main, far, c.signal)
  c.abort()
  await assert.rejects(pending, { name: 'AbortError' })
})
