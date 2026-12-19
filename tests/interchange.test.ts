import test from 'node:test'
import assert from 'node:assert/strict'
import { fromRecipe, recipeSources, recipeCaptionPath, recipeSrt, toRecipe } from '../src/core/interchange'
import { compile } from '../src/core/timeline'
import type { Asset, Project } from '../src/core/types'

const source: Asset = {
  id: 'a',
  kind: 'video',
  duration: 10,
  path: '电影 a.mp4',
  width: 1280,
  height: 720,
  hasAudio: true,
  fps: 30,
  url: 'video://local',
  name: 'a.mp4',
}
const music: Asset = { ...source, id: 'b', kind: 'audio', duration: 3, path: 'bed.wav' }
const one = { clips: [{ src: source.path }] }
const pair = {
  clips: [
    { src: source.path, in: '00:00:01,500', out: '0:05.5', speed: 2 },
    { src: source.path, in: '00:00:00:15@30', out: 6.5 },
  ],
}
const srt = '1\n00:00:01,600 --> 00:00:01,900\n双镜头\n\n2\n00:00:02,000 --> 00:00:07,500\nB'
function sameClock(a: Project, b: Project) {
  const summarize = (p: Project) => {
    const t = compile(p)
    return {
      clips: t.clips.map(({ opIds, ...c }) => c),
      duration: t.duration,
      caption: t.captions.map(({ id, ...c }) => c),
      music: t.music.map(({ id, ...m }) => m),
      effects: t.effects?.map(({ id, ...op }) => op),
      transitions: t.transitions?.map(({ id, ...tr }) => tr),
    }
  }
  assert.deepEqual(summarize(a), summarize(b))
}
test('repeat sources, SMPTE, trim, speed, default render.py fade and original anchors', () => {
  assert.deepEqual(recipeSources(pair), [source.path, source.path])
  const p = fromRecipe(pair, [source, source], '重复')
  assert.equal(p.assets.length, 1)
  assert.deepEqual(p.sequence, ['a', 'a'])
  assert.deepEqual(p.ranges, [
    { in: 1.5, out: 5.5 },
    { in: 0.5, out: 6.5 },
  ])
  assert.ok(!p.operations.some((op) => op.kind === 'cut'))
  const t = compile(p)
  assert.equal(t.sourceDuration, 10)
  assert.equal(t.duration, 7.5)
  assert.equal(t.transitions![0].style, 'fade')
  const half = fromRecipe(
    { ...pair, transition: { type: 'wipeleft', duration: 0.15 } },
    [source, source],
    '半帧',
  )
  assert.equal(compile(half).transitions![0].duration, 4 / 30)
  assert.deepEqual(
    t.clips.map((c) => [c.in, c.out, c.speed]),
    [
      [1.5, 5.5, 2],
      [0.5, 6.5, 1],
    ],
  )
  sameClock(p, fromRecipe(toRecipe(p), [source, source], '回读'))
})
test('adjacent in/out ranges retain separate transition anchors, while whole files use legacy form', () => {
  assert.equal(fromRecipe(one, [source], '全长').ranges, undefined)
  const clips = [
    { src: source.path, out: 3 },
    { src: source.path, in: 3, out: 6 },
  ]
  const p = fromRecipe({ clips }, [source, source], '相邻镜头')
  assert.equal(compile(p).duration, 5.5)
  assert.deepEqual((toRecipe(p) as { clips: unknown[] }).clips, clips)
})
test('a music source offset is never discarded in an editable external recipe', () => {
  const p = fromRecipe({ ...one, audio: { music: music.path, music_loop: true } }, [source, music], '配乐')
  const bed = p.operations.find((op) => op.kind === 'music')!
  bed.mediaOffset = 1.5
  assert.throws(() => toRecipe(p), /配乐的素材入点/)
  bed.mediaOffset = 0
  assert.doesNotThrow(() => toRecipe(p))
})
test('hard cuts remain explicit and plain text supports a single JSON file', () => {
  const d = {
    ...pair,
    frame: { aspect: '9:16', width: 1080, fps: 30 },
    transition: { type: 'none' },
    overlays: [{ text: '中英 🎬', position: 'bottom', start: 1, end: 3 }],
  }
  const p = fromRecipe(d, [source, source], '硬切')
  assert.equal(p.ratio, '9:16')
  const exported = toRecipe(p)
  assert.deepEqual((exported as typeof d).transition, { type: 'none' })
  sameClock(p, fromRecipe(exported, [source, source], '再次硬切'))
  assert.equal(compile(p).duration, 8)
  assert.match(recipeSrt(p)!, /00:00:03,000/)
  assert.equal(recipeCaptionPath(d), undefined)
})
test('SRT sidecar captions wholly inside a crossfade retain times for each supported style', () => {
  for (const format of [
    {},
    { animate: 'fade' },
    { animate: 'slide' },
    { animate: 'pop' },
    { animate: 'pop', position: 'center' },
    { karaoke: true },
  ]) {
    const d = { ...pair, captions: { ...format, srt: '话语.srt' } }
    assert.equal(recipeCaptionPath(d), '话语.srt')
    const p = fromRecipe(d, [source, source], '台词', srt)
    const out = recipeSrt(p)!
    assert(out.includes('00:00:01,600 --> 00:00:01,900'))
    assert(out.includes('00:00:02,000 --> 00:00:07,500'))
    const saved = toRecipe(p, '副本.srt')
    assert.equal(recipeCaptionPath(saved), '副本.srt')
    sameClock(p, fromRecipe(saved, [source, source], '台词', out))
  }
})
test('all nine graphics, looping music, master gain and loudness survive interchange', () => {
  const d = {
    ...one,
    frame: { width: 720, height: 720 },
    audio: { music: 'bed.wav', gain: -6, music_volume: -10, music_loop: true },
    loudness: { lufs: -14, tp: -1 },
    graphics: [
      { template: 'lower-third', name: 'Ada', title: 'Analyst', start: 1, end: 3 },
      { template: 'title', title: 'EP 2', subtitle: 'Science' },
      { template: 'chapter', title: 'Setup' },
      { template: 'countdown', from: 7 },
      { template: 'progress' },
      { template: 'bug', title: 'LIVE' },
      { template: 'meme', top: 'one', bottom: 'two' },
      { template: 'sticker', text: 'New' },
      { template: 'hook', title: 'Why?', start: 2, duration: 4 },
    ],
  }
  assert.deepEqual(recipeSources(d), [source.path, music.path])
  const p = fromRecipe(d, [source, music], '包装')
  const t = compile(p)
  assert.equal(p.ratio, '1:1')
  assert.equal(t.music[0].end, 10)
  assert.equal(t.effects?.length, 10)
  assert.equal(t.effects?.at(-1)?.end, 6)
  assert.equal(recipeSrt(p), undefined)
  sameClock(p, fromRecipe(toRecipe(p), [source, music], '包装 2'))
})
test('editable recipes retain project frame rates, SMPTE timestamps and transition overlaps', () => {
  for (const fps of [23.976, 24, 25, 29.97, 35, 59.94, 60]) {
    const doc = { ...pair, frame: { fps }, transition: { type: 'fade', duration: 0.3 } }
    const p = fromRecipe(doc, [source, source], '原始帧率')
    assert.equal(p.fps, fps)
    const restored = fromRecipe(toRecipe(p), [source, source], '回读')
    assert.equal(restored.fps, fps)
    sameClock(p, restored)
  }
  const graphics = [{ template: 'title', title: 'A', start: '00:00:00:12', end: '00:00:01:12' }]
  const p = fromRecipe({ ...one, frame: { fps: 24 }, graphics }, [source], '计时')
  assert.deepEqual(
    p.operations.map((op) => [op.start, op.end]),
    [[0.5, 1.5]],
  )
  assert.throws(
    () =>
      fromRecipe(
        { ...pair, frame: { fps: 24 }, transition: { type: 'fade', duration: 0.05 } },
        [source, source],
        '单帧转场',
      ),
    /转场/,
  )
})
test('refuses unusable paths, unsupported stages and invalid source/timing information', () => {
  for (const [doc, reason] of [
    [{ clips: [] }, /clips/],
    [{ clips: [{ src: 'https://example.org/a.mp4' }] }, /本地/],
    [{ clips: [{ src: 'a', start: 1 }] }, /clips\[0\].start/],
    [{ ...one, brand: 'x.json' }, /project.brand/],
    [{ ...one, captions: { ass: 'file.ass' } }, /ASS/],
    [{ ...one, audio: { duck: true } }, /audio.duck/],
  ] as const)
    assert.throws(() => recipeSources(doc), reason)
  for (const [doc, reason] of [
    [{ ...one, frame: { fps: 24.5 } }, /fps/],
    [{ ...one, frame: { fit: 'crop' } }, /fit/],
    [{ ...one, captions: { srt: 'c.srt' } }, /缺少/],
    [{ clips: [{ src: 'a', in: '0:61' }] }, /时间/],
    [{ clips: [{ src: 'a', speed: 6 }] }, /speed/],
    [{ ...one, graphics: [{ template: 'progress', title: 'unused' }] }, /title/],
    [{ ...one, graphics: [{ template: 'title', title: 'a', position: 'bottom' }] }, /position/],
    [{ ...one, overlays: [{ logo: true }] }, /logo/],
  ] as const)
    assert.throws(() => fromRecipe(doc, [source], '拒绝'), reason)
  assert.throws(() => fromRecipe(pair, [source], '缺素材'), /素材数量/)
  assert.throws(
    () => fromRecipe({ ...pair, transition: { type: 'fade', duration: 1 } }, [source, source], '片段过短'),
    /两倍/,
  )
})
test('unrepresentable local edits fail instead of disappearing', () => {
  const p = fromRecipe(one, [source], '编辑')
  const photo: Asset = {
    ...source,
    id: 'still',
    path: 'cover.png',
    still: true,
    duration: 5,
    hasAudio: false,
  }
  const library = { ...p, assets: [...p.assets, photo] }
  assert.doesNotThrow(() => toRecipe(library))
  assert.throws(() => toRecipe({ ...library, sequence: [photo.id] }), /主轨图片.*合成工程/)
  const op = { id: 'a', start: 1, end: 3, status: 'applied' as const }
  assert.throws(() => toRecipe({ ...p, operations: [{ ...op, kind: 'volume', value: 0.5 }] }), /全片统一音量/)
  assert.throws(
    () =>
      toRecipe({
        ...p,
        operations: [
          {
            ...op,
            kind: 'effect',
            effect: 'blur',
            params: { x: 30, y: 40, width: 30, height: 25, sigma: 2 },
          },
        ],
      }),
    /blur/,
  )
  assert.throws(
    () => toRecipe({ ...p, operations: [{ ...op, kind: 'caption', text: 'test', emphasis: true }] }),
    /SRT/,
  )
})
