import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compile, toOutput } from '../src/core/timeline'
import {
  captionOps,
  fillerCues,
  parseSrt,
  serializeSrt,
  speakerName,
  suggestHighlights,
  transcriptCuts,
  validateTranscript,
} from '../src/core/transcript'
import type { Cue, Operation, Project } from '../src/core/types'

const cue = (start: number, end: number, text: string): Cue => ({ id: String(start), start, end, text })
const content = (cues: Cue[]) => cues.map(({ start, end, text }) => [start, end, text])

function project(operations: Operation[] = []): Project {
  return {
    version: 1,
    name: '示例',
    ratio: '16:9',
    revision: 1,
    assets: [
      {
        id: 'video',
        kind: 'video',
        duration: 30,
        width: 640,
        height: 360,
        fps: 30,
        hasAudio: true,
        path: 'clip.mp4',
        name: 'clip.mp4',
        url: '',
      },
    ],
    sequence: ['video'],
    operations,
  }
}

test('parses Whisper SRT with a BOM, mixed separators, optional indices, multiline cues and literal arrows', () => {
  const cues = parseSrt(
    '\uFEFF1\r\n00:00:00,500 --> 00:00:01,2\r\n Hello --> 世界\r\n第二行\r\n' +
      '2\r\n00:00:01,200 --> 00:00:02,345\r\n<i>Ending</i>\r\n  \r\n' +
      '00:00:03.00 --> 00:00:04.0\n42',
  )
  assert.deepEqual(content(cues), [
    [0.5, 1.2, 'Hello --> 世界\n第二行'],
    [1.2, 2.345, 'Ending'],
    [3, 4, '42'],
  ])
  assert.equal(new Set(cues.map((c) => c.id)).size, 3)
  assert.deepEqual(content(parseSrt(serializeSrt(cues))), content(cues))
})

test('WebVTT metadata, cue settings, speaker and inline timestamp tags stay out of transcript text', () => {
  const cues = parseSrt(`WEBVTT - Transcript
Kind: captions
Language: zh-Hans
X-TIMESTAMP-MAP=MPEGTS:0,LOCAL:00:00:00.000

NOTE Annotation
00:00.000 --> 00:01.000

STYLE
::cue { color: lime; }

REGION
id:region1

second
01:02:03.456 --> 01:02:05.000 align:start position:10%
<v Alice><c.green>剪辑</c> <01:02:04.000>示例</v>

first
00:01.050 --> 00:03.000 line:10%
A &lt; B &amp; C`)
  assert.deepEqual(content(cues), [
    [1.05, 3, 'A < B & C'],
    [3723.456, 3725, '剪辑 示例'],
  ])
  assert.deepEqual(
    cues.map((c) => c.speaker),
    [undefined, 'Alice'],
  )
})

test('speaker labels retain dialogue and avoid music, mixed voices or arbitrary text before a colon', () => {
  const line = (text: string) => parseSrt('00:00.000 --> 00:01.000\n' + text)[0]
  for (const [text, speaker] of [
    ['说话人 2：测试', '说话人 2'],
    ['- SPEAKER_01: Hello', 'SPEAKER_01'],
    ['【主持人】晚安', '主持人'],
    ['[Alice]: Welcome', 'Alice'],
    ['Step 2: export', undefined],
    ['[Music]', undefined],
    ['[说话人甲]你好\n[说话人乙]你好', undefined],
  ] as const) {
    const cue = line(text)
    assert.equal(cue.speaker, speaker)
    assert.equal(cue.text, text)
    assert.equal(captionOps([cue])[0].text, text)
  }
  assert.equal(line('<v.host Mae &amp; Lou>Good</v>\n<v Mae &amp; Lou>Morning').speaker, 'Mae & Lou')
  assert.equal(line('<v A>One</v> <v B>Two</v>').speaker, undefined)
  assert.equal(line('Hi <v Guest>Two</v>').speaker, undefined)
})

test('speaker labels are optional short single lines', () => {
  assert.equal(speakerName(' 甲 '), '甲')
  const first = cue(0, 1, '欢迎')
  for (const speaker of ['   ', 'A'.repeat(41), 'A\nB', '\u202eAlice', 4, null]) {
    assert.equal(speakerName(speaker), undefined)
    assert.throws(() => validateTranscript([{ ...first, speaker } as Cue], 2), /说话人/)
  }
  validateTranscript([{ ...first, speaker: '甲'.repeat(40) }], 2)
})

test('SRT numbering and rounded milliseconds carry across minute and hour boundaries', () => {
  const cues = [cue(3599.9997, 3600.0001, '精确'), cue(59.9997, 60.0012, 'Hello\nWorld')]
  assert.equal(
    serializeSrt(cues),
    '1\n00:01:00,000 --> 00:01:00,001\nHello\nWorld\n\n' + '2\n01:00:00,000 --> 01:00:00,001\n精确\n',
  )
  assert.equal(cues[0].text, '精确')
  assert.equal(serializeSrt([]), '')
})

test('invalid input fails with readable errors rather than dropping parts of a transcript', () => {
  for (const input of [
    '',
    'WEBVTT\n\nNOTE metadata only',
    '你好',
    '1\n00:00:00,123 --> ',
    '00:60:00.000 --> 01:00:01.000\n无效分钟',
    '00:00:00.000 --> 00:00:03.000\n正常\n\n2\n99:99 --> 00:00:03.000\n非法',
    '00:00:04.000 --> 00:00:03.000\n倒序',
    '00:01.000 --> 00:01.000\n时长零',
    '00:00.000 --> 00:01.000\n\n',
    '00:00.000 --> 00:01.000\n\0',
  ])
    assert.throws(() => parseSrt(input), /字幕|逐字稿|UTF-8/)
  const good = cue(2, 3, '欢迎')
  validateTranscript([good, cue(2.5, 4, '下一条')], 4)
  assert.throws(() => validateTranscript([good, good], 4), /重复/)
  assert.throws(() => validateTranscript([good], 2), /原片/)
  for (const bad of [{ id: '' }, { text: ' ' }, { start: -1 }, { end: Infinity }, { start: NaN }]) {
    assert.throws(() => validateTranscript([{ ...good, ...bad }], 4), /逐字稿/)
  }
})

test('caption and deletion operations keep original cue ids and ranges through remapping and restore', () => {
  const transcript = [cue(0, 1, '开头'), cue(1, 2, '嗯'), cue(2, 4, '结尾')]
  const captions = captionOps(transcript)
  const cuts = transcriptCuts([transcript[1]], '去除口头禅')
  const edits = [...captions, ...cuts]
  assert.deepEqual(
    edits.map((op) => [op.kind, op.status, op.cueId, op.start, op.end]),
    [
      ['caption', 'applied', '0', 0, 1],
      ['caption', 'applied', '1', 1, 2],
      ['caption', 'applied', '2', 2, 4],
      ['cut', 'applied', '1', 1, 2],
    ],
  )
  assert.equal(cuts[0].prompt, '去除口头禅')
  assert.equal(new Set([...transcript, ...edits].map((x) => x.id)).size, 7)
  const speed: Operation = { id: 'faster', kind: 'speed', start: 2, end: 4, value: 2, status: 'applied' }
  const timeline = compile(project([...edits, speed]))
  assert.deepEqual(content(parseSrt(serializeSrt(timeline.captions))), [
    [0, 1, '开头'],
    [1, 2, '结尾'],
  ])
  assert.deepEqual(content(compile(project([...captions, speed])).captions), [
    [0, 1, '开头'],
    [1, 2, '嗯'],
    [2, 3, '结尾'],
  ])
  assert.equal(transcript[2].start, 2)
})

test('only isolated filler lines and immediate repeats are proposed, never guessed word spans', () => {
  const transcript = [
    cue(0, 1, '嗯，呃…'),
    cue(1, 3, '嗯，今天讨论项目金额。'),
    cue(3, 3.5, 'Umm, uh…'),
    cue(3.5, 5, 'Click the button!'),
    cue(5, 6, 'click the button.'),
    cue(6, 7, '请点击导出'),
    cue(7, 8, '请 点 击 导 出。'),
    cue(11, 12, '请点击导出。'),
    cue(12, 13, 'Uh, keep these words.'),
    cue(13, 14, '那个'),
    cue(14, 15, '好'),
    cue(15, 16, '好'),
    cue(16, 17, '语句交叠'),
    cue(16.5, 17.5, '嗯'),
    cue(18, 19, 'Okay!'),
    cue(19, 20, 'Okay.'),
  ]
  assert.deepEqual(fillerCues(transcript), [transcript[0], transcript[2], transcript[4], transcript[6]])
})

test('highlights respect edited duration, skip deleted or repeated speech, and preserve source anchors', () => {
  const transcript = [
    cue(0, 2, '大家好，欢迎收看！'),
    cue(2, 4, '剪辑的关键是先找到停顿。'),
    cue(4, 6, '剪辑的关键是先找到停顿！'),
    cue(6, 7, '嗯…'),
    cue(7, 11, 'Step 2: export the video in 4K.'),
    cue(11, 12, '重点结果：提升 90%'),
    cue(12, 13, '[Music]'),
  ]
  const t = compile(
    project([
      ...transcriptCuts([transcript[5]], '移除'),
      { id: 'speed', kind: 'speed', start: 7, end: 11, value: 2, status: 'applied' },
    ]),
  )
  const selected = suggestHighlights(transcript, t, 4)
  assert.deepEqual(selected, [transcript[1], transcript[4]])
  assert.equal(
    selected.reduce((n, c) => n + toOutput(t, c.end) - toOutput(t, c.start), 0),
    4,
  )
  assert.deepEqual(suggestHighlights(transcript, t, 0.5), [])
  assert.deepEqual(suggestHighlights(transcript, t, 0), [])
  assert.deepEqual(suggestHighlights(transcript, t, 20), [transcript[0], transcript[1], transcript[4]])
})
