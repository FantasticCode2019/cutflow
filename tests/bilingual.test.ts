import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  alignTranslations,
  bilingualCaptions,
  captionText,
  readTranslations,
  syncCaption,
} from '../src/core/bilingual'
import { blank, checkProject, serialize } from '../src/core/document'
import { captionOps, parseSrt, serializeSrt, transcriptCuts } from '../src/core/transcript'
import type { Cue, Operation, Project } from '../src/core/types'

function cue(start: number, end: number, text: string): Cue {
  return { id: text, start, end, text }
}
const source = [cue(0, 2, '开场\n介绍'), cue(2, 3, '停顿'), cue(3, 5, '结尾')]
const project: Project = {
  ...blank(),
  assets: [
    {
      id: 'a',
      path: '/a.mp4',
      name: 'a.mp4',
      url: '',
      kind: 'video',
      duration: 6,
      width: 640,
      height: 360,
      fps: 30,
      hasAudio: true,
    },
  ],
  sequence: ['a'],
  operations: captionOps(source),
  transcript: source,
}

test('align shifted and split translations by original time, not cue order or array index', () => {
  const parts = parseSrt(`WEBVTT

00:00.050 --> 00:00.950
Welcome

00:01.000 --> 00:02.040
aboard!

00:02.850 --> 00:04.800
Goodbye`)
  const reversed = [...source].reverse()
  const result = alignTranslations(reversed, [...parts].reverse())
  assert.deepEqual(
    [...result.translations],
    [
      ['开场\n介绍', 'Welcome aboard!'],
      ['结尾', 'Goodbye'],
    ],
  )
  assert.deepEqual(result.unmatched, [])
  assert.equal(reversed[0], source[2])
})

test('report orphan, weak and ambiguous matches instead of duplicating or guessing', () => {
  const input = [cue(1.6, 2.4, 'ambiguous'), cue(4.99, 5.9, 'brief'), cue(5, 6, 'outside')]
  const result = alignTranslations([cue(0, 2, '甲'), cue(2, 4, '乙'), cue(4, 5, '丙')], input)
  assert.equal(result.translations.size, 0)
  assert.deepEqual(result.unmatched, input)
  const duplicate = alignTranslations([cue(0, 2, '甲'), cue(0, 2, '乙')], [cue(0, 2, 'ambiguous')])
  assert.equal(duplicate.unmatched[0].text, 'ambiguous')
  const nested = alignTranslations([cue(0, 6, '大段'), ...source], [cue(3, 5, 'Closing')])
  assert.deepEqual([...nested.translations], [['结尾', 'Closing']])
})

test('all subtitle layouts preserve source line breaks and keep the original when translation is missing', () => {
  const text = source[0].text
  const translations = new Map([[text, 'Welcome\nback']])
  for (const layout of ['source-first', 'translation-first', 'source', 'translation'] as const) {
    const operations = bilingualCaptions(project, translations, layout)
    const next = { ...project, operations }
    const t = checkProject(next)
    const expected = {
      'source-first': '开场\n介绍\nWelcome\nback',
      'translation-first': 'Welcome\nback\n开场\n介绍',
      source: '开场\n介绍',
      translation: 'Welcome\nback',
    }
    assert.equal(t.captions[0].text, expected[layout])
    assert.equal(t.captions[1].text, source[1].text)
    assert.equal(captionText(text, '  ', layout), text)
    const reopened = readTranslations(JSON.parse(serialize(next)))
    if (layout === 'source') assert.equal(reopened.translations.size, 0)
    else {
      assert.equal(reopened.layout, layout)
      assert.deepEqual(reopened.translations, translations)
    }
    assert.deepEqual(bilingualCaptions(next, translations, layout), operations)
  }
  assert.equal(project.operations[0].text, source[0].text)
})

test('replace only linked text, preserve existing operation identity and status, add missing captions', () => {
  const manual: Operation = {
    id: 'manual',
    kind: 'caption',
    start: 0,
    end: 2,
    status: 'applied',
    text: '手动标题',
  }
  const disabled = { ...project.operations[0], status: 'disabled' as const, emphasis: true, start: 0.5 }
  const cut = transcriptCuts([source[1]], '剪掉停顿')[0]
  const p = { ...project, operations: [manual, disabled, cut] }
  const operations = bilingualCaptions(p, new Map([[source[0].id, 'Welcome']]), 'source-first')
  assert.equal(operations.length, 5)
  assert.equal(operations[0], manual)
  assert.deepEqual(operations[1], { ...disabled, text: '开场\n介绍\nWelcome' })
  assert.equal(operations[2], cut)
  assert.deepEqual(
    operations.slice(3).map((op) => op.cueId),
    [source[1].id, source[2].id],
  )
  assert.deepEqual(
    checkProject({ ...p, operations }).captions.map((c) => c.text),
    ['手动标题', '结尾'],
  )
})

test('bilingual SRT follows edits and speed, transcript and speech remain in the source language', () => {
  const operations = bilingualCaptions(
    project,
    new Map([
      [source[0].id, 'Introduction'],
      [source[1].id, 'Pause'],
      [source[2].id, 'Thanks'],
    ]),
    'translation-first',
  )
  operations.push(...transcriptCuts([source[1]], '删除停顿'), {
    id: 'speed',
    kind: 'speed',
    status: 'applied',
    value: 2,
    start: 3,
    end: 5,
  })
  const exported = parseSrt(serializeSrt(checkProject({ ...project, operations }).captions))
  assert.deepEqual(
    exported.map(({ start, end, text }) => [start, end, text]),
    [
      [0, 2, 'Introduction\n开场\n介绍'],
      [2, 3, 'Thanks\n结尾'],
    ],
  )
  const change = { ...operations[0], text: 'New translation', start: 0.2, end: 1.5 }
  assert.deepEqual(syncCaption(source[0], operations[0], change), { ...source[0], start: 0.2, end: 1.5 })
  assert.equal(syncCaption(source[0], project.operations[0], change).text, 'New translation')
  assert.equal(syncCaption(source[0], undefined, change).text, 'New translation')
})
