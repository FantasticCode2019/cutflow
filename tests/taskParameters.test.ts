import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assist, assistantFields } from '../src/cli/assistant'
import { creative } from '../src/cli/creative'
import { creativeParameters, reviewedFields } from '../src/cli/creativeParameters'
import { taskParameters } from '../src/cli/taskParameters'
import { taskSteps } from '../src/cli/pipeline'
import { CliError } from '../src/cli/io'
import { blank } from '../src/core/document'
import { validateParameters, ParameterError } from '../src/core/parameters'
import { storyStyles } from '../src/core/creative'
import { translationLanguages } from '../src/core/captionTranslation'
import { gradeFields } from '../src/core/grade'

const tasks = ['transcribe', 'rough', 'translate', 'plan', 'silence', 'tts', 'edit', 'creative']
const kinds = [
  'shorts',
  'grade',
  'tracking',
  'reframe',
  'speakers',
  'scenes',
  'index',
  'find',
  'search',
  'animation',
  'beats',
  'montage',
]
const source = 'a'.repeat(64)
const key = { time: 0, x: 41, y: 50 }
const layer = { start: 0, end: 1, text: '标题', style: 'title' }
const range = { start: 0, end: 1 }
const reviewed: Record<string, Record<string, unknown>> = {
  grade: { reference: 1, clips: [2], grades: [{ mix: 90 }], source },
  tracking: { clip: 1, keys: [key], source },
  reframe: { clip: 1, frame: { x: 40, y: 60, keys: [key] }, source },
  shorts: {
    count: 1,
    seconds: 30,
    shorts: [{ first: 0, last: 2, title: '剪辑', reason: '介绍剪辑方法' }],
    source,
  },
  speakers: { assignments: [{ id: 'cue-1', speaker: '主持人' }] },
  animation: { layers: [layer] },
  montage: { assetId: '@1', ranges: [range] },
  beats: { matches: [{ id: 1, beat: 0.9 }] },
}

function usage(path: string) {
  return (e: unknown) => e instanceof CliError && e.code === 'USAGE' && e.exit === 2 && e.path === path
}
function workflow(kind: string, params: unknown) {
  return taskSteps({ tasks: [{ task: 'silence' }, { task: 'creative', kind, params }] }, true)
}

test('all CLI task and creative definitions and examples survive JSON round trips', () => {
  assert.deepEqual(Object.keys(taskParameters).sort(), tasks.slice().sort())
  assert.deepEqual(Object.keys(creativeParameters).sort(), kinds.slice().sort())
  for (const [name, definition] of Object.entries({ ...taskParameters, ...creativeParameters })) {
    const { schema, example } = JSON.parse(JSON.stringify(definition))
    assert.ok(definition.title && definition.description)
    assert.equal(schema.type, 'object')
    assert.equal(schema.additionalProperties, false)
    assert.ok(definition.minProjectVersion >= 1 && definition.minProjectVersion <= 11)
    validateParameters(schema, example, 'params')
    assert.throws(
      () => validateParameters(schema, { ...example, extra: true }, 'params'),
      (e) => e instanceof ParameterError && e.path === 'params',
    )
    if (tasks.includes(name)) {
      assert.equal(schema.properties.task.const, name)
      assert.ok(schema.required.includes('task'))
      assert.deepEqual(taskSteps({ tasks: [example] }, true), [example])
      if (Object.hasOwn(assistantFields, name))
        assert.deepEqual(
          assistantFields[name],
          Object.keys(schema.properties).filter((k) => k !== 'task'),
        )
    }
  }
  assert.equal(creativeParameters.grade.minProjectVersion, 11)
  assert.equal(creativeParameters.tracking.minProjectVersion, 10)
  assert.equal(creativeParameters.reframe.minProjectVersion, 9)
  assert.equal(taskParameters.translate.minProjectVersion, 5)
  assert.deepEqual(taskParameters.translate.schema.properties!.target.enum, Object.keys(translationLanguages))
  assert.deepEqual(
    creativeParameters.animation.schema.properties!.layers.items!.properties!.style.enum,
    storyStyles,
  )
  assert.deepEqual(
    Object.keys(creativeParameters.grade.schema.properties!.grades.items!.properties!),
    Object.keys(gradeFields),
  )
})

test('workflow restricts creative tasks to reviewed results even when remote calls could otherwise be enabled', () => {
  assert.deepEqual(Object.keys(reviewedFields).sort(), Object.keys(reviewed).sort())
  for (const [kind, params] of Object.entries(reviewed)) {
    validateParameters(creativeParameters[kind].schema, params, 'params')
    assert.equal(workflow(kind, params).length, 2)
    const { [reviewedFields[kind]]: _, ...rest } = params
    assert.throws(() => workflow(kind, rest), usage('tasks[1].params.' + reviewedFields[kind]))
    if (params.source) {
      const { source: _, ...unsigned } = params
      assert.throws(() => workflow(kind, unsigned), usage('tasks[1].params.source'))
    }
  }
  for (const kind of ['find', 'index', 'scenes', 'search', 'constructor']) {
    assert.throws(() => workflow(kind, {}), usage('tasks[1].kind'))
  }
})

test('task validation pinpoints failing nested sections and disallows incompatible options', () => {
  for (const [row, path] of [
    [{ task: 'transcribe', scope: 'selection', start: 0 }, 'end'],
    [{ task: 'transcribe', scope: 'full', start: 0, end: 1 }, 'start'],
    [{ task: 'plan', prompt: '放贴纸', local: true, includeText: true }, 'includeText'],
    [{ task: 'rough', prompt: '  ' }, 'prompt'],
    [{ task: 'translate', target: 'unknown' }, 'target'],
    [{ task: 'edit', steps: [{ kind: 'split' }, {}] }, 'steps[1].kind'],
    [{ task: 'tts', file: '旁白.wav', text: '欢迎' }, 'file'],
    [{ task: 'tts', file: '旁白.mp3', text: '文'.repeat(4097) }, 'text'],
    [{ task: 'edit', steps: [{ kind: 'unknown' }] }, 'steps[0].kind'],
    [{ task: '__proto__' }, 'task'],
  ] as const)
    assert.throws(() => taskSteps({ tasks: [row] }, true), usage('tasks[0].' + path))
  assert.throws(() => taskSteps({ tasks: [{ task: 'silence', prompt: 'x' }] }, true), usage('tasks[0]'))
  assert.throws(() => taskSteps({ tasks: [{ task: 'edit', steps: [{ kind: 'split' }, {}] }] }, true), {
    code: 'USAGE',
    exit: 2,
    path: 'tasks[0].steps[1].kind',
    step: 2,
  })
  assert.throws(() => taskSteps({ tasks: [taskParameters.tts.example] }, false), usage('tasks[0].task'))
  assert.throws(
    () => workflow('animation', { layers: [layer, { ...layer, style: 'progress' }] }),
    usage('tasks[1].params.layers[1].style'),
  )
  assert.throws(
    () => workflow('grade', { ...reviewed.grade, grades: [{ mix: 101 }] }),
    usage('tasks[1].params.grades[0].mix'),
  )
  assert.throws(
    () => workflow('tracking', { ...reviewed.tracking, keys: [{ ...key, y: -1 }] }),
    usage('tasks[1].params.keys[0].y'),
  )
  assert.throws(
    () => workflow('reframe', { ...reviewed.reframe, subject: '人物' }),
    usage('tasks[1].params.subject'),
  )
  assert.throws(() => workflow('beats', { ...reviewed.beats, smart: true }), usage('tasks[1].params.smart'))
  assert.throws(
    () => workflow('montage', { ...reviewed.montage, prompt: '重新挑选' }),
    usage('tasks[1].params.prompt'),
  )
  assert.throws(
    () => workflow('speakers', { ...reviewed.speakers, local: true }),
    usage('tasks[1].params.local'),
  )
})

test('direct CLI parameters fail before any service calls and damaged approvals retain conflict codes', async (t) => {
  const signal = new AbortController().signal
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('no network for invalid input'))
  const run = (kind: string, params: Record<string, unknown>) =>
    creative(blank(), kind, params, signal, true, () => {}, true)
  await assert.rejects(
    assist(blank(), 'plan', { prompt: '放贴纸', local: 1 }, signal, true, () => {}),
    usage('task.local'),
  )
  for (const [kind, params, path] of [
    ['index', { assetId: '@1', kind: 'all' }, 'kind'],
    ['search', { assetId: '@1', part: -1, query: '测试' }, 'part'],
    ['find', { at: 2 }, 'at'],
    ['find', { limit: 201 }, 'limit'],
    ['find', { assetIds: ['@1', '@1'] }, 'assetIds'],
    ['shorts', { count: 11 }, 'count'],
    ['animation', { script: '说明', layers: [layer] }, 'script'],
    ['montage', { assetId: '@1', prompt: '简介', pins: [{ start: -1, end: 1 }] }, 'pins[0].start'],
    ['beats', { radius: 0 }, 'radius'],
    ['tracking', { clip: 1, target: 'blur', strength: 61 }, 'strength'],
    [
      'reframe',
      { clip: 1, frame: { x: 20, y: 50, keys: [{ ...key, time: -1 }] }, source },
      'frame.keys[0].time',
    ],
  ] as const)
    await assert.rejects(run(kind, params), usage('params.' + path))
  await assert.rejects(run('grade', { ...reviewed.grade, source: 'stale' }), {
    code: 'CONFLICT',
    exit: 3,
    path: 'params.source',
  })
  assert.equal(fetch.mock.callCount(), 0)
})
