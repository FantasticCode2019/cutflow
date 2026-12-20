import { useEffect, useMemo, useState } from 'react'
import { FolderOutput, TriangleAlert } from 'lucide-react'
import { handoffTargets, handoffIds, isMaster, type HandoffPlan, type HandoffTarget } from '../core/handoff'
import type { Project } from '../core/types'
import type { Quality } from '../core/frameSize'
import './handoff.css'

export function useHandoffReview(project: Project, target: HandoffTarget | undefined, quality: Quality) {
  const query = useMemo(() => target && { project, target, quality }, [project, target, quality])
  const [response, setResponse] = useState<{ query: typeof query; plan?: HandoffPlan; error?: string }>()
  useEffect(() => {
    if (!query) return
    let active = true
    window.cutflow.reviewHandoff(query.project, query.target, query.quality).then(
      (plan) => {
        if (active) setResponse({ query, plan })
      },
      (error) => {
        if (active) setResponse({ query, error: String(error.message || error) })
      },
    )
    return () => {
      active = false
    }
  }, [query])
  return response?.query === query ? response : undefined
}

function storage(bytes: number) {
  return bytes < 1024 ** 3 ? Math.ceil(bytes / 1024 ** 2) + ' MiB' : (bytes / 1024 ** 3).toFixed(2) + ' GiB'
}

export function HandoffReview({
  plan,
  target,
  choose,
  quality,
  setQuality,
  running,
  failed,
}: {
  plan?: HandoffPlan
  target: HandoffTarget
  choose: (v: HandoffTarget) => void
  quality: Quality
  setQuality: (v: Quality) => void
  running: boolean
  failed: boolean
}) {
  return (
    <section className="handoff">
      <fieldset disabled={running} className="delivery-settings">
        <label>
          交接软件或格式
          <select value={target} onChange={(e) => choose(e.target.value as HandoffTarget)}>
            <optgroup label="剪辑软件">
              {handoffIds
                .filter((id) => !isMaster(id) && id !== 'stems')
                .map((id) => (
                  <option key={id} value={id}>
                    {handoffTargets[id].name}
                  </option>
                ))}
            </optgroup>
            <optgroup label="母版与音轨">
              {handoffIds
                .filter((id) => isMaster(id) || id === 'stems')
                .map((id) => (
                  <option key={id} value={id}>
                    {handoffTargets[id].name}
                  </option>
                ))}
            </optgroup>
          </select>
        </label>
        {target !== 'stems' && (
          <label>
            画面尺寸
            <select value={quality} onChange={(e) => setQuality(+e.target.value as Quality)}>
              <option value="2160">2160p · 4K</option>
              <option value="1080">1080p</option>
              <option value="720">720p</option>
            </select>
          </label>
        )}
      </fieldset>
      <div className="delivery-summary" role="status">
        <b>
          <FolderOutput size={16} />
          {handoffTargets[target].hint}
        </b>
        {plan ? (
          <small>
            全片{target !== 'stems' && ' · ' + plan.width + ' × ' + plan.height + ' · ' + plan.fps + ' fps'} ·
            预计 {storage(plan.estimatedBytes)}
          </small>
        ) : (
          !failed && <small>正在检查交接内容…</small>
        )}
      </div>
      {plan && (
        <>
          <h4>交接清单</h4>
          <ul>
            {plan.contents.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          {!!plan.originals.length && (
            <details>
              <summary>核对将复制的 {plan.originals.length} 份主轨原片</summary>
              <ol>
                {plan.originals.map((name, i) => (
                  <li key={i}>{name}</li>
                ))}
              </ol>
            </details>
          )}
          <div className="handoff-alert">
            <h4>
              <TriangleAlert size={14} />
              导入前请留意
            </h4>
            <ul>
              {plan.warnings.slice(0, 2).map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
            {plan.warnings.length > 2 && (
              <details key={target}>
                <summary>查看另外 {plan.warnings.length - 2} 项转换说明</summary>
                <ul>
                  {plan.warnings.slice(2).map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
          <p>将在所选目录新建文件夹。请先阅读包内 README.txt，再在目标软件中打开。</p>
        </>
      )}
    </section>
  )
}
