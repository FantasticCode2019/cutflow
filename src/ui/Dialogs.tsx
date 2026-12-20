import { isMaster, type HandoffTarget } from '../core/handoff'
import { HandoffReview, useHandoffReview } from './HandoffReview'
import { commonRates } from '../core/editClock'
import { selectPackage, variantScope } from '../core/packageScope'
import { Updates } from './Updates'
import { batchAssets, mediaRoles, roleNames } from '../core/mediaRoles'
import { templates, delivery, sharedProcessing } from '../core/delivery'
import { nearbyRange } from '../core/nearby'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Operation, Project, Timeline } from '../core/types'
import { compile, validate } from '../core/timeline'
import type { Capability } from '../core/bridge'
import { frameSize, type Quality } from '../core/frameSize'
import { Modal, labels, stamp } from './common'
import { captionFrames } from './Preview'
import type { CaptionScope } from '../core/captionStyle'
import { CaptionStyleEditor } from './CaptionStyleEditor'
import { segmentLabel, type SegmentProgress } from '../core/segments'
import { Preflight, usePreflight } from './Preflight'
import { exportWindow } from '../core/exportRange'
import { proofPlan, type ProofInfo } from '../core/proof'
import { defaultEncoding, validateEncoding, type Encoding } from '../core/encoding'
import { encodingLabel, qualityLabels } from './encoding'
import { RecipeChecklist, useRecipeReview } from './RecipeReview'
import './encoding.css'

export function Edit({
  project,
  op,
  close,
  apply,
  exists,
}: {
  project: Project
  op: Operation
  close: () => void
  apply: (op: Operation, scope?: CaptionScope) => void
  exists: boolean
}) {
  const [draft, setDraft] = useState(op),
    [scope, setScope] = useState<CaptionScope>('single'),
    [error, setError] = useState('')
  const separateText =
    op.kind === 'caption' &&
    op.cueId &&
    project.transcript?.some((c) => c.id === op.cueId && c.text !== op.text)
  const patch = (fields: Partial<Operation>) => setDraft({ ...draft, ...fields })
  const split = draft.kind === 'split'
  const max = draft.kind === 'motion' ? 1.5 : draft.kind === 'speed' ? 4 : draft.kind === 'zoom' ? 3 : 1
  const min = draft.kind === 'motion' ? 1 : draft.kind === 'speed' ? 0.25 : draft.kind === 'zoom' ? 1 : 0
  const timing = (
    <>
      <p>下方时间以原片为准，单位为秒。</p>
      <div className="pair">
        <label>
          {split ? '分割位置' : '开始时间'}
          <input
            type="number"
            step="any"
            min={0}
            required
            defaultValue={+draft.start.toFixed(4)}
            onChange={(e) =>
              patch({ start: e.target.valueAsNumber, ...(split ? { end: e.target.valueAsNumber } : {}) })
            }
          />
        </label>
        {!split && (
          <label>
            结束时间
            <input
              type="number"
              step="any"
              min={0}
              required
              defaultValue={+draft.end.toFixed(4)}
              onChange={(e) => patch({ end: e.target.valueAsNumber })}
            />
          </label>
        )}
      </div>
    </>
  )
  return (
    <Modal title={draft.detached ? '分离音频' : labels[op.kind]} close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          try {
            validate(draft, project)
            if (project.operations.some((o) => o.detached)) {
              const operations = exists
                ? project.operations.map((o) => (o.id === draft.id ? draft : o))
                : [...project.operations, draft]
              compile({ ...project, operations })
            }
            apply(draft, scope)
          } catch (e) {
            setError((e as Error).message)
          }
        }}
      >
        {op.kind === 'caption' ? (
          <CaptionStyleEditor project={project} draft={draft} patch={patch} scope={scope} setScope={setScope}>
            {timing}
            <label>
              {separateText ? '字幕文字 · 逐字稿原文会保留' : '字幕文字'}
              <textarea
                autoFocus
                required
                value={draft.text ?? ''}
                onChange={(e) => patch({ text: e.target.value })}
                maxLength={Math.max(500, op.text?.length ?? 0)}
              />
            </label>
            <label className="emphasis-field">
              <input
                type="checkbox"
                checked={!!draft.emphasis}
                onChange={(e) => patch({ emphasis: e.target.checked })}
              />
              重点字幕 · {draft.captionStyle ? '原位弹入' : '居中弹入'}
            </label>
          </CaptionStyleEditor>
        ) : (
          timing
        )}
        {(op.kind === 'music' || op.kind === 'overlay') && (
          <label>
            {draft.detached
              ? '原始音频 · 更换后转为普通配乐'
              : op.kind === 'music'
                ? '音乐素材'
                : '画面素材 · 保留主轨声音'}
            <select
              value={draft.assetId}
              onChange={(e) =>
                patch({
                  assetId: e.target.value,
                  mediaOffset: e.target.value === op.assetId ? op.mediaOffset : undefined,
                  detached: e.target.value === op.assetId ? op.detached : undefined,
                })
              }
            >
              {project.assets
                .filter((a) => a.kind === (op.kind === 'music' ? 'audio' : 'video'))
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
            </select>
          </label>
        )}
        {draft.value != null && (
          <label>
            {max === 1 ? '音量' : '倍数'}
            <strong>{max === 1 ? Math.round(draft.value * 100) + '%' : draft.value + '×'}</strong>
            <input
              aria-label="调整数值"
              type="range"
              min={min}
              max={max}
              step=".01"
              value={draft.value}
              onChange={(e) => patch({ value: +e.target.value })}
            />
          </label>
        )}
        {error && <p className="error">{error}</p>}
        <footer>
          {exists && op.kind === 'cut' && op.status === 'applied' && (
            <button type="button" className="secondary" onClick={() => apply({ ...op, status: 'disabled' })}>
              恢复这段
            </button>
          )}
          <div className="spacer" />
          <button type="button" onClick={close}>
            取消
          </button>
          <button className="primary">{exists ? '保存修改' : '应用'}</button>
        </footer>
      </form>
    </Modal>
  )
}

function DeliveryOptions({
  platform,
  setPlatform,
  quality,
  setQuality,
}: {
  platform: string
  setPlatform: (id: string) => void
  quality: Quality
  setQuality: (q: Quality) => void
}) {
  return (
    <>
      <label>
        平台模板
        <select value={platform} onChange={(e) => setPlatform(e.target.value)}>
          {Object.entries(templates).map(([id, t]) => (
            <option value={id} key={id}>
              {t.label}
              {t.ratio ? ' · ' + t.ratio : ''}
            </option>
          ))}
        </select>
      </label>
      <label>
        画面尺寸
        <select value={quality} onChange={(e) => setQuality(+e.target.value as Quality)}>
          <option value="2160">2160p · 4K</option>
          <option value="1080">1080p</option>
          <option value="720">720p</option>
        </select>
      </label>
    </>
  )
}

export function Delivery({
  project,
  timeline,
  close,
  done,
  queued,
  busy,
  initialTool,
  selection,
  seek,
  locate,
}: {
  project: Project
  timeline: Timeline
  close: () => void
  done: (path: string, inspect: boolean) => void
  seek: (time: number) => void
  queued: () => void
  initialTool?: string
  selection?: [number, number]
  locate: (op: Operation) => void
  busy: (v: boolean) => void
}) {
  const [quality, setQuality] = useState<Quality>(1080),
    [progress, setProgress] = useState<number | null>(null),
    [error, setError] = useState('')
  const [mode, choose] = useState(
    initialTool === 'batch' ? 'batch' : initialTool === 'render' ? 'recipe' : 'movie',
  )
  const [platform, setPlatform] = useState(initialTool === 'waveform' ? 'audiogram' : 'current')
  const projectRate = project.fps ?? defaultEncoding.fps
  const [rate, setRate] = useState(commonRates.includes(projectRate) ? String(projectRate) : 'custom')
  const [customRate, setCustomRate] = useState(commonRates.includes(projectRate) ? '' : String(projectRate))
  const [codec, setCodec] = useState(defaultEncoding.codec)
  const [macHardware, setMacHardware] = useState(window.cutflow.appleSilicon)
  const [preset, setPreset] = useState(defaultEncoding.quality)
  const [targetBitrate, setTargetBitrate] = useState(false)
  const [bitrate, setBitrate] = useState('12')
  const { project: target, template } = delivery(project, platform)
  const size = frameSize(target, quality)
  const batch = mode === 'batch',
    portable = mode === 'portable',
    recipe = mode === 'recipe'
  const framed = !batch && target.ratio === '9:16' && timeline.clips.some((c) => c.reframe)
  const [inputs, setInputs] = useState(() => new Set(batchAssets(project).map((a) => a.id)))
  const visuals = project.assets.filter((a) => a.kind === 'video')
  const roles = mediaRoles(project)
  const [packageScope, setPackageScope] = useState('all')
  const bundle = portable ? selectPackage(project, packageScope) : project
  const handoff = mode === 'handoff'
  const [software, setSoftware] = useState<HandoffTarget>('jianying')
  const assessment = useHandoffReview(project, handoff ? software : undefined, quality)
  const video = !portable && !recipe && !handoff
  const [onlyRange, setOnlyRange] = useState(false)
  const selectedRange = video && !batch && onlyRange ? selection : undefined
  const converting = recipe || mode === 'flat'
  const status = useRecipeReview(project, converting)
  const recipeBlocked =
    converting &&
    (!status.review || status.review.missing.length > 0 || (recipe && status.review.conflicts.length > 0))
  let frameRange: ReturnType<typeof exportWindow> | undefined
  let encoding: Encoding | undefined
  let invalid = batch && !inputs.size ? '请至少勾选一项批量处理的素材' : ''
  if (handoff) invalid = assessment?.error ?? assessment?.plan?.blockers.join(' · ') ?? ''
  if (video) {
    try {
      encoding = validateEncoding({
        fps: Number(rate === 'custom' ? customRate : rate),
        codec,
        quality: preset,
        macHardware,
        bitrate: targetBitrate ? Number(bitrate) : undefined,
      })
      if (selectedRange) frameRange = exportWindow(timeline.duration, encoding.fps, selectedRange, mode)
    } catch (e) {
      invalid = (e as Error).message
    }
  }
  const [inspect, setInspect] = useState(false)
  const [interval, setIntervalSeconds] = useState(0)
  const [segments, setSegments] = useState<SegmentProgress>()
  const length = selectedRange ? selectedRange[1] - selectedRange[0] : timeline.duration
  const canSegment = video && !batch && !invalid && length > 10
  const segmentSeconds = canSegment && interval > 0 && interval < length ? interval : undefined
  const checks = usePreflight(
    project,
    timeline,
    platform,
    quality,
    video && !invalid ? encoding?.fps : undefined,
    selectedRange,
    batch ? inputs : undefined,
  )
  const blocked = handoff ? !assessment?.plan : recipeBlocked || checks.blocked
  const running = progress !== null
  const job = useRef<AbortController | null>(null)
  const cancel = () => {
    job.current?.abort()
    if (progress !== null) window.cutflow.cancel('export')
    else close()
  }
  async function render(background = false) {
    if (running || invalid || blocked) return
    const ctrl = new AbortController()
    job.current = ctrl
    setProgress(0)
    setError('')
    busy(true)
    setSegments(undefined)
    const stop = window.cutflow.onProgress(setProgress)
    const stopSegments = window.cutflow.onSegments(setSegments)
    try {
      if (handoff) {
        const frames =
          software === 'stems'
            ? {}
            : await captionFrames(
                isMaster(software) ? timeline : { ...timeline, captions: [] },
                frameSize(project, quality),
                ctrl.signal,
              )
        ctrl.signal.throwIfAborted()
        const path = await window.cutflow.exportHandoff(project, software, quality, frames)
        if (path) done(path, false)
        return
      }
      const frames = recipe || batch || portable ? {} : await captionFrames(timeline, size, ctrl.signal)
      ctrl.signal.throwIfAborted()
      if (background && (mode === 'movie' || mode === 'flat' || mode === 'batch')) {
        const id = await window.cutflow.enqueueExport({
          project,
          quality,
          platform,
          frames,
          mode,
          encoding,
          selection: selectedRange,
          batchInputs: batch ? [...inputs] : undefined,
          inspect,
          segmentSeconds,
        })
        if (id) queued()
        return
      }
      const path = portable
        ? await window.cutflow.packageProject(bundle)
        : recipe
          ? await window.cutflow.saveRecipe(project)
          : batch
            ? await window.cutflow.batch(project, quality, platform, encoding, [...inputs], inspect)
            : await window.cutflow.exportVideo(
                project,
                quality,
                frames,
                platform,
                mode === 'flat',
                encoding,
                selectedRange,
                inspect,
                segmentSeconds,
              )
      if (path) done(path, video && inspect)
    } catch (e) {
      setError(String(e).includes('AbortError') ? '已取消导出' : (e as Error).message)
    } finally {
      job.current = null
      stop()
      stopSegments()
      setProgress(null)
      busy(false)
    }
  }
  return (
    <Modal title="导出视频" close={cancel}>
      <section className="delivery">
        <div className="delivery-body" onChange={() => setError('')}>
          <p className="delivery-name">
            <span title={project.name}>{project.name}</span> · {stamp(timeline.duration)}
            {video && !batch && !selection && <span>· 可在时间线上拖出选区再导出</span>}
          </p>
          <label>
            导出内容
            <select disabled={running} value={mode} onChange={(e) => choose(e.target.value)}>
              <option value="movie">成片视频 · MP4</option>
              <option value="handoff">剪辑软件交接 · 剪映 / Premiere / ProRes / WAV</option>
              <option value="batch">批量处理 · 每个视频素材单独导出</option>
              <option value="recipe">可编辑工程 · ffmpeg-skill JSON</option>
              <option value="portable">打包工程 · 选择原片范围</option>
              <option value="flat">合成工程 · MP4 与引用成片的 JSON</option>
            </select>
          </label>
          {video && !batch && selection && (
            <label className="delivery-scope">
              导出范围
              <select
                value={selectedRange ? 'range' : 'all'}
                disabled={running}
                onChange={(e) => setOnlyRange(e.target.value === 'range')}
              >
                <option value="all">全片 · {stamp(timeline.duration)}</option>
                {selection && (
                  <option value="range">
                    仅选区 · {stamp(selection[0])} – {stamp(selection[1])}
                  </option>
                )}
              </select>
              {frameRange && (
                <small>
                  按成片时间导出 {frameRange.toFrame - frameRange.fromFrame}{' '}
                  帧，不含出点帧，保留跨边界的转场与混音。
                </small>
              )}
            </label>
          )}
          {converting && (
            <RecipeChecklist
              key={mode}
              project={project}
              timeline={timeline}
              status={status}
              flat={!recipe}
              disabled={running}
              locate={locate}
              flatten={() => {
                setError('')
                choose('flat')
              }}
            />
          )}
          {handoff ? (
            <HandoffReview
              plan={assessment?.plan}
              target={software}
              choose={setSoftware}
              quality={quality}
              setQuality={setQuality}
              running={running}
              failed={!!invalid}
            />
          ) : portable ? (
            <>
              <label>
                打包范围
                <select
                  value={packageScope}
                  disabled={running}
                  onChange={(e) => setPackageScope(e.target.value)}
                >
                  <option value="all">全部原片和方案</option>
                  <option value="referenced">当前剪辑与所有方案引用的素材</option>
                  <option value="current">仅当前剪辑引用的素材</option>
                  {project.versions?.map((v) => (
                    <option key={v.id} value={variantScope(v.id)}>
                      仅方案 · {v.name}
                    </option>
                  ))}
                </select>
              </label>
              <p>
                保留 {bundle.assets.length} / {project.assets.length} 份素材，{bundle.versions?.length ?? 0}{' '}
                个命名方案。
                {packageScope === 'all' ? '包括未使用的原片。' : '保留待执行和已停用指令引用的原片。'}
                原片包含已剪掉的画面和声音。移动整个文件夹后可打开 project.cutflow。
              </p>
              <details>
                <summary>核对将复制的原片</summary>
                <ol style={{ maxHeight: 150, overflow: 'auto', overflowWrap: 'anywhere' }}>
                  {bundle.assets.map((a) => (
                    <li key={a.id} title={a.path}>
                      {a.name}
                    </li>
                  ))}
                </ol>
              </details>
            </>
          ) : recipe ? (
            <p>
              JSON 引用原片路径，字幕另存为同目录
              SRT。外部渲染器可能改变尺寸和文字排版。保留方案、对话和历史请另存为 Cutflow 工程。
            </p>
          ) : (
            <>
              {mode === 'flat' && <p>输出视频和同目录的工程文件，所有效果已合成，无法单独调整。</p>}
              {batch && (
                <fieldset className="batch-sources" disabled={running}>
                  <div>
                    <strong>
                      处理素材 · {inputs.size} / {visuals.length}
                    </strong>
                    <button onClick={() => setInputs(new Set(batchAssets(project).map((a) => a.id)))}>
                      排除贴纸
                    </button>
                    <button onClick={() => setInputs(new Set(visuals.map((a) => a.id)))}>全选</button>
                    <button onClick={() => setInputs(new Set())}>清空</button>
                  </div>
                  <section>
                    {visuals.map((a) => (
                      <label key={a.id}>
                        <input
                          type="checkbox"
                          aria-label={'批量处理 · ' + a.name}
                          checked={inputs.has(a.id)}
                          onChange={(e) => {
                            const next = new Set(inputs)
                            if (e.target.checked) next.add(a.id)
                            else next.delete(a.id)
                            setInputs(next)
                          }}
                        />
                        <span title={a.path}>{a.name}</span>
                        <small>{roleNames[roles.get(a.id) ?? 'broll']}</small>
                      </label>
                    ))}
                  </section>
                  <p>
                    每项按完整原片导出。沿用 {sharedProcessing(project).length}{' '}
                    项全片处理，忽略剪切、配乐、图文和其他时间线编辑。取消后保留已完成的文件。
                  </p>
                </fieldset>
              )}
              <fieldset className="delivery-settings" disabled={running}>
                <DeliveryOptions
                  platform={platform}
                  setPlatform={setPlatform}
                  quality={quality}
                  setQuality={setQuality}
                />
                <div className="delivery-rate">
                  <label>
                    帧率
                    <select value={rate} onChange={(e) => setRate(e.target.value)}>
                      {commonRates.map((fps) => (
                        <option key={fps} value={fps}>
                          {fps} fps
                        </option>
                      ))}
                      <option value="custom">自定义</option>
                    </select>
                  </label>
                  {rate === 'custom' && (
                    <label>
                      自定义帧率
                      <input
                        type="number"
                        min={24}
                        max={60}
                        step={1}
                        placeholder="24–60"
                        value={customRate}
                        onChange={(e) => setCustomRate(e.target.value)}
                      />
                    </label>
                  )}
                </div>
                <div>
                  <div className="delivery-codec">
                    <label htmlFor="delivery-codec">视频编码</label>
                    {window.cutflow.appleSilicon && (
                      <label
                        className="delivery-hardware"
                        title="使用 Apple VideoToolbox 加速导出。硬件不可用时自动改用软件编码。"
                      >
                        <input
                          type="checkbox"
                          checked={macHardware}
                          onChange={(e) => setMacHardware(e.target.checked)}
                        />
                        优先硬件编码
                      </label>
                    )}
                  </div>
                  <select
                    id="delivery-codec"
                    value={codec}
                    onChange={(e) => setCodec(e.target.value as Encoding['codec'])}
                  >
                    <option value="h264">H.264 · 兼容性好</option>
                    <option value="hevc">HEVC · H.265</option>
                  </select>
                </div>
                <label>
                  码率模式
                  <select
                    value={targetBitrate ? 'bitrate' : 'quality'}
                    onChange={(e) => setTargetBitrate(e.target.value === 'bitrate')}
                  >
                    <option value="quality">恒定画质</option>
                    <option value="bitrate">目标码率</option>
                  </select>
                </label>
                {targetBitrate ? (
                  <label>
                    目标视频码率（Mbps）
                    <input
                      type="number"
                      min={1}
                      max={200}
                      step={0.1}
                      placeholder="1–200"
                      value={bitrate}
                      onChange={(e) => setBitrate(e.target.value)}
                    />
                  </label>
                ) : (
                  <label>
                    画质预设
                    <select value={preset} onChange={(e) => setPreset(e.target.value as Encoding['quality'])}>
                      {Object.entries(qualityLabels).map(([id, label]) => (
                        <option key={id} value={id}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </fieldset>
              {encoding && (
                <p className="delivery-summary" aria-live="polite">
                  {batch && target.ratio === 'original' ? '按各素材比例' : size.width + ' × ' + size.height} ·{' '}
                  {encodingLabel(encoding)} · AAC · MP4
                  {!template.lufs && framed && <small>逐片段竖版构图</small>}
                  {template.lufs && (
                    <>
                      <br />
                      {framed ? '逐片段竖版构图' : template.crop ? '主轨居中裁切' : '主轨完整适配'} ·{' '}
                      {(!batch && timeline.effects?.findLast((o) => o.effect === 'loudness')?.params?.lufs) ||
                        template.lufs}{' '}
                      LUFS{template.wave ? ' · 混音波形' : ''}
                    </>
                  )}
                  {!batch && timeline.effects?.some((op) => op.tracking) ? (
                    <small role="note">
                      跟踪位置按编辑时的画幅计算。更改画幅、构图或剪辑后，请复核遮挡范围。
                    </small>
                  ) : (
                    framed &&
                    timeline.effects?.some((op) => op.effect === 'mosaic' || op.effect === 'blur') && (
                      <small role="note">打码或模糊区域不会随取景框移动，请在合成预览中检查遮挡范围。</small>
                    )
                  )}
                  {codec === 'hevc' && <small>使用 HEVC 时，播放设备需支持 H.265 解码。</small>}
                </p>
              )}
            </>
          )}
          {canSegment && (
            <div className="segment-settings">
              <label>
                <span>分段续算</span>
                <select
                  aria-label="分段续算"
                  disabled={running}
                  value={segmentSeconds ?? 0}
                  onChange={(e) => setIntervalSeconds(Number(e.target.value))}
                >
                  <option value={0}>关闭</option>
                  {[10, 30, 60, 120, 300]
                    .filter((n) => n < length)
                    .map((n) => (
                      <option key={n} value={n}>
                        约每 {n} 秒
                      </option>
                    ))}
                </select>
              </label>
              <small>
                {segmentSeconds
                  ? '视频段和混音会缓存在本机，建议加入后台队列。无法安全分段时自动连续导出。'
                  : '长片可保存渲染进度，重新导出时复用未改动的片段。'}
              </small>
            </div>
          )}
          {video && !invalid && (
            <Preflight
              checks={checks}
              inspect={inspect}
              setInspect={setInspect}
              seek={seek}
              disabled={running}
            />
          )}
          {!portable && project.operations.some((o) => o.status === 'pending') && (
            <p>未执行的指令不会包含在本次导出中。</p>
          )}
        </div>
        {(invalid || error) && (
          <p className="error" role="alert">
            {invalid || error}
          </p>
        )}
        {progress !== null && (
          <>
            <progress max="1" value={progress} />
            <small>
              {segments
                ? segmentLabel(segments) + ' · ' + Math.round(progress * 100) + '%'
                : selectedRange && !progress
                  ? '正在合成选区前的画面与混音…'
                  : '正在导出 ' + Math.round(progress * 100) + '%'}
            </small>
          </>
        )}
        <footer>
          <button onClick={cancel}>{progress !== null ? '取消导出' : '取消'}</button>
          {video && (
            <button
              className="secondary"
              disabled={running || !!invalid || blocked}
              onClick={() => render(true)}
            >
              加入后台队列
            </button>
          )}
          <button className="primary" disabled={running || !!invalid || blocked} onClick={() => render()}>
            选择位置并导出
          </button>
        </footer>
      </section>
    </Modal>
  )
}
export function Help({ caps, close, cleared }: { caps: Capability; close: () => void; cleared: () => void }) {
  const [message, setMessage] = useState('')
  const [cleaning, setCleaning] = useState(false)
  async function clearCache() {
    if (
      !window.confirm(
        '清理本机所有工程的转录和静音分析缓存？已保存的逐字稿及剪辑会保留，未完成的分析需要重新计算。',
      )
    )
      return
    setCleaning(true)
    try {
      await window.cutflow.clearAnalysisCache()
      cleared()
      setMessage('已清理本机分析缓存')
    } catch {
      setMessage('清理失败，请暂停分析后重试')
    } finally {
      setCleaning(false)
    }
  }
  return (
    <Modal title="剪辑快捷键与指令" close={close}>
      <Updates />
      <p>
        空格播放或暂停，左右方向键步进。拖动轨道选取范围，按 S 分割，T 加字幕，Delete 删除。按 Esc
        暂停助手。按住 ⌘ / Ctrl 点击可跨轨多选，按住 Shift 拖动边缘可联动调整相邻切点。
      </p>
      <p>
        本地指令可连续执行，例如「删除第 2 秒到第 4 秒，然后把这段放慢到 0.8
        倍速」。指令列表显示原片时间，播放头显示当前预览时间。
      </p>
      <p>
        在「逐字稿」识别原声或导入 SRT /
        VTT，勾选后可删除或仅保留对应语句。使用「方案」保存当前剪辑，之后可对比、采用。
      </p>
      <p>拖动片段手柄调整顺序，拖动素材到主轨切点插入。图片默认显示 5 秒，可裁剪或变速。</p>
      <p>
        逐字稿中点「说话人」按左右声道区分双人采访。混合录音可按人声特征初分或导入
        RTTM，请逐句核对。按人名筛选后可全选、删除或仅保留对应语句。
      </p>
      <p>
        在素材缩略图点「叠加到视频轨」，点菱形记录起点。移动播放头，再拖动画面、缩放角点、旋转手柄或调不透明度。选中起点可设置到下一个关键帧的缓动。Esc
        取消拖动。
      </p>
      <p>
        选中有原声的片段，点击「分离音频」。录音会跟随视频裁剪、变速和交叠转场。分离的 FLAC
        包含整份原声，请妥善保管。
      </p>
      <p>双语字幕支持按原片时间导入译文或手动填写。本地模式下可从原声生成英文初稿，应用前请校对。</p>
      <p>
        导入补充素材后，在素材库按冷暖、颜色和明暗查找，或点缩略图上的「查找相似镜头」。试试「匹配蓝色画面」和「自动配乐」。
      </p>
      <p>
        试试「剪辑成 60 秒的精华，去掉停顿，加字幕」。在字幕处说「把这句话放大显示在画面中间」可添加弹入动画。
      </p>
      <p>
        试试「第 2 到 5
        秒右上角放一个跳动的爱心」。预览后点「应用贴纸」，再说「把刚才的爱心换成星星，移到左下角」或「让星星从左下角移到右上角」。本地模式一次处理一张，重名时先选中贴纸。模型模式可同时规划多张贴纸。
      </p>
      <p>
        按住麦克风或 Alt +
        空格说话。本地识别会先显示草稿，松开后按完整录音执行一次。远程识别仅在松开后发送录音。按 Esc
        取消，原输入会保留。说「撤销」「暂停」或「继续剪辑」控制任务。
      </p>
      <p>
        试试先说「把原声音量调到 60%」，再说「改成
        30%」。点「对话」可以接着修改较早的指令。恢复暂停的任务时，助手会按当前剪辑重新检查后续步骤。
      </p>
      <p>
        语音识别 ·{' '}
        {caps.asr === 'local'
          ? '本地 Whisper'
          : caps.asr
            ? '录音将发送至已配置的语音服务'
            : '请到「设置中心 → 语音识别」配置本地模型或远程服务。'}
      </p>
      <p>模型规划 · {caps.llm || '可在「设置中心 → 剪辑模型」配置并测试连接。'}</p>
      <p>
        在素材库点「镜头与台词」可按原片时间搜索不同视频，试听、设置出入点并插入时间线。在预览区点「调色」，可以用白平衡、曲线和
        HSL
        调整选区或片段。选择参考镜头并取样后，点「匹配参考镜头」，用「划像对比」检查结果。多选片段可共用一套参数。时间线「效果」还提供交叠转场、多机位、打码和音频处理。试试「全片添加溶解转场」「开头两秒加马赛克」。快速播放用于定位和检查图文，点「合成预览」查看完整效果与混音。
      </p>
      <p>在「设置中心」保存后立即生效。手动编辑 cutflow.env 后需重启应用。配置文件为明文，请妥善保管。</p>
      <p>本机缓存识别文字和静音区间，7 天后过期。清理缓存不会删除工程里的逐字稿和对话记录。</p>
      {message && <small role="status">{message}</small>}
      <footer>
        <button disabled={cleaning} onClick={clearCache}>
          清理分析缓存
        </button>
        <button className="secondary" onClick={() => window.cutflow.settings()}>
          打开配置文件夹
        </button>
        <button className="primary" onClick={close}>
          知道了
        </button>
      </footer>
    </Modal>
  )
}

export function Proof({
  nearby,
  subject,
  project,
  timeline,
  close,
  busy,
  time,
  selection,
}: {
  project: Project
  timeline: Timeline
  close: () => void
  busy: (v: boolean) => void
  time: number
  selection?: [number, number]
  subject?: string
  nearby?: boolean
}) {
  const area = useMemo(() => nearbyRange(timeline, time), [timeline, time])
  const [result, setResult] = useState<ProofInfo>(),
    [scope, setScope] = useState(nearby && area ? 'nearby' : selection ? 'selection' : 'all'),
    [error, setError] = useState(''),
    [progress, setProgress] = useState(0)
  const [platform, setPlatform] = useState('current')
  const [quality, setQuality] = useState<Quality>(720)
  const range = scope === 'selection' ? selection : scope === 'nearby' ? area : undefined
  const position = useRef(range?.[0] ?? time)
  const { project: target, template } = delivery(project, platform)
  const size = frameSize(target, quality)
  const preview = frameSize(target, 360)
  const lufs = timeline.effects?.findLast((o) => o.effect === 'loudness')?.params?.lufs ?? template.lufs
  useEffect(() => {
    const ctrl = new AbortController()
    setResult(undefined)
    setError('')
    setProgress(0)
    busy(true)
    const stop = window.cutflow.onProofProgress(setProgress)
    void (async () => {
      try {
        const images = range ? proofPlan(timeline, range, template).imageRange : undefined
        const frames = await captionFrames(timeline, preview, ctrl.signal, images)
        ctrl.signal.throwIfAborted()
        const info = await window.cutflow.proof(project, frames, platform, quality, range)
        if (!ctrl.signal.aborted) setResult(info)
      } catch (e) {
        if (!ctrl.signal.aborted) setError((e as Error).message)
      } finally {
        if (!ctrl.signal.aborted) busy(false)
      }
    })()
    return () => {
      ctrl.abort()
      window.cutflow.cancel('proof')
      stop()
      busy(false)
    }
  }, [project, timeline, busy, platform, quality, range])
  return (
    <Modal close={close} title={subject ?? '合成预览'}>
      <div className="proof">
        <div className="proof-range">
          <div role="group" aria-label="预览范围">
            {selection && (
              <button aria-pressed={scope === 'selection'} onClick={() => setScope('selection')}>
                选区
              </button>
            )}
            {area && (
              <button aria-pressed={scope === 'nearby'} onClick={() => setScope('nearby')}>
                附近
              </button>
            )}
            <button aria-pressed={scope === 'all'} onClick={() => setScope('all')}>
              全片
            </button>
          </div>
          <time>
            {stamp(result?.start ?? range?.[0] ?? 0)} –{' '}
            {stamp(result?.end ?? range?.[1] ?? timeline.duration)}
          </time>
          {result && (
            <small role="status">
              {result.continuous && '连续合成 · '}
              {result.hit
                ? '已使用预览缓存'
                : result.parts > 1 || result.reused
                  ? '已复用 ' + result.reused + ' / ' + result.parts + ' 段'
                  : '合成完成'}
            </small>
          )}
        </div>
        <div className="pair">
          <DeliveryOptions
            platform={platform}
            setPlatform={setPlatform}
            quality={quality}
            setQuality={setQuality}
          />
        </div>
        {error ? (
          <p className="error">{error}</p>
        ) : result ? (
          <video
            controls
            src={result.url}
            style={{ maxHeight: 'min(60vh, calc(100vh - 315px))' }}
            onLoadedMetadata={(e) => {
              e.currentTarget.currentTime =
                position.current >= result.end ? 0 : Math.max(0, position.current - result.start)
            }}
            onTimeUpdate={(e) => {
              position.current = result.start + e.currentTarget.currentTime
            }}
          />
        ) : (
          <>
            <p>正在合成画面和混音 · {Math.round(progress * 100)}%</p>
            <progress value={progress} max={1} />
          </>
        )}
        <footer>
          <small>
            360p 预览 · {project.fps ?? 30} fps · 目标 {size.width} × {size.height} ·{' '}
            {target.ratio === '9:16' && timeline.clips.some((c) => c.reframe)
              ? '逐片段竖版构图'
              : template.crop
                ? '主轨居中裁切'
                : '主轨完整适配'}
            {lufs && ` · ${lufs} LUFS`}
            {template.wave && ' · 混音波形'}
          </small>
          <div className="spacer" />
          <button className="secondary" onClick={close}>
            {result || error ? (subject ? '返回审阅' : '返回编辑') : '取消合成'}
          </button>
        </footer>
      </div>
    </Modal>
  )
}
