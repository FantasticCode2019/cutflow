// From cutflow: node --import tsx scripts/check-asr.mjs
// Optional overrides: CUTFLOW_WHISPER_BIN, CUTFLOW_WHISPER_MODEL, CUTFLOW_FFMPEG,
// CUTFLOW_FFPROBE and CUTFLOW_ASR_FIXTURE (a local copy of ai_talk_en.mp4).
import assert from 'node:assert/strict'
import { basename, join, resolve } from 'node:path'
import { blank, checkProject } from '../src/core/document.ts'
import { captionOps } from '../src/core/transcript.ts'
import { readFile } from 'node:fs/promises'
import { parseCommands } from '../src/core/commands.ts'
import { capabilities, transcribe } from '../src/desktop/intelligence.ts'
import { probe } from '../src/desktop/media.ts'
import { transcribeTimeline } from '../src/desktop/transcription.ts'

const root = resolve(import.meta.dirname, '..')
const env = process.env
env.CUTFLOW_WHISPER_BIN =
  env.CUTFLOW_WHISPER_BIN?.trim() ||
  join(
    root,
    'bin',
    process.platform + '-' + process.arch,
    process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli',
  )
env.CUTFLOW_WHISPER_MODEL = env.CUTFLOW_WHISPER_MODEL?.trim() || join(root, 'bin', 'models', 'ggml-base.bin')
// This process must never upload the fixture, even if a service was configured in the shell.
delete env.CUTFLOW_ASR_URL
delete env.CUTFLOW_ASR_KEY
globalThis.fetch = () => assert.fail('Local Whisper check attempted a network request')
assert.equal(capabilities().asr, 'local')

const asset = await probe(env.CUTFLOW_ASR_FIXTURE?.trim() || join(root, 'samples', 'ai_talk_en.mp4'))
assert.equal(asset.kind, 'video')
assert.ok(asset.hasAudio)
const project = { ...blank(), assets: [asset], sequence: [asset.id] }
const started = performance.now()
const cues = await transcribeTimeline(project, 'en', AbortSignal.timeout(180_000), console.log)
const seconds = (performance.now() - started) / 1000
console.table(cues.map(({ start, end, text }) => ({ start, end, text })))
assert.ok(
  cues.every((cue, i) => i === 0 || cue.start >= cues[i - 1].start),
  'Unordered Whisper cues',
)

// Word midpoints from ai_talk_en.words.json. Allow different punctuation and
// sentence boundaries across models, while still checking actual alignment.
const landmarks = [
  ['hello', 1.83],
  ['morning', 5.48],
  ['day', 8.86],
]
const matched = landmarks.map(([word, time]) => {
  const cue = cues.find((c) =>
    c.text
      .toLowerCase()
      .split(/[^a-z]+/)
      .includes(word),
  )
  assert.ok(cue, `Missing spoken word "${word}"`)
  assert.ok(cue.start <= time + 0.75 && cue.end >= time - 0.75, `Misaligned "${word}" near ${time}s`)
  return cue.id
})
assert.ok(new Set(matched).size >= 2, 'Expected distinct speech segments, not just a full-file transcript')
const timeline = checkProject({ ...project, transcript: cues, operations: captionOps(cues) })
const fields = ({ start, end, text }) => ({ start, end, text })
assert.deepEqual(timeline.captions.map(fields), cues.map(fields))
console.log(
  `Local Whisper OK · ${basename(env.CUTFLOW_WHISPER_MODEL)} · ${asset.duration.toFixed(3)}s media · ${cues.length} cues · ${seconds.toFixed(3)}s elapsed`,
)

if (env.CUTFLOW_COMMAND_FIXTURE) {
  // Optional local WebM fixture saying “请帮我删除开头两秒” in Mandarin.
  const command = await transcribe(await readFile(env.CUTFLOW_COMMAND_FIXTURE), AbortSignal.timeout(120_000))
  const ops = parseCommands(command, project, 0)
  assert.deepEqual(
    ops.map(({ kind, start, end }) => [kind, start, end]),
    [['cut', 0, 2]],
  )
  console.log('Mandarin command OK', command, ops[0].kind, ops[0].start, ops[0].end)
}
