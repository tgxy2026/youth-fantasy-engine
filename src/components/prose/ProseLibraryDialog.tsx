// ============ 语料库 · 内容与管理工作区（4.1.1；内嵌在「素材资料 → 语料库」页签）============
//
// 入口：素材资料页顶部第三段「语料库」；inline 模式直接渲染为页面区块，非 inline 仍可作为全局弹窗使用。
// 三个子页签：卡片（ProseCardsTab）｜整理（ProseOrganizeTab）｜审核（ProseReviewTab）。
// 🔴 卡片与草稿都只通过 IPC 读写用户选定目录；本组件不接触 fs，不往引擎数据里写任何素材内容。
import { useMemo, useState } from 'react'
import { Modal } from '@/components/dialogs/Modal'
import type { ProseDraft } from '@/lib/prose/bridge'
import type { ProseSettings } from '@/lib/prose/settings'
import { ProseCardsTab } from './ProseCardsTab'
import { ProseOrganizeTab } from './ProseOrganizeTab'
import { ProseReviewTab } from './ProseReviewTab'

type TabKey = 'cards' | 'organize' | 'review'

interface Props {
  open: boolean
  onClose: () => void
  dir: string
  settings: ProseSettings
  onChanged: () => void
  /** 4.1.1：内嵌到「素材资料 → 语料库」页签时使用 —— 不套 Modal，直接渲染成页面区块 */
  inline?: boolean
}

export default function ProseLibraryDialog({ open, onClose, dir, settings, onChanged, inline = false }: Props) {
  const [tab, setTab] = useState<TabKey>('cards')
  const [incoming, setIncoming] = useState<ProseDraft | null>(null)
  // 三个页签保持挂载后，CardsTab 不会自动重新拉取；审核入库或切回卡片页时递增它触发刷新
  const [cardsRefresh, setCardsRefresh] = useState(0)
  const tabs = useMemo(() => ([
    { key: 'cards' as TabKey, label: '卡片' },
    { key: 'organize' as TabKey, label: '整理' },
    { key: 'review' as TabKey, label: '审核' },
  ]), [])

  if (!open) return null
  const footer = (
    <div className="text-10 text-ink-500">数据只存在你选择的目录（{settings.dir || '未连接'}）；不进作品数据、导出包与云同步 · 总开关为{settings.enabled ? '开启' : '关闭'}</div>
  )
  const content = (
    <div className="space-y-3">
      <div className="flex items-center gap-1 border-b border-ink-700 pb-1" role="tablist" aria-label="语料库页签">
        {tabs.map(t => (
          <button key={t.key} role="tab" aria-selected={tab === t.key}
            onClick={() => { setTab(t.key); if (t.key === 'cards') setCardsRefresh(n => n + 1) }}
            className={`px-3 py-1 text-12 rounded-t ${tab === t.key ? 'bg-ink-700/70 text-amber' : 'text-ink-400 hover:text-ink-100'}`}>
            {t.label}
          </button>
        ))}
      </div>
      {!dir && <div className="rounded border border-amber/40 bg-amber/5 px-2 py-1 text-11 text-amber">还没有连接语料库目录 —— 请先在「素材资料 → 语料库」里点「选择目录」。</div>}
      {dir && (
        <>
          {/* 三个页签保持挂载、只切显隐：切页签不会丢掉正在整理的进度与已粘贴文本 */}
          <div hidden={tab !== 'cards'}><ProseCardsTab dir={dir} onChanged={onChanged} refreshKey={cardsRefresh} /></div>
          <div hidden={tab !== 'organize'}><ProseOrganizeTab dir={dir} onDraftReady={setIncoming} goReview={() => setTab('review')} /></div>
          <div hidden={tab !== 'review'}><ProseReviewTab dir={dir} incoming={incoming} onApproved={() => { onChanged(); setCardsRefresh(n => n + 1) }} /></div>
        </>
      )}
    </div>
  )
  if (inline) {
    return (
      <section data-guide="material-prose-workspace" className="rounded-lg border border-ink-700 bg-ink-800/40 p-4">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h2 className="text-14 font-semibold text-ink-100">语料内容、整理与审核</h2>
          <span className="text-11 text-ink-500">直接查看卡片正文 / 搜索与筛选 / 交给本地模型摘候选 / 逐张审核入库</span>
        </div>
        {content}
        <div className="mt-3 border-t border-ink-700/70 pt-2">{footer}</div>
      </section>
    )
  }
  return (
    <Modal open={open} onClose={onClose} title="语料库" width={880} maxHeight="88vh" footer={footer}>
      {content}
    </Modal>
  )
}
