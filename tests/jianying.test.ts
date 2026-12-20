import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { blank } from '../src/core/document'
import { frameClock } from '../src/core/encoding'
import type { Timeline, Clip } from '../src/core/types'
import { jianyingWarnings, writeJianying } from '../src/desktop/jianying'

const size = { width: 1280, height: 720 }

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), '剪映 & CapCut-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const p = blank()
  p.fps = 29.97
  p.name = '海风'
  p.assets = ['main', 'alternate', 'unused'].map((id, i) => ({
    id,
    kind: 'video',
    url: 'secret://never-include',
    name: 'private-name.mov',
    duration: 8,
    path: 'media/000' + (i + 1) + '.mov',
    width: 1280,
    height: 720,
    fps: 30,
    hasAudio: true,
  }))
  const shot = (assetId: string, start: number, end: number, speed = 1): Clip => ({
    assetId,
    start,
    end,
    in: 1,
    out: 1 + (end - start) * speed,
    speed,
    volume: 1,
    zoom: 1,
    sourceStart: 1,
    sourceEnd: 1 + (end - start) * speed,
    opIds: [],
  })
  // Both edges of the overlap contain shorter edits than the transition.
  const timeline: Timeline = {
    fps: p.fps,
    duration: 4,
    sourceDuration: 6,
    music: [],
    clips: [
      shot('main', 0, 2.1),
      shot('main', 2.1, 2.2),
      shot('alternate', 1.8, 1.9),
      shot('alternate', 1.9, 4, 2),
    ],
    transitions: [{ id: 'tr', start: 1.8, end: 2.2, index: 2, duration: 0.4, style: 'fade' }],
    captions: [
      { id: 'a', start: 1, end: 2.3, text: '海浪🌊\n你好' },
      { id: 'b', start: 2, end: 3, text: 'overlap' },
      { id: 'c', start: 2.3, end: 4, text: 'end' },
    ],
  }
  return { root, p, timeline }
}

for (const target of ['jianying', 'capcut'] as const) {
  test(
    target +
      ' writes matching Mac and legacy timelines, registered media, speed, continuous sound and editable captions',
    async (t) => {
      const { root, p, timeline } = await fixture(t)
      const files = await writeJianying(target, p, timeline, size, root, new AbortController().signal)
      const get = (file: string) => readFile(join(root, 'draft', file), 'utf8')
      const bytes = await get('draft_info.json')
      const draft = JSON.parse(bytes)
      const meta = JSON.parse(await get('draft_meta_info.json'))
      assert.equal(files.length, 6)
      assert.equal(await get('draft_content.json'), bytes)
      const project = JSON.parse(await get('Timelines/project.json'))
      assert.equal(project.main_timeline_id, draft.id)
      for (const name of ['draft_info.json', 'draft_content.json'])
        assert.equal(await get('Timelines/' + draft.id + '/' + name), bytes)
      assert.doesNotMatch(bytes + JSON.stringify(meta), /secret:|private-name|0003.mov/)
      assert.equal(draft.platform.app_source, target === 'jianying' ? 'lv' : 'cc')
      assert.equal(draft.fps, 30000 / 1001)
      assert.equal(draft.canvas_config.width, 1280)
      const clock = frameClock(timeline.fps!)
      const at = (second: number) => Math.round((clock.frame(second) * 1e6) / clock.fps)
      assert.equal(draft.duration, at(4))
      const [main, mix, first, second] = draft.tracks
      assert.equal(main.segments.length, 2)
      const [a, b] = main.segments
      assert.equal(a.volume, 0)
      assert.equal(b.volume, 0)
      assert.equal(a.source_timerange.duration, 2000000)
      assert.equal(a.target_timerange.duration, at(2))
      assert.equal(b.target_timerange.start, at(2))
      assert.equal(b.target_timerange.duration + at(2), at(4))
      assert.equal(b.source_timerange.start, 1200000)
      assert.equal(b.speed, 2)
      assert.equal(b.extra_material_refs[0], draft.materials.speeds[1].id)
      assert.equal(mix.segments[0].volume, 1)
      assert.equal(mix.segments[0].material_id, draft.materials.audios[0].id)
      assert.equal(mix.segments[0].target_timerange.duration, 4000000)
      const entries = meta.draft_materials[0].value
      assert.equal(entries.length, 3)
      for (const [i, material] of [...draft.materials.videos, ...draft.materials.audios].entries()) {
        assert.equal(entries[i].file_Path, material.path)
        assert.equal(entries[i].id, material.local_material_id)
      }
      assert.equal(entries[2].file_Path, join(root, 'audio/mix.wav'))
      assert.equal(first.segments.length, 2)
      assert.equal(second.segments.length, 1)
      const text = JSON.parse(draft.materials.texts[0].content)
      assert.equal(text.text, timeline.captions[0].text)
      assert.deepEqual(text.styles[0].range, [0, Array.from(text.text).length])
      const notes = jianyingWarnings(target, p, timeline).join(' ')
      assert.match(notes, /实验性/)
      assert.match(notes, /转场/)
      assert.match(notes, /变速/)
      assert.match(notes, /29\.97 fps/)
      assert.match(notes, /字幕/)
      await assert.rejects(
        writeJianying(target, p, timeline, size, root, new AbortController().signal),
        /EEXIST/,
      )
      assert.equal(await get('draft_info.json'), bytes)
    },
  )
}

test('cancelled drafts, missing or unbound video files cannot create a draft folder', async (t) => {
  const { root, p, timeline } = await fixture(t)
  const write = (signal = new AbortController().signal) =>
    writeJianying('capcut', p, timeline, size, root, signal)
  await assert.rejects(write(AbortSignal.abort()), { name: 'AbortError' })
  for (const path of ['../x.mp4', '/private/file.mp4', 'media/../private.mov', 'C:\\demo.mp4']) {
    p.assets[0].path = path
    await assert.rejects(write(), /交接包内/)
  }
  p.assets = []
  await assert.rejects(write(), /缺少主轨/)
  assert.deepEqual(await readdir(root), [])
})
