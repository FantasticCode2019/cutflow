import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blank, checkProject, serialize, editSnapshot } from '../src/core/document'
import { editions, saveEditions, translationExport } from '../src/core/subtitleLibrary'
import { cutWords } from '../src/core/wordCuts'
import { timeWords } from '../src/core/wordTiming'
import { withTranscript } from '../src/core/scriptEdits'
import { compile } from '../src/core/timeline'
import { acceptMatch, reviewMatches, speakerGroups } from '../src/core/speakerReview'
import type { Cue, Asset, Project } from '../src/core/types'

const asset: Asset = {
  id: 'a',
  name: 'a',
  path: '/a',
  url: '',
  kind: 'video',
  fps: 30,
  width: 160,
  height: 90,
  duration: 5,
  hasAudio: true,
}
const base: Project = { ...blank(), assets: [asset, { ...asset, id: 'b' }], sequence: ['a', 'b'] }
const lines: Cue[] = [
  { id: 'a', start: 1, end: 3, text: '大家好' },
  { id: 'b', start: 6, end: 8, text: '今天演示' },
]
const original = { ...base, ...withTranscript(base, lines) }

test('all language edits and unmatched material survive display choices, variant snapshot, reopen and re-transcription', () => {
  const { sets } = editions(original)
  const ja = sets.get('ja')!,
    en = sets.get('en')!
  ja.translations.set('a', 'ようこそ')
  ja.translations.set('b', 'デモ')
  en.translations.set('a', 'Welcome')
  en.unmatched.push({ id: 'x', start: 8, end: 9, text: 'other' })
  const next = { ...original, ...saveEditions(original, sets, 'ja', 'source') }
  const raw = JSON.parse(serialize(next))
  assert.equal(raw.version, 5)
  const p = { ...base, ...editSnapshot(raw) }
  assert.equal(checkProject(p).captions[0].text, '大家好')
  const restored = editions(p)
  assert.equal(restored.sets.get('ja')?.translations.get('b'), 'デモ')
  assert.equal(restored.sets.get('en')?.unmatched[0].text, 'other')
  const single = translationExport(p, en.translations, 'en')
  assert.deepEqual(
    checkProject(single).captions.map((c) => c.text),
    ['Welcome'],
  )
  const changed = {
    ...p,
    ...withTranscript(p, [
      { ...lines[0], start: 1.2, id: 'new1' },
      { ...lines[1], text: '已修改', id: 'new2' },
    ]),
  }
  checkProject(changed)
  const drafts = editions(changed)
  assert.deepEqual([...drafts.sets.get('ja')!.translations], [['new1', 'ようこそ']])
  assert.equal(drafts.sets.get('ja')?.unmatched[0].text, 'デモ')
  assert.equal(drafts.sets.get('en')?.translations.get('new1'), 'Welcome')
})
test('language metadata rejects invalid project content and duplicate candidates stay unpaired', () => {
  const sets = editions(original).sets
  sets.get('fr')!.translations.set('a', 'Bonjour')
  const p = { ...original, ...saveEditions(original, sets, 'fr', 'translation-first') }
  const fresh = {
    ...p,
    ...withTranscript(p, [
      { ...lines[0], id: 'x' },
      { ...lines[0], id: 'y' },
    ]),
  }
  assert.equal(editions(fresh).sets.get('fr')!.unmatched[0].text, 'Bonjour')
  assert.throws(
    () => checkProject({ ...p, subtitleLibrary: { ...p.subtitleLibrary, target: 'oops' as 'en' } }),
    /语言/,
  )
  assert.throws(
    () => checkProject({ ...p, transcript: [{ ...lines[0], translations: { fr: ' ' } }] }),
    /译文/,
  )
})
test('word cuts use actual ASR boundaries and restore linked captions when disabled', () => {
  const text = 'Well, um hello!'
  const words = timeWords(text, 1, 3, [
    { text: 'Well', start: 1, end: 1.4 },
    { text: 'um', start: 1.6, end: 1.8 },
    { text: 'hello', start: 2, end: 2.9 },
  ])!
  assert.equal(words[0].start, 0)
  const cue = { ...lines[0], text, words }
  const p = { ...base, ...withTranscript(base, [cue]) }
  const operations = cutWords(p, cue, 1, 1, 1.55, 1.86)
  const t = checkProject({ ...p, operations })
  assert.equal(t.captions[0].text, 'Well, hello!')
  assert.ok(Math.abs(t.duration - 9.69) < 1e-7)
  assert.equal(compile({ ...p, operations, transcript: undefined }).captions[0].text, 'Well, hello!')
  assert.equal(
    compile({ ...p, operations: operations.map((o) => (o.wordCut ? { ...o, status: 'disabled' } : o)) })
      .captions[0].text,
    text,
  )
  assert.throws(() => cutWords(p, cue, 1, 1, 1.2, 1.8), /相邻/)
  assert.throws(() => cutWords(original, lines[0], 1, 1, 1.5, 2), /整句/)
  assert.equal(timeWords(text, 1, 3, [{ text: 'um', start: 1.6, end: 1.8 }]), undefined)
  assert.throws(
    () => checkProject({ ...p, transcript: [{ ...cue, words: [{ text, start: 0, end: 9 }] }] }),
    /时间/,
  )
})
test('speaker suggestions omit names and paths, preserve corrections and reject malformed matches', () => {
  const transcript = [{ ...lines[0], speaker: '杨老师' }, lines[1]]
  const p = { ...original, transcript }
  const input = speakerGroups(
    p,
    compile(p),
    lines.map((line) => ({ ...line, speaker: '1' })),
  )
  assert.doesNotMatch(JSON.stringify(input.payload), /杨老师|\/a/)
  const { suggestions } = reviewMatches(input.rows, transcript)
  assert.equal(suggestions.length, 1)
  assert.deepEqual(
    acceptMatch(transcript, suggestions[0]).map((c) => c.speaker),
    ['杨老师', '杨老师'],
  )
  assert.equal(transcript[1].speaker, undefined)
  assert.deepEqual(
    reviewMatches(input.rows, transcript, { matches: [{ from: 2, to: 1 }] }).suggestions,
    suggestions,
  )
  assert.throws(() => reviewMatches(input.rows, transcript, { matches: [{ from: 3, to: 1 }] }), /无效/)
  const conflict = reviewMatches([input.rows[0], { ...input.rows[1], name: '小王' }], transcript)
  assert.equal(conflict.conflicts, 1)
  assert.equal(conflict.suggestions.length, 0)
})
