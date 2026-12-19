import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { blank, checkProject } from '../src/core/document'
import type { Project } from '../src/core/types'
import { creative } from '../src/cli/creative'
import { binary, probe } from '../src/desktop/media'
import { mediaFingerprint } from '../src/desktop/projectMedia'

const signal = new AbortController().signal
const quiet = () => {}
function fixture(): Project {
  return {
    ...blank(),
    assets: [
      {
        id: 'a',
        path: 'private.mp4',
        url: '',
        name: 'private.mp4',
        duration: 4,
        width: 320,
        height: 180,
        fps: 30,
        kind: 'video',
        hasAudio: false,
      },
    ],
    sequence: ['a'],
  }
}
function mock(t: TestContext, outputs: unknown[] = []) {
  const saved = { ...process.env }
  t.after(() => {
    process.env = saved
  })
  process.env.CUTFLOW_LLM_MODEL = 'test'
  process.env.CUTFLOW_LLM_URL = 'https://fixture.invalid/v1'
  delete process.env.CUTFLOW_LLM_KEY
  const sent: string[] = []
  t.mock.method(globalThis, 'fetch', (_: unknown, init: RequestInit) => {
    sent.push(String(init.body))
    return Response.json({ choices: [{ message: { content: JSON.stringify(outputs.shift()) } }] })
  })
  return sent
}
async function media(t: TestContext, file: string, args: string[]) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-cli-creative-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, file)
  execFileSync(binary('ffmpeg'), ['-nostdin', '-v', 'error', ...args, path])
  const a = await probe(path)
  a.fingerprint = await mediaFingerprint(path)
  return a
}
function params(r: { result: unknown }) {
  return (r.result as { params: Record<string, unknown> }).params
}
test('creative CLI blocks remote analysis, rejects unexpected fields and respects locks and cancellation', async (t) => {
  const sent = mock(t)
  const p = fixture()
  for (const task of ['scenes', 'search', 'montage', 'animation']) {
    const data =
      task === 'scenes'
        ? { assetId: '@1' }
        : task === 'search'
          ? { assetId: '@1', query: '设置' }
          : task === 'animation'
            ? { script: '文本' }
            : { assetId: '@1', prompt: '片段' }
    await assert.rejects(creative(p, task, data, signal, false, quiet), { code: 'REMOTE_DENIED', exit: 4 })
  }
  const data = { assetId: '@1', ranges: [{ start: 1, end: 2 }] }
  await assert.rejects(
    creative(p, 'montage', { ...data, prompt: '禁止混用' }, signal, true, quiet),
    /不支持字段/,
  )
  await assert.rejects(creative(p, 'montage', { ...data, part: 1 }, signal, false, quiet), /超出/)
  await assert.rejects(creative(p, 'montage', data, AbortSignal.abort(), true, quiet), { name: 'AbortError' })
  await assert.rejects(
    creative({ ...p, trackLocks: ['video'] }, 'montage', data, signal, false, quiet),
    /锁定/,
  )
  const r = await creative(p, 'montage', { ...data, mode: 'append' }, signal, false, quiet)
  assert.equal(checkProject(r.project!).duration, 5)
  assert.deepEqual(p, fixture())
  assert.deepEqual(sent, [])
})
test('animation omits captions by default and a reviewed layer can be replayed offline', async (t) => {
  const layers = [{ style: 'chapter', start: 0, end: 1, text: '标题' }]
  const sent = mock(t, [{ layers }, { layers }])
  const p = fixture()
  p.operations = [{ kind: 'caption', status: 'applied', id: 'c', start: 0, end: 1, text: '私有字幕' }]
  const plan = await creative(p, 'animation', { script: '写标题' }, signal, true, quiet)
  assert.deepEqual(params(plan), { layers })
  const offline = await creative(p, 'animation', params(plan), signal, false, quiet)
  assert.equal(offline.project!.operations.at(-1)!.text, '标题')
  assert.equal(sent.length, 1)
  assert(!sent[0].includes('私有字幕'))
  await creative(p, 'animation', { script: '写标题', includeText: true }, signal, true, quiet)
  assert(sent[1].includes('私有字幕'))
})
test('semantic search and silent montage send bounded JPEG frames and preserve pins on offline replay', async (t) => {
  const frames = {
    descriptions: [
      { id: 1, text: '黑屏' },
      { id: 2, text: '白屏' },
    ],
  }
  const sent = mock(t, [frames, { ids: [2] }, frames, { ids: [2] }])
  const asset = await media(t, 'private.mp4', [
    '-f',
    'lavfi',
    '-i',
    'color=black:s=320x180:d=2:r=10',
    '-f',
    'lavfi',
    '-i',
    'color=white:s=320x180:d=2:r=10',
    '-filter_complex',
    '[0:v][1:v]concat=n=2:v=1:a=0',
    '-c:v',
    'libx264',
  ])
  const p = { ...blank(), assets: [asset], sequence: [asset.id] }
  const result = await creative(p, 'search', { assetId: '@1', query: '白色' }, signal, true, quiet)
  assert.deepEqual((result.result as { shots: unknown[] }).shots, [{ start: 2, end: 4, text: '白屏' }])
  assert(!result.project)
  assert(sent[0].includes('data:image/jpeg;base64,/9j/'))
  assert(!sent[1].includes('base64'))
  const plan = await creative(
    p,
    'montage',
    { assetId: '@1', prompt: '保留白色', seconds: 3, pins: [{ start: 0, end: 0.5 }] },
    signal,
    true,
    quiet,
  )
  const applied = await creative(p, 'montage', params(plan), signal, false, quiet)
  assert.equal(checkProject(applied.project!).duration, 2.5)
  assert.equal(sent.length, 4)
  assert(!sent.join('').includes('private.mp4'))
  assert(!JSON.stringify(plan.result).includes('base64'))
})
test('beat suggestions validate actual local onsets and do not upload music', async (t) => {
  const sent = mock(t, [{ matches: [{ id: 1, beat: 1.75 }] }])
  const p = fixture()
  const track = await media(t, 'private.wav', [
    '-f',
    'lavfi',
    '-i',
    'aevalsrc=if(lt(mod(t+0.25\\,0.5)\\,0.05)\\,0.8*sin(2*PI*80*t)\\,0):s=8000:d=2',
  ])
  p.assets.push(track)
  p.operations = [
    { kind: 'split', id: 's', start: 2, end: 2, status: 'applied' },
    { kind: 'music', id: 'm', assetId: track.id, start: 0, end: 4, status: 'applied' },
  ]
  const analysis = await creative(p, 'beats', {}, signal, false, quiet)
  assert(!analysis.project)
  await assert.rejects(creative(p, 'beats', { smart: true }, signal, false, quiet), { code: 'REMOTE_DENIED' })
  const plan = await creative(p, 'beats', { smart: true }, signal, true, quiet)
  const applied = await creative(p, 'beats', params(plan), signal, false, quiet)
  assert.equal(sent.length, 1)
  assert(!sent[0].includes('private.wav'))
  assert.equal(checkProject(applied.project!).clips[1].start, 1.75)
  await assert.rejects(
    creative(p, 'beats', { matches: [{ id: 1, beat: 1.79 }] }, signal, false, quiet),
    /不匹配/,
  )
})
test('speaker assignments refuse stale IDs and existing names; local stereo only fills unnamed lines', async (t) => {
  const sent = mock(t)
  const v = await media(t, 'stereo.mkv', [
    '-f',
    'lavfi',
    '-i',
    'color=s=32x32:r=5:d=2',
    '-f',
    'lavfi',
    '-i',
    'aevalsrc=sin(2*PI*180*t)|0:s=16000:d=2',
    '-c:v',
    'mpeg4',
    '-c:a',
    'pcm_s16le',
  ])
  const p: Project = {
    ...blank(),
    assets: [v],
    sequence: [v.id],
    transcript: [
      { id: 'a', text: 'a', start: 0, end: 1, speaker: '嘉宾' },
      { id: 'b', text: 'b', start: 1, end: 2 },
    ],
  }
  const plan = await creative(p, 'speakers', { mode: 'stereo' }, signal, false, quiet)
  assert.deepEqual(params(plan), { assignments: [{ id: 'b', speaker: '左声道' }] })
  const edited = await creative(
    p,
    'speakers',
    { assignments: [{ id: 'b', speaker: '主持人' }] },
    signal,
    false,
    quiet,
  )
  assert.deepEqual(
    edited.project?.transcript?.map((c) => c.speaker),
    ['嘉宾', '主持人'],
  )
  for (const id of ['a', 'missing'])
    await assert.rejects(
      creative(p, 'speakers', { assignments: [{ id, speaker: '替换' }] }, signal, false, quiet),
      { code: 'USAGE' },
    )
  assert(!p.transcript![1].speaker)
  assert(!sent.length)
})
test('cross-source speaker suggestions keep names and audio local and replay only the reviewed IDs', async (t) => {
  const sent = mock(t, [{ matches: [{ from: 2, to: 1 }] }])
  const v = await media(t, 'interview.mkv', [
    '-f',
    'lavfi',
    '-i',
    'color=s=32x32:r=5:d=2',
    '-f',
    'lavfi',
    '-i',
    'aevalsrc=0.5*sin(2*PI*100*t)+0.16*sin(2*PI*200*t)+0.105*sin(2*PI*300*t):s=16000:d=2',
    '-c:v',
    'mpeg4',
    '-c:a',
    'pcm_s16le',
  ])
  const p: Project = {
    ...blank(),
    assets: [v, { ...v, id: 'other' }],
    sequence: [v.id, 'other'],
    transcript: [
      { id: 'a', text: 'Hello', start: 0, end: 1, speaker: '嘉宾' },
      { id: 'b', text: 'World', start: 2, end: 3 },
    ],
  }
  await assert.rejects(creative(p, 'speakers', { mode: 'cross' }, signal, false, quiet), {
    code: 'REMOTE_DENIED',
    exit: 4,
  })
  const local = await creative(p, 'speakers', { mode: 'cross', local: true }, signal, false, quiet)
  assert.deepEqual(params(local), { assignments: [{ id: 'b', speaker: '嘉宾' }] })
  assert(!sent.length)
  const model = await creative(p, 'speakers', { mode: 'cross' }, signal, true, quiet)
  const applied = await creative(p, 'speakers', params(model), signal, false, quiet)
  assert.equal(sent.length, 1)
  assert(!sent[0].includes('嘉宾'))
  assert(!sent[0].includes('interview.mkv'))
  assert.equal(applied.project?.transcript?.[1].speaker, '嘉宾')
  assert.equal(p.transcript![1].speaker, undefined)
})
