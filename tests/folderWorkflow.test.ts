import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  maxWorkflowRenders,
  newWorkflow,
  stepLimits,
  validateWorkflow,
  type FolderWorkflow,
  type WorkflowStep,
} from '../src/core/folderWorkflow'
import { parseWorkflow, workflowManifest } from '../src/desktop/folderManifest'

const draft = (): FolderWorkflow => ({
  ...newWorkflow(),
  folder: '/Volumes/原片',
  destination: '/Users/剪辑/成片',
})
const cli = (fields: Record<string, unknown>, folder = '../原片') => ({
  folder,
  template: { inputs: ['{file}'], ...fields },
})
const open = (fields: Record<string, unknown>) => parseWorkflow(cli(fields), '/work/manifests')

test('new workflows have independent visible defaults and require folder selection', () => {
  const fresh = newWorkflow()
  assert.throws(() => validateWorkflow(fresh), /素材/)
  assert.throws(() => validateWorkflow({ ...fresh, folder: '/source' }), /输出/)
  assert.deepEqual(fresh, {
    folder: '',
    destination: '',
    steps: [],
    project: '{index}-{name}.cutflow',
    ratio: 'original',
    fps: 30,
    renders: [
      { file: '{index}-{name}-youtube.mp4', template: 'youtube', height: 720, codec: 'h264' },
      { file: '{index}-{name}-shorts.mp4', template: 'shorts', height: 720, codec: 'h264' },
    ],
  })
  fresh.renders.pop()
  assert.equal(newWorkflow().renders.length, 2)
  const source = draft()
  const saved = workflowManifest(source)
  assert.equal(saved.template.name, '{name}')
  assert.deepEqual(saved.template.inputs, ['{file}'])
  assert.equal(saved.template.project, source.destination + '/' + source.project)
  assert.equal(saved.template.renders[0].file, source.destination + '/' + source.renders[0].file)
  assert.equal('steps' in saved.template, false)
  assert.deepEqual(parseWorkflow(JSON.parse(JSON.stringify(saved)), '/other'), source)
  source.project = ''
  assert.equal('project' in workflowManifest(source).template, false)
})

test('round trips all editable step kinds, time bases, labels and per-output formats', () => {
  const source = draft()
  source.fps = 29.97
  source.ratio = '1:1'
  source.project = ''
  source.renders[1] = { file: '竖版-{name}.mp4', codec: 'hevc', template: 'reels', height: 2160 }
  source.steps = [
    { kind: 'cut', start: 0, end: 1 },
    { kind: 'split', start: 2, clock: 'source' },
    { kind: 'speed', start: 1, end: 2, value: 0.25 },
    { kind: 'volume', start: 0, end: 1, value: 0, clock: 'output' },
    { kind: 'caption', text: '第 {index} 段\n{name}', start: 0, end: 3, clock: 'output' },
    { kind: 'fade', start: 4, end: 5 },
    { kind: 'motion', start: 5, end: 6, value: 1.5 },
    { kind: 'zoom', start: 6, end: 7, value: 3 },
  ]
  const saved = workflowManifest(source)
  const opened = parseWorkflow(saved, '/other')
  assert.deepEqual(opened, source)
  opened.steps[0].start = 0.2
  saved.template.renders[0].height = 2160
  assert.equal(saved.template.steps![0].start, 0)
  assert.equal(source.renders[0].height, 720)
})

test('imports CLI defaults and resolves a single output relative to the manifest directory', () => {
  assert.deepEqual(open({ output: '{name}.mp4' }), {
    folder: '/work/原片',
    destination: '/work/manifests',
    project: '',
    fps: 30,
    ratio: '16:9',
    steps: [],
    renders: [{ file: '{name}.mp4', template: 'current', height: 1080, codec: 'h264' }],
  })
})

test('preserves edit task order before final steps and output/export before renders', () => {
  const steps: WorkflowStep[] = [
    { kind: 'split', start: 5, end: 5 },
    { kind: 'cut', start: 2, end: 3, clock: 'source' },
    { kind: 'caption', start: 2, end: 3, clock: 'output', text: '{name}' },
  ]
  const opened = open({
    tasks: [
      { task: 'edit', steps: [steps[0]] },
      { task: 'edit', steps: [steps[1]] },
    ],
    steps: [steps[2]],
    fps: 23.976,
    ratio: '9:16',
    project: '../dest/./{index}.cutflow',
    output: '../dest/{index}-one.mp4',
    export: { height: 720, codec: 'hevc', template: 'tiktok' },
    renders: [{ file: '/work/dest/two.mp4', template: 'youtube' }],
  })
  assert.deepEqual(opened, {
    folder: '/work/原片',
    destination: '/work/dest',
    steps,
    project: '{index}.cutflow',
    fps: 23.976,
    ratio: '9:16',
    renders: [
      { file: '{index}-one.mp4', template: 'tiktok', height: 720, codec: 'hevc' },
      { file: 'two.mp4', template: 'youtube', height: 1080, codec: 'h264' },
    ],
  })
  assert.deepEqual(parseWorkflow(workflowManifest(opened), '/moved'), opened)
})

test('supports Windows drive paths, UNC shares, and opening absolute workflows on another platform', () => {
  const base = 'C:\\Users\\剪辑\\清单'
  const opened = parseWorkflow(cli({ output: '..\\成片\\{index}.mp4' }, '..\\原片'), base)
  assert.equal(opened.folder, 'C:\\Users\\剪辑\\原片')
  assert.equal(opened.destination, 'C:\\Users\\剪辑\\成片')
  opened.destination = '\\\\media\\共享\\成片'
  opened.project = '{name}.cutflow'
  const saved = workflowManifest(opened)
  assert.equal(saved.template.project, opened.destination + '\\{name}.cutflow')
  assert.deepEqual(parseWorkflow(saved, base), opened)
  assert.deepEqual(parseWorkflow(saved, '/Mac'), opened)
  assert.deepEqual(parseWorkflow(workflowManifest(draft()), base), draft())
  for (const output of ['C:relative.mp4', 'D:\\{name}\\video.mp4', '\\root.mp4', '\\\\?\\D:\\clip.mp4'])
    assert.throws(() => parseWorkflow(cli({ output }), base))
  assert.throws(() => parseWorkflow(cli({ output: 'relative.mp4' }, 'C:\\source'), '/foreign'))
})

test('rejects invalid settings, uneditable fields and unsafe or ambiguous filenames', () => {
  const valid = draft()
  const render = valid.renders[0]
  const invalid = (patch: Record<string, unknown>) =>
    assert.throws(() => validateWorkflow({ ...valid, ...patch }))
  for (const patch of [
    { extra: true },
    { folder: 'videos' },
    { destination: '../out' },
    { folder: '/tmp/{index}' },
    { destination: '/out/{name}' },
    { destination: '/out/../escape' },
    { destination: '/out\nmessage' },
    { destination: 'C:\\out:stream' },
    { project: '../foo.cutflow' },
    { project: 'foo.mp4' },
    { project: '{file}.cutflow' },
    { project: null },
    { fps: 0 },
    { fps: 60.1 },
    { fps: '30' },
    { ratio: '4:3' },
    { steps: null },
    { renders: [] },
    { renders: [null] },
    { renders: Array.from({ length: maxWorkflowRenders + 1 }, (_, i) => ({ ...render, file: i + '.mp4' })) },
  ])
    invalid(patch)
  for (const patch of [
    { template: '__proto__' },
    { template: 'unknown' },
    { codec: 'av1' },
    { height: 480 },
    { quality: 'high' },
  ])
    invalid({ renders: [{ ...render, ...patch }] })
  for (const file of [
    '',
    '.mp4',
    'foo.mov',
    '/tmp/foo.mp4',
    '../foo.mp4',
    '..\\foo.mp4',
    'C:foo.mp4',
    'bad\0.mp4',
    'AUX.mp4',
    'CON.subtitle.mp4',
    'Lpt1.mp4',
    'a\u202Emp4.mp4',
    'a*.mp4',
    '{file}.mp4',
    '{bad}.mp4',
    '{{name}}.mp4',
  ])
    invalid({ renders: [{ ...render, file }] })
  invalid({
    renders: [
      { ...render, file: 'É.mp4' },
      { ...render, file: 'e\u0301.MP4' },
    ],
  })
})

test('validates step-specific fields, ranges and inclusive numeric limits', () => {
  const check = (step: unknown) => validateWorkflow({ ...draft(), steps: [step] })
  const time = { start: 0, end: 1 }
  for (const step of [
    null,
    { ...time, kind: 'effect' },
    { ...time, kind: 'cut', clock: 'input' },
    { ...time, kind: 'fade', value: 0.5 },
    { ...time, kind: 'caption', text: ' ' },
    { ...time, kind: 'caption', text: '{file}' },
    { ...time, kind: 'caption', text: 'abc', emphasis: true },
    { kind: 'cut', start: 0 },
    { kind: 'split', start: 0 },
    { kind: 'split', start: 1, end: 2 },
    { kind: 'fade', start: -1, end: 0 },
    { kind: 'cut', start: 1, end: 1 },
    { kind: 'cut', start: 0, end: Infinity },
    { kind: 'cut', start: NaN, end: 1 },
  ])
    assert.throws(() => check(step))
  for (const [kind, [min, max]] of Object.entries(stepLimits)) {
    check({ kind, ...time, value: min })
    check({ kind, ...time, value: max })
    for (const value of [min - 0.01, max + 0.01, NaN, undefined, '1'])
      assert.throws(() => check({ kind, ...time, value }))
  }
  assert.throws(() => check({ kind: 'volume', ...time, value: 50 }), /0% 至 100%/)
})

test('never drops unsupported jobs, paid tasks, steps, export options or input substitutions', () => {
  const single = { output: 'out.mp4' }
  assert.throws(() => parseWorkflow({ ...cli(single), jobs: [] }, '/base'))
  for (const patch of [
    { name: 'custom' },
    { inputs: ['one.mp4'] },
    { inputs: ['{file}', 'two.mp4'] },
    { source: 'project.cutflow' },
    { subtitles: 'sub.srt' },
    { steps: [] },
    { tasks: null },
    { tasks: [{ task: 'edit', steps: [] }] },
    { tasks: [{ task: 'tts', text: '收费', file: 'voice.mp3' }] },
    { tasks: [{ task: 'creative' }] },
    { tasks: [{ task: 'edit', steps: [{ kind: 'split', start: 2 }], prompt: 'extra' }] },
    { tasks: Array.from({ length: 51 }, () => ({ task: 'edit', steps: [{ kind: 'split', start: 1 }] })) },
    { export: { fps: 30 } },
    { export: { bitrate: 8 } },
    { renders: [{ file: 'extra.mp4', start: 1 }] },
    { renders: [] },
    { export: null },
    JSON.parse('{"__proto__":{}}'),
  ])
    assert.throws(() => open({ ...single, ...patch }))
  assert.throws(() => open({ export: { codec: 'h264' }, renders: [{ file: 'foo.mp4' }] }))
  assert.throws(() => open({ project: '{name}.cutflow' }))
})

test('rejects dynamic parent directories before normalization and split output directories', () => {
  for (const output of ['{name}/video.mp4', './{index}/../video.mp4', '/tmp/{file}/video.mp4', 'clip.mp4/'])
    assert.throws(() => open({ output }))
  assert.throws(() => open({ output: 'one/a.mp4', project: 'two/a.cutflow' }), /同一输出/)
  assert.throws(() => open({ output: 'one/a.mp4', renders: [{ file: 'two/b.mp4' }] }), /同一输出/)
})
