import { useEffect, useState } from 'react'
import { AudioLines, Film, FolderSearch, Image, Link2Off, Loader } from 'lucide-react'
import type { Asset } from '../core/types'
import { Modal, stamp } from './common'
import './offlineMedia.css'

type Props = {
  assets: Asset[]
  disabled: boolean
  pause: () => void
  scan: (ids: string[]) => Promise<{ id: string; name: string }[] | null>
  connect: (id: string, matched: boolean) => Promise<boolean>
}

function Connections({ assets, disabled, scan, connect, close }: Props & { close: () => void }) {
  const [matches, setMatches] = useState<Map<string, string>>()
  const [busy, setBusy] = useState<string>()
  const [retry, setRetry] = useState<string>()
  const count = assets.filter((a) => matches?.has(a.id)).length
  const blocked = disabled || !!busy

  async function find() {
    if (blocked) return
    setBusy('scan')
    setRetry(undefined)
    try {
      const result = await scan(assets.map((asset) => asset.id))
      if (result) setMatches(new Map(result.map(({ id, name }) => [id, name])))
    } finally {
      setBusy(undefined)
    }
  }

  async function link(id: string, matched: boolean) {
    if (blocked) return
    setBusy(id)
    setRetry(undefined)
    try {
      if (!(await connect(id, matched)) && matched) setRetry(id)
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <Modal title="重新连接素材" close={close}>
      <div className="offline-files">
        <p>选择文件夹查找原始素材，核对候选文件后逐项确认。也可以手动选择单个文件。</p>
        <div className="offline-summary">
          <span role="status">
            {busy === 'scan'
              ? '正在查找原件…'
              : `离线 ${assets.length} 项` + (matches ? ` · 匹配 ${count} 项` : '')}
          </span>
          <button className="secondary" disabled={blocked} onClick={find}>
            {busy === 'scan' ? <Loader className="spin" /> : <FolderSearch />}
            扫描文件夹
          </button>
        </div>
        <div className="offline-list">
          {assets.map((asset) => {
            const { id, name, kind, still, gif, duration } = asset
            const Media = kind === 'audio' ? AudioLines : still || gif ? Image : Film
            const match = matches?.get(id)
            return (
              <article key={id} aria-label={name}>
                <Media />
                <div className="offline-file">
                  <strong title={name}>{name}</strong>
                  <small>
                    {kind === 'audio' ? '音频' : gif ? 'GIF' : still ? '图片' : '视频'}
                    {kind === 'video' && ` · ${asset.width} × ${asset.height}`}
                    {!still && ' · ' + stamp(duration)}
                  </small>
                  {match ? (
                    <span className="offline-match" title={match}>
                      候选文件 · {match}
                    </span>
                  ) : (
                    matches && <small>未找到匹配文件</small>
                  )}
                  {retry === id && <small role="alert">未能连接，请重新扫描或手动选择原件。</small>}
                </div>
                <div className="offline-choices">
                  {match && (
                    <button
                      className="primary"
                      disabled={blocked}
                      aria-label={'确认连接 ' + name}
                      onClick={() => void link(id, true)}
                    >
                      确认连接
                    </button>
                  )}
                  <button
                    className="secondary"
                    disabled={blocked}
                    aria-label={'手动连接 ' + name}
                    onClick={() => void link(id, false)}
                  >
                    手动连接
                  </button>
                </div>
              </article>
            )
          })}
        </div>
        <footer>
          <button className="secondary" onClick={close}>
            取消
          </button>
        </footer>
      </div>
    </Modal>
  )
}

export default function OfflineMedia(props: Props) {
  const [open, show] = useState(false)
  const count = props.assets.length
  useEffect(() => {
    if (!count) show(false)
  }, [count])
  if (!count) return null
  return (
    <div
      className="offline-media"
      onKeyDown={(event) => {
        // The modal's header, cancel button and body all share this boundary.
        if (open || event.code === 'Space') event.stopPropagation()
      }}
    >
      <button
        aria-label="重新连接素材"
        className="offline-open"
        disabled={props.disabled}
        onClick={() => {
          if (!document.querySelector('dialog[open]')) {
            props.pause()
            show(true)
          }
        }}
      >
        <Link2Off />
        {count} 项素材离线
        <span>重新连接</span>
      </button>
      {open && <Connections {...props} close={() => show(false)} />}
    </div>
  )
}
