import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { blank, checkProject } from '../src/core/document'
import type { Asset } from '../src/core/types'
import { handoffTimeline, shotBoundaries, timelineWarnings } from '../src/desktop/handoffTimeline'

const size = { width: 1280, height: 720 }
const root = resolve('剪辑 & 交接 #2 %')
function asset(id: string): Asset {
  return {
    id,
    path: 'media/画面 # ' + id + ' & 50%.mov',
    name: '拍摄 <一> & "故事" 🎬.mov',
    url: '',
    kind: 'video',
    width: 1920,
    height: 1080,
    duration: 12,
    fps: 24,
    hasAudio: true,
  }
}
function project() {
  const p = blank()
  p.name = '剪辑 & <样片> "秋天" \u0001'
  p.fps = 29.97
  p.assets = [asset('A'), asset('unused')]
  p.sequence = ['A']
  p.ranges = [{ in: 2.5, out: 10.5 }]
  p.operations = [{ id: 'speed', kind: 'speed', value: 2, start: 2, end: 4, status: 'applied' }]
  return p
}

test('two XML dialects preserve source-rate trims, NTSC record positions and a single stereo mix', () => {
  const p = project(),
    t = checkProject(p)
  const fcp = handoffTimeline('fcpxml', p, t, size, root)
  const legacy = handoffTimeline('xml', p, t, size, root)
  assert.deepEqual(shotBoundaries(t), [0, 60, 90, 210])
  for (const xml of [fcp, legacy]) {
    if (process.platform === 'darwin')
      execFileSync('/usr/bin/xmllint', ['--nonet', '--noout', '-'], { input: xml })
    assert.match(xml, /剪辑 &amp; &lt;样片&gt; &quot;秋天&quot; �/)
    assert.match(xml, /拍摄 &lt;一&gt; &amp; &quot;故事&quot; 🎬.mov/)
    for (const path of [p.assets[0].path, 'audio/mix.wav']) {
      const escaped = pathToFileURL(resolve(root, path)).href.replaceAll('&', '&amp;')
      assert.equal(xml.split(escaped).length, 2)
    }
    assert.doesNotMatch(xml, /unused/)
  }
  assert.match(fcp, /<fcpxml version="1\.10">/)
  assert.match(fcp, /frameDuration="1001\/30000s" width="1280" height="720"/)
  assert.match(fcp, /frameDuration="1\/24s" width="1920" height="1080"/)
  assert.match(fcp, /offset="0s" start="60\/24s" duration="60060\/30000s"/)
  assert.match(fcp, /time="0s" value="108\/24s".*time="30030\/30000s" value="156\/24s"/)
  assert.equal(fcp.match(/srcEnable="video"/g)?.length, 3)
  assert.equal(fcp.match(/srcEnable="audio"/g)?.length, 1)
  assert.match(fcp, /lane="-1" offset="60\/24s" start="0s" duration="210210\/30000s"/)
  assert.match(legacy, /<xmeml version="5">/)
  assert.match(legacy, /<duration>210<\/duration><rate><timebase>30<\/timebase><ntsc>TRUE/)
  assert.match(legacy, /<start>60<\/start><end>90<\/end><in>108<\/in><out>156<\/out>/)
  assert.match(legacy, /<effectid>timeremap<\/effectid>.*<value>200<\/value>/)
  assert.equal(legacy.match(/<file id="v1"\/>/g)?.length, 2)
  assert.match(legacy, /<depth>24<\/depth><samplerate>48000<\/samplerate>/)
  assert.match(timelineWarnings('xml', p, t).join(' '), /Time Remap.*混合帧率/)
})

test('OTIO preserves cut durations independently of its time warp and points to packaged originals', () => {
  const p = project(),
    t = checkProject(p)
  const doc = JSON.parse(handoffTimeline('otio', p, t, size, root))
  assert.equal(doc.name, p.name)
  assert.equal(doc.global_start_time.rate, 30000 / 1001)
  assert.deepEqual(doc.metadata.cutflow, size)
  const [video, audio] = doc.tracks.children
  assert.equal(video.kind, 'Video')
  assert.equal(audio.kind, 'Audio')
  assert.equal(audio.children.length, 1)
  assert.equal(fileURLToPath(audio.children[0].media_reference.target_url), resolve(root, 'audio/mix.wav'))
  assert.equal(audio.children[0].source_range.duration.value, 210)
  assert.equal(video.children.length, 3)
  for (const [i, cut] of video.children.entries()) {
    assert.equal(fileURLToPath(cut.media_reference.target_url), resolve(root, p.assets[0].path))
    assert.equal(cut.source_range.start_time.rate, 24)
    assert.equal(cut.source_range.start_time.value, [60, 108, 156][i])
    assert.equal(cut.source_range.duration.rate, 30000 / 1001)
    assert.equal(cut.source_range.duration.value, [60, 30, 120][i])
  }
  assert.equal(video.children[1].effects[0].time_scalar, 2)
  assert.equal(video.children[1].effects[0].OTIO_SCHEMA, 'LinearTimeWarp.1')
})

test('transition midpoint trims both shots across volume splits without reordering frames', () => {
  const p = project()
  p.fps = 24
  p.sequence = ['A', 'unused']
  p.ranges = [
    { in: 0, out: 4 },
    { in: 0, out: 4 },
  ]
  p.operations = [
    {
      id: 'tr',
      kind: 'effect',
      effect: 'transition',
      params: { style: 'fade', duration: 0.5 },
      start: 0,
      end: 8,
      status: 'applied',
    },
    { id: 'v', kind: 'volume', value: 0.5, start: 3.9, end: 4.1, status: 'applied' },
    { id: 'title', kind: 'caption', text: '保留独立字幕', start: 2, end: 4, status: 'applied' },
  ]
  const t = checkProject(p)
  assert.equal(t.clips.length, 4)
  assert.deepEqual(shotBoundaries(t), [0, 90, 180])
  assert.match(timelineWarnings('otio', p, t).join(' '), /中点硬切.*导入字幕/)
  const xml = handoffTimeline('xml', p, t, size, root)
  assert.match(xml, /<start>0<\/start><end>90<\/end><in>0<\/in><out>90<\/out>/)
  assert.match(xml, /<start>90<\/start><end>180<\/end><in>6<\/in><out>96<\/out>/)
  assert.doesNotMatch(xml, /保留独立字幕/)
})

test('missing or unpackaged media and empty or discontinuous timelines cannot leak local source paths', () => {
  const p = project(),
    t = checkProject(p)
  for (const path of [
    resolve('private.mov'),
    '../private.mov',
    'media/../../private.mov',
    'media\\..\\private.mov',
  ]) {
    p.assets[0].path = path
    assert.throws(() => handoffTimeline('xml', p, t, size, root), /交接包内/)
  }
  p.assets = []
  assert.throws(() => handoffTimeline('fcpxml', p, t, size, root), /主轨素材缺失/)
  t.clips = []
  assert.deepEqual(shotBoundaries(t), [0])
  assert.throws(() => handoffTimeline('otio', p, t, size, root), /缺少有效帧/)
  const whole = checkProject(project())
  whole.clips[1].start += 0.1
  assert.throws(() => shotBoundaries(whole), /无法对齐/)
})
