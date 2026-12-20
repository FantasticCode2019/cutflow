import { isHandoffTarget } from '../../core/handoff'
import { validSegmentProgress, validSegmentSeconds } from '../../core/segments'
import { isAbsolute } from 'node:path'
import { isBrandCommand, isBrandItems } from '../../core/brandLibrary'
import { jobId, jobStates } from '../../core/automation'
import { validateWorkflow } from '../../core/folderWorkflow'
import { jobChannels } from '../../core/bridge'
import { isTranscriptionScope } from '../../core/transcriptionScope'
import { templates } from '../../core/delivery'
import { scanKinds, maxIssuesPerKind, type QualityReport } from '../../core/quality'
import { maxAssets } from '../../core/document'
import { validateEncoding, type Encoding } from '../../core/encoding'
import type { MessageName, Payloads, RequestName, WireArgs } from './channels'

type Check = (value: unknown) => boolean
const text = (v: unknown) => typeof v === 'string'
const id = (v: unknown) => typeof v === 'string' && v.length > 0
const number = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const count = (v: unknown) => number(v) && Number.isSafeInteger(v) && v >= 0
const flag: Check = (v) => typeof v === 'boolean'
const none: Check = (v) => v === undefined
const optional =
  (check: Check): Check =>
  (v) =>
    v === undefined || check(v)
const nullable =
  (check: Check): Check =>
  (v) =>
    v === null || check(v)
const oneOf =
  (...choices: unknown[]): Check =>
  (v) =>
    choices.includes(v)
const record = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype

// Reject holes in arrays instead of allowing Array.every to skip them.
const list =
  (check: Check, max = Infinity): Check =>
  (v) => {
    if (!Array.isArray(v) || v.length > max) return false
    for (const item of v) if (!check(item)) return false
    return true
  }
function fields(rules: Record<string, Check>): Check {
  const names = Object.keys(rules)
  return (v) => record(v) && names.every((key) => rules[key](v[key]))
}

const workflow: Check = (value) => {
  validateWorkflow(value)
  return true
}
const fraction: Check = (v) => number(v) && v >= 0 && v <= 1
const quality = oneOf(720, 1080, 2160)
const platform: Check = (v) => typeof v === 'string' && Object.hasOwn(templates, v)
const frames: Check = (v) => record(v) && Object.values(v).every(text)
const recording: Check = (v) => v instanceof Uint8Array
const encoding: Check = (v) => {
  if (!record(v)) return false
  // Use the same scalar constraints and messages as direct exports.
  validateEncoding(v as Encoding)
  return true
}
const selection: Check = (v) => Array.isArray(v) && v.length === 2 && number(v[0]) && number(v[1])
const asset = fields({ id, path: id, name: text, kind: oneOf('video', 'audio'), duration: number })
const shots = fields({ token: id, shots: list(fields({ start: number, end: number, text: id }), 40) })
const searchRanges = list(fields({ start: number, end: number }))
const searchLines = list(fields({ start: number, end: number, text: id, speaker: optional(text) }))
const searchIndex = fields({
  assetId: id,
  shotRanges: searchRanges,
  speechRanges: searchRanges,
  shots: searchLines,
  speech: searchLines,
  error: optional(text),
})
const cue = fields({ id, start: number, end: number, text })
const operation = fields({
  id,
  kind: id,
  status: oneOf('applied', 'pending', 'disabled'),
  start: number,
  end: number,
})
// The renderer supplies asset IDs. Registry hydration replaces all paths
// and checkProject validates the actual edit against the trusted assets.
const edit = {
  version: oneOf(1),
  revision: count,
  name: text,
  sequence: list(id),
  operations: list(operation),
  ratio: oneOf('16:9', '9:16', '1:1', 'original'),
}
const project = fields({ ...edit, assets: list(fields({ id }), maxAssets) })
const origin = fields({ file: id, version: id, revision: count })
const opened = fields({
  project,
  history: list(fields({ project, action: text })),
  relinked: flag,
  origin: optional(origin),
})
const steps = list(fields({ action: text, assetIds: list(id, maxAssets), edit: fields(edit) }), 10)
const mode = oneOf('movie', 'flat', 'batch')
const queueRequest = fields({
  project,
  mode,
  quality,
  encoding: optional(encoding),
  platform,
  frames,
  batchInputs: optional(list(id, maxAssets)),
  inspect: optional(flag),
  segmentSeconds: optional(validSegmentSeconds),
  selection: optional(selection),
})
// The asset registry and the quality desk both issue fresh session UUIDs.
// Paths only travel back in list rows for display, never as scan/preview requests.
const qualityId: Check = (v) =>
  typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v)
const qualityIds = list(qualityId, maxAssets)
const qualityPrefix = 'cutmedia://local/qc-'
const qualityUrl: Check = (v) =>
  typeof v === 'string' && v.startsWith(qualityPrefix) && qualityId(v.slice(qualityPrefix.length))
const maxQualityIssues = scanKinds.length * maxIssuesPerKind
const qualityCount = (v: unknown): v is number => number(v) && count(v) && v <= maxQualityIssues

function exactFields(rules: Record<string, Check>): Check {
  const check = fields(rules)
  return (v) => record(v) && check(v) && Object.keys(v).every((k) => Object.hasOwn(rules, k))
}

const qualityIssue = exactFields({
  kind: oneOf(...scanKinds),
  start: number,
  end: number,
  peakDb: optional(number),
  intentional: optional(flag),
})
const qualityShape = exactFields({
  duration: number,
  hasAudio: flag,
  truncated: optional(flag),
  issues: list(qualityIssue, maxQualityIssues),
})
const qualityReport: Check = (v) => {
  if (!qualityShape(v)) return false
  const { duration, hasAudio, issues } = v as QualityReport
  if (duration <= 0) return false
  const counts = { black: 0, freeze: 0, silence: 0, peak: 0 }
  for (const item of issues) {
    if (
      ++counts[item.kind] > maxIssuesPerKind ||
      item.start < 0 ||
      item.end <= item.start ||
      item.end > duration
    )
      return false
    if (!hasAudio && (item.kind === 'peak' || item.kind === 'silence')) return false
    if ((item.kind === 'peak') !== (item.peakDb !== undefined)) return false
    if (item.intentional !== undefined && item.kind !== 'black' && item.kind !== 'silence') return false
  }
  return true
}
const qualityRows = list(
  exactFields({
    id: qualityId,
    name: id,
    path: (v) => typeof v === 'string' && isAbsolute(v) && !v.includes('\0') && /\.mp4$/i.test(v),
    status: oneOf('waiting', 'running', 'done', 'failed', 'cancelled'),
    progress: fraction,
    pending: qualityCount,
    review: flag,
    error: optional(text),
  }),
)
const queue = list(
  fields({
    id,
    path: id,
    name: text,
    mode,
    quality,
    encoding,
    platform,
    inspect: optional(flag),
    segmentSeconds: optional(validSegmentSeconds),
    segments: optional(validSegmentProgress),
    status: oneOf('waiting', 'running', 'done', 'failed', 'cancelled', 'paused'),
    selection: optional(selection),
    progress: fraction,
  }),
)
const update: Check = (v) => {
  if (!record(v)) return false
  if (oneOf('none', 'timeout', 'limited', 'network', 'invalid')(v.status)) return true
  return (
    oneOf('current', 'available', 'ahead')(v.status) &&
    id(v.latest) &&
    optional(fields({ name: id, size: count, sha256: id }))(v.installer)
  )
}

const short: Check = (v) => typeof v === 'string' && v.length <= 4096 && !/[\0-\x1f\x7f]/.test(v)
const serviceDraft = fields({ url: short, model: short, key: optional(nullable(short)) })
const serviceView = fields({ url: text, model: text, key: none })
const modelFields = { speech: oneOf('off', 'local', 'remote'), localModel: short, useLLM: flag }
const serviceState = fields({ locked: flag, hasKey: flag })
const modelSettings = fields({
  revision: id,
  draft: fields({ ...modelFields, asr: serviceView, llm: serviceView }),
  asr: serviceState,
  llm: serviceState,
  bundled: flag,
})
const cacheType = oneOf('proxies', 'proofs', 'analysis', 'segments')
const usage = list(fields({ kind: cacheType, bytes: count, retained: count, files: count, busy: flag }), 4)

// Each method must specify a check for every positional argument (including
// optional arguments) and its return value. Deeper rules live in the domain.
type Checks<T extends unknown[]> = { [I in keyof T]-?: Check }
const calls: { [K in RequestName]: [Checks<WireArgs<K>>, Check] } = {
  appVersion: [[], id],
  checkUpdate: [[], update],
  downloadInstaller: [[id], none],
  checkInstaller: [[id], oneOf('matched', 'mismatch', null)],
  openReleases: [[], none],
  settings: [[], none],
  intelligence: [[id, record], record],
  connections: [
    [
      (v) =>
        record(v) &&
        (v.action === 'list' ||
          (v.action === 'save' &&
            fields({
              id: short,
              kind: oneOf('json', 'mcp', 'tts'),
              title: short,
              url: short,
              model: short,
              voice: short,
              key: optional(nullable(short)),
            })(v.value)) ||
          ((v.action === 'remove' || v.action === 'tools') && id(v.id)) ||
          (v.action === 'invoke' &&
            id(v.id) &&
            typeof v.input === 'string' &&
            v.input.length <= 64000 &&
            optional(short)(v.tool))),
    ],
    fields({
      entries: list(
        fields({
          id,
          title: id,
          kind: oneOf('json', 'mcp', 'tts'),
          url: id,
          hasKey: flag,
          key: none,
          token: none,
        }),
        24,
      ),
      output: optional(text),
      file: optional(id),
      asset: optional(asset),
      tools: optional(list(fields({ name: id, schema: text, description: text }), 256)),
    }),
  ],
  modelSettings: [[], modelSettings],
  saveModels: [
    [id, fields({ ...modelFields, asr: serviceDraft, llm: serviceDraft }), optional(flag)],
    modelSettings,
  ],
  chooseWhisper: [[], nullable(short)],
  testService: [[id, oneOf('asr', 'llm'), serviceDraft], id],
  inspectRuntime: [[], list(fields({ label: id, ok: flag, detail: id }))],
  cacheUsage: [[], usage],
  cleanCache: [[cacheType], usage],
  capabilities: [[], fields({ asr: oneOf('local', 'remote', null), llm: nullable(text) })],

  smoothPreview: [[id, optional(flag)], nullable(id)],
  pick: [[count, optional(flag)], list(asset)],
  gifBytes: [[id], recording],
  scanOffline: [[list(id, maxAssets)], nullable(list(fields({ id, name: text }), maxAssets))],
  connectOffline: [[id, flag], nullable(asset)],
  brandLibrary: [[isBrandCommand], nullable(isBrandItems)],
  loadBrand: [[id, count, optional(list(id, maxAssets))], asset],
  builtinSticker: [[id, count], asset],
  runSkill: [
    [
      fields({
        tool: id,
        ids: list(id, maxAssets),
        previewAt: optional(number),
        params: (v) =>
          record(v) &&
          Object.keys(v).length <= 40 &&
          Object.values(v).every((x) => number(x) || (typeof x === 'string' && x.length <= 16000)),
      }),
      count,
    ],
    nullable(
      fields({
        message: text,
        frame: optional(text),
        file: optional(id),
        asset: optional(asset),
        rect: optional(fields({ x: count, y: count, width: count, height: count })),
      }),
    ),
  ],
  drop: [[list(id), count], list(asset)],
  demo: [[], list(asset)],
  speechSample: [[], list(asset)],
  extractAudio: [[id, count], nullable(asset)],
  align: [[id, id], number],
  gradeFrame: [
    [project, count, oneOf('grade-source', 'grade-preview', 'grade-reference')],
    fields({ width: count, height: count, data: recording }),
  ],
  mediaIndex: [[list(id, 8)], list(searchIndex, 8)],
  indexSpeech: [[id, count], searchIndex],
  storyboard: [
    [id, count],
    fields({
      token: id,
      frames: list(fields({ start: number, end: number, time: number, pixels: recording }), 40),
    }),
  ],
  sceneIndex: [[id, count, optional(shots)], shots],
  musicBeats: [[id, number, number], list(number, 4000)],
  analyzeScenes: [
    [id, optional(count)],
    fields({
      assetId: id,
      start: number,
      end: number,
      scenes: list(fields({ start: number, end: number, frames: Array.isArray })),
    }),
  ],

  open: [[optional(id)], nullable(opened)],
  recent: [[], list(fields({ key: id, name: text, draft: flag, modified: optional(number) }))],
  backup: [[id, project, steps], none],
  forget: [[id], none],
  save: [
    [project, steps, optional(origin)],
    nullable((v) => record(v) && ('reload' in v ? !('saved' in v) && opened(v.reload) : origin(v.saved))),
  ],

  previewSpeech: [[recording], text],
  transcribe: [[recording], text],
  dictate: [[recording], text],
  transcript: [[project, oneOf('auto', 'zh', 'en'), optional(isTranscriptionScope)], list(cue)],
  translateSpeech: [[project], list(cue)],
  translateCaptions: [[list(text), id], nullable(list(text))],
  identifySpeakers: [[project, optional(oneOf('stereo', 'mixed', 'cross'))], list(cue)],
  clearAnalysisCache: [[], none],
  importSrt: [[], nullable(list(cue))],
  exportSrt: [[project], flag],
  plan: [
    [
      text,
      project,
      number,
      optional(fields({ start: number, end: number, speed: number, volume: number, zoom: number })),
      optional(flag),
      optional(list(text, 3)),
      optional(id),
    ],
    list(operation),
  ],
  silence: [[project], list(operation)],

  warmProof: [
    [project, frames, selection],
    fields({ start: number, end: number, parts: count, reused: count, hit: flag, continuous: flag }),
  ],
  proof: [
    [project, frames, optional(platform), optional(quality), optional(selection)],
    fields({ url: id, start: number, end: number, parts: count, reused: count, hit: flag, continuous: flag }),
  ],
  reviewHandoff: [
    [project, isHandoffTarget, quality],
    fields({
      target: isHandoffTarget,
      width: count,
      height: count,
      fps: number,
      duration: number,
      clips: count,
      shots: count,
      captions: count,
      estimatedBytes: count,
      originals: list(text, maxAssets),
      contents: list(text),
      warnings: list(text),
      blockers: list(text),
    }),
  ],
  exportHandoff: [[project, isHandoffTarget, quality, frames], nullable(id)],
  packageProject: [[project], nullable(id)],
  inspectRecipe: [
    [project],
    fields({
      missing: list(id, maxAssets),
      conflicts: list(fields({ reason: id, operations: list(id), asset: optional(id) })),
    }),
  ],
  saveRecipe: [[project], nullable(id)],
  batch: [
    [project, quality, platform, optional(encoding), optional(list(id, maxAssets)), optional(flag)],
    nullable(id),
  ],
  exportVideo: [
    [
      project,
      quality,
      frames,
      optional(platform),
      optional(flag),
      optional(encoding),
      optional(selection),
      optional(flag),
      optional(validSegmentSeconds),
    ],
    nullable(id),
  ],
  enqueueExport: [[queueRequest], nullable(id)],
  chooseWorkflowFolder: [[oneOf('folder', 'destination')], nullable(id)],
  workflowSources: [[id], list(id, 500)],
  openWorkflow: [
    [],
    nullable(fields({ draft: workflow, reselect: list(oneOf('folder', 'destination'), 2) })),
  ],
  saveWorkflow: [[workflow], nullable(id)],
  checkWorkflow: [
    [workflow],
    fields({ token: id, items: list(fields({ input: id, duration: number, files: list(id, 21) }), 500) }),
  ],
  runWorkflow: [
    [id, nullable(count)],
    nullable(fields({ id: (v) => typeof v === 'string' && jobId(v), directory: id })),
  ],
  revealWorkflowFolder: [[id], none],
  automationJobs: [
    [],
    list(
      fields({
        id,
        name: text,
        status: oneOf(...jobStates),
        attempt: count,
        created: count,
        updated: count,
        total: count,
        completed: count,
        stage: text,
        progress: optional(fraction),
        error: optional(text),
        remote: flag,
      }),
    ),
  ],
  automationAction: [
    [oneOf('cancel', 'retry', 'remove'), (v: unknown) => typeof v === 'string' && jobId(v)],
    none,
  ],
  qualitySources: [[qualityIds], qualityIds],
  qualityList: [[], qualityRows],
  qualityPick: [[], qualityIds],
  qualityDetail: [[qualityId], exactFields({ url: qualityUrl, report: qualityReport })],
  qualityMark: [[qualityId, (v) => qualityCount(v) && v < maxQualityIssues, flag], qualityReport],
  qualityAction: [[oneOf('clear', 'cancel', 'remove', 'retry'), optional(qualityId)], none],
  exportQueue: [[], queue],
  queueAction: [[oneOf('cancel', 'retry', 'remove', 'clear', 'resume'), optional(id)], none],
}

export const messageChecks: { [K in MessageName]: Checks<WireArgs<K>> } = {
  discardImports: [list(id, maxAssets)],
  retain: [list(id, maxAssets)],
  cancel: [oneOf(...jobChannels)],
}
export const eventChecks: Record<keyof Payloads, Check> = {
  status: text,
  progress: fraction,
  'proof-progress': fraction,
  'export-segments': validSegmentProgress,
  'media-index-progress': text,
  'transcript-progress': text,
  'queue-changed': queue,
  'workflow-progress': fraction,
  strip: fields({ id, strip: id }),
  peaks: fields({ id, peaks: list(number) }),
}

export function validArgs(args: unknown[], checks: Check[]) {
  return args.length <= checks.length && checks.every((check, i) => check(args[i]))
}

export function checkRequest(name: RequestName, args: unknown[]) {
  const wrongTarget = name === 'qualityAction' && (args[0] === 'clear') !== (args[1] === undefined)
  if (wrongTarget || !validArgs(args, calls[name][0])) throw Error('无效的请求参数 · ' + name)
}

export function checkReply(name: RequestName, value: unknown) {
  if (!calls[name][1](value)) throw Error('无效的返回数据 · ' + name)
}
