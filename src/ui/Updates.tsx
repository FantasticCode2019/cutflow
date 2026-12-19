import { useEffect, useState } from 'react'
import { ExternalLink, Loader } from 'lucide-react'
import type { UpdateResult } from '../core/updates'
import './updates.css'

function describe(result: UpdateResult) {
  switch (result.status) {
    case 'available':
      return '发现新版本 ' + result.latest + '，可前往 GitHub 查看。'
    case 'current':
      return '已是最新正式版。'
    case 'ahead':
      return '当前版本高于最新正式版 ' + result.latest + '。'
    case 'none':
      return '暂未找到公开正式版。'
    case 'limited':
      return 'GitHub 请求次数已达上限，请稍后再试。'
    case 'invalid':
      return '无法核对版本号，请查看正式版页面。'
    case 'timeout':
      return '检查超时，请稍后重试。'
    case 'network':
      return '无法连接 GitHub，请检查网络后重试。'
  }
}

export function Updates() {
  const [version, setVersion] = useState('…')
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState<UpdateResult>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    window.cutflow.appVersion().then(setVersion, () => setVersion('版本未知'))
  }, [])

  async function check() {
    setChecking(true)
    setFailed(false)
    try {
      setResult(await window.cutflow.checkUpdate())
    } catch {
      setResult({ status: 'network' })
    } finally {
      setChecking(false)
    }
  }
  async function open() {
    setFailed(false)
    try {
      await window.cutflow.openReleases()
    } catch {
      setFailed(true)
    }
  }
  return (
    <section className="updates" aria-label="版本与更新">
      <div>
        <b>Cutflow {version}</b>
        <button type="button" onClick={open} title="在浏览器中打开 GitHub 正式版页面">
          查看正式版 <ExternalLink />
        </button>
        <button type="button" className="secondary" onClick={check} disabled={checking}>
          {checking && <Loader className="spin" />}
          {checking ? '检查中…' : '检查更新'}
        </button>
      </div>
      <small role="status" className={result?.status === 'available' && !checking ? 'accent' : undefined}>
        {checking
          ? '正在查询 GitHub…'
          : result
            ? describe(result)
            : '点击后访问 GitHub，不会自动下载或安装。'}
      </small>
      {failed && <small role="alert">无法打开浏览器，请检查默认浏览器设置。</small>}
    </section>
  )
}
