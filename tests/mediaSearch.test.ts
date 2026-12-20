import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import { buildMediaIndex, searchMedia, type SearchIndex, type SearchLine } from '../src/core/mediaSearch'
import { captionOps } from '../src/core/transcript'
import type { Asset, Project } from '../src/core/types'

function video(id: string, duration = 10): Asset {
  return {
    id,
    path: id + '.mp4',
    name: id + '.mp4',
    kind: 'video',
    url: '',
    hasAudio: true,
    duration,
    width: 1280,
    height: 720,
    fps: 24,
  }
}
const range = (start: number, end: number) => ({ start, end })
const line = (start: number, end: number, text: string) => ({ start, end, text })
const cache = (assetId: string, shots: SearchLine[] = [], speech: SearchLine[] = []): SearchIndex => ({
  assetId,
  shots,
  speech,
  shotRanges: [],
  speechRanges: [],
})
const videos = () => [video('first'), video('second')]

test('original-file positions survive speed, cuts, partial ranges and repeated source occurrences', () => {
  const cues = [
    { id: 'a', speaker: '主持人', ...line(0.5, 1.5, '登录') },
    { id: 'b', ...line(4.5, 5.5, '登录') },
    { id: 'c', ...line(2, 3, '第二段') },
  ]
  const p: Project = {
    ...blank(),
    assets: videos(),
    sequence: ['first', 'second', 'first'],
    ranges: [
      { in: 7, out: 9 },
      { in: 3, out: 5 },
      { in: 7, out: 9 },
    ],
    transcript: cues,
    operations: [
      { id: 'delete', kind: 'cut', start: 0, end: 2, status: 'applied' },
      { id: 'faster', kind: 'speed', start: 2, end: 6, status: 'applied', value: 2 },
      ...captionOps(cues),
      { id: 'cc', kind: 'caption', status: 'applied', ...line(3, 4, '手工字幕') },
      { id: 'off', kind: 'caption', status: 'disabled', ...line(3, 4, '禁用字幕') },
      { id: 'next', kind: 'caption', status: 'pending', ...line(3, 4, '候选字幕') },
    ],
  }
  assert.equal(checkProject(p).duration, 2)
  const original = structuredClone(p)
  const result = buildMediaIndex(p, [cache('first', [], [line(7.5, 8.5, '登录')])])
  assert.deepEqual(result[0].speech, [{ ...line(7.5, 8.5, '登录'), speaker: '主持人' }])
  assert.deepEqual(result[0].speechRanges, [range(7.5, 8.5)])
  assert.deepEqual(result[1].speech, [line(3, 4, '第二段'), line(4, 5, '手工字幕')])
  assert.deepEqual(result[1].speechRanges, [range(3, 5)])
  assert.deepEqual(p, original)
  assert.equal(searchMedia(result, '主持人 登录')[0].start, 7.5)
})

test('a cue crossing files uses relative word timing without inventing a timestamp or duplicating the caption', () => {
  const cue = {
    id: 'a',
    ...line(1, 3, '请登录，打开设置。'),
    speaker: 'Ada',
    words: [line(0, 0.25, '请'), line(0.25, 0.75, '登录'), line(1.125, 1.5, '打开'), line(1.5, 2, '设置')],
  }
  const project: Project = {
    ...blank(),
    assets: videos(),
    sequence: ['first', 'second'],
    ranges: [
      { in: 3, out: 5 },
      { in: 1, out: 6 },
    ],
    transcript: [cue],
    operations: captionOps([cue]),
  }
  checkProject(project)
  const timed = buildMediaIndex(project, [])
  assert.deepEqual(timed[0].speech, [{ ...line(4, 4.75, '请登录'), speaker: 'Ada' }])
  assert.deepEqual(timed[1].speech, [{ ...line(1.125, 2, '打开设置'), speaker: 'Ada' }])
  assert.deepEqual(
    searchMedia(timed, '设置').map((x) => x.assetId),
    ['second'],
  )
  const untimed = buildMediaIndex({ ...project, transcript: [] }, [])
  assert.deepEqual(
    untimed.map((row) => row.speech),
    [[line(4, 5, cue.text)], [line(1, 2, cue.text)]],
  )
})

test('coverage merges adjacent indexed parts, keeps gaps and includes empty and offline video sources', () => {
  const rows = [
    { ...cache('first', [line(4, 6, '室内')]), shotRanges: [range(4, 6)] },
    {
      ...cache('first', [line(2, 4, '桌面'), line(4, 6, '室内'), line(-1, 1, '损坏')]),
      shotRanges: [range(2, 4)],
    },
    { ...cache('first', [line(8, 9, '键盘')]), speechRanges: [range(0, 1), range(3, 4), range(5, 20)] },
    { ...cache('offline'), error: '离线' },
    cache('not-in-project', [line(1, 2, '外部')]),
  ]
  const original = structuredClone(rows)
  const result = buildMediaIndex(
    {
      ...blank(),
      assets: [
        ...videos(),
        { ...video('offline'), offline: true },
        { ...video('pic'), still: true },
        { ...video('voice'), kind: 'audio' },
      ],
    },
    rows,
  )
  assert.deepEqual(
    result.map((r) => r.assetId),
    ['first', 'second', 'offline'],
  )
  assert.deepEqual(result[0].shotRanges, [range(2, 6), range(8, 9)])
  assert.deepEqual(result[0].speechRanges, [range(0, 1), range(3, 4)])
  assert.deepEqual(
    result[0].shots.map((s) => s.text),
    ['桌面', '室内', '键盘'],
  )
  assert.deepEqual(result[1], cache('second'))
  assert.equal(result[2].error, '离线')
  assert.deepEqual(rows, original)
})

test('a request for simultaneous speech and imagery only joins intervals from the same file', () => {
  const rows = [
    cache(
      'a',
      [line(0, 2, '显示设置界面'), line(2, 4, '准备输入密码'), line(4, 6, '系统设置界面')],
      [line(2, 4, '请登录')],
    ),
    cache('b', [line(2, 4, '显示设置界面')], [{ ...line(3, 5, '点击登录按钮'), speaker: '小李' }]),
    cache('c', [line(1, 4, '请登录')], [line(1, 4, '设置界面')]),
    cache('d', [line(1, 4, '登录，设置界面')]),
  ]
  const hits = searchMedia(rows, '讲到登录时展示设置界面')
  assert.equal(hits.length, 1)
  assert.deepEqual(hits[0], {
    assetId: 'b',
    start: 3,
    end: 4,
    shot: '显示设置界面',
    speech: '点击登录按钮',
    speaker: '小李',
    score: hits[0].score,
  })
  assert.deepEqual(searchMedia(rows, '说到“登录”的时候，画面显示了设置界面'), hits)
  const joined = searchMedia(rows, '登录 设置')
  assert.deepEqual(
    joined.map((x) => x.assetId),
    ['b', 'c', 'd'],
  )
  assert.ok(joined[0].score > joined.at(-1)!.score)
  assert.deepEqual(
    searchMedia(rows, '登录', 'speech').map((x) => x.assetId),
    ['a', 'b'],
  )
  assert.deepEqual(
    searchMedia(rows, '登录', 'shot').map((x) => x.assetId),
    ['c', 'd'],
  )
  assert.equal(searchMedia(rows, '登录 航天').length, 0)
  assert.equal(searchMedia(rows, '水果').length, 0)
})

test('timecodes are half-open per source and can be combined with normalized text or speaker names', () => {
  const rows = [
    cache(
      'z',
      [line(0, 3, 'Intro'), line(3, 5, 'BUTTON')],
      [{ ...line(3, 5, 'Open the button.'), speaker: 'Alice' }],
    ),
    cache('a', [line(3, 6, 'BUTTON')], [line(3603.125, 3610, 'End')]),
  ]
  const hits = searchMedia(rows, '  ')
  assert.equal(hits.length, 4)
  assert.equal(hits[1].shot, 'BUTTON')
  assert.equal(hits[1].speaker, 'Alice')
  assert.deepEqual(
    searchMedia(rows, '00:03').map((h) => h.assetId),
    ['z', 'a'],
  )
  assert.deepEqual(
    searchMedia(rows, 'button 00:05').map((h) => h.assetId),
    ['a'],
  )
  assert.deepEqual(
    searchMedia(rows, 'ＢＵＴＴＯＮ', 'shot').map((h) => h.assetId),
    ['z', 'a'],
  )
  assert.deepEqual(
    searchMedia(rows, '00:03.500 aLIce button').map((h) => h.assetId),
    ['z'],
  )
  assert.equal(searchMedia(rows, '1:00:03,125')[0].speech, 'End')
  assert.equal(searchMedia(rows, '01:60:03').length, 0)
  assert.equal(searchMedia(rows, '...').length, 0)
})

test('long indexes use a forward sweep for simultaneous terms instead of rescanning each shot list', () => {
  const count = 10000
  const shots = Array.from({ length: count }, (_, i) => line(i, i + 1, '设置界面'))
  const speech = Array.from({ length: count }, (_, i) => line(i + 0.25, i + 0.75, '登录'))
  const rows = [cache('long', shots, speech)]
  const hits = searchMedia(rows, '讲到登录时展示设置界面')
  assert.equal(hits.length, count)
  assert.equal(hits.at(-1)?.end, count - 0.25)
})

test('English terms honor word starts, punctuation and explicit speech/shot conditions', () => {
  const rows = [
    cache('clip', [line(0, 1, 'A train'), line(1, 2, 'RAIN outside')], [line(1.25, 2, "Don't sign in.")]),
  ]
  assert.deepEqual(
    searchMedia(rows, 'rain').map((h) => h.start),
    [1],
  )
  assert.deepEqual(searchMedia(rows, 'don’t')[0].start, 1.25)
  const hits = searchMedia(rows, 'Saying sign in while showing rain')
  assert.equal(hits.length, 1)
  assert.equal(hits[0].start, 1.25)
  assert.equal(hits[0].end, 2)
  assert.equal(searchMedia(rows, 'Saying rain while showing sign in').length, 0)
})

test('a trimmed sentence and cached dialogue can lead to only one identical shot intersection', () => {
  const entry = cache('a', [line(2, 3, '设置界面')], [line(1, 4, '登录'), line(2, 4, '登录')])
  assert.equal(searchMedia([entry], '讲到登录时展示设置界面').length, 1)
  assert.equal(searchMedia([entry], '登录 设置').length, 1)
})
