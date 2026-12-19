import { FileVideo, History, X } from 'lucide-react'
import type { RecentFile } from '../core/bridge'
import { Icon, Modal } from './common'

export function Recent({
  items,
  close,
  open,
  forget,
  active,
}: {
  items: RecentFile[]
  close: () => void
  open: (item: RecentFile) => void
  forget: (item: RecentFile) => void
  active: string
}) {
  return (
    <Modal title="最近工程与自动保存" close={close}>
      <div className="recent-list">
        {([true, false] as const).map((draft) => {
          const group = items.filter((item) => item.draft === draft)
          return (
            <section key={String(draft)}>
              <h3>{draft ? '自动保存' : '最近打开'}</h3>
              {group.length === 0 && <p>{draft ? '暂无恢复副本' : '暂无最近工程'}</p>}
              {group.map((item) => (
                <div key={item.key} className="recent-file">
                  <button
                    className="recent-open"
                    disabled={active === item.key}
                    title={item.draft ? '恢复此自动保存副本' : item.key}
                    onClick={() => open(item)}
                  >
                    {item.draft ? <History /> : <FileVideo />}
                    <span>
                      {item.name}
                      <small>
                        {item.draft
                          ? (active === item.key ? '当前工程 · ' : '恢复副本 · ') +
                            new Date(item.modified!).toLocaleString()
                          : item.key}
                      </small>
                    </span>
                  </button>
                  <Icon
                    disabled={active === item.key}
                    title={item.draft ? '删除恢复副本' : '从最近列表移除'}
                    onClick={() => forget(item)}
                  >
                    <X />
                  </Icon>
                </div>
              ))}
            </section>
          )
        })}
      </div>
      <p>自动保存仅在本机保留最近 10 份草稿。恢复后请保存工程，原始素材仍需保留。</p>
    </Modal>
  )
}
