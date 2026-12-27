/**
 * 统一全文检索命令面板（v1.3 新增 · P0）
 * 覆盖 章节正文 / 角色卡 / 设定表 三类文档，Ctrl/Cmd+K 唤起。
 * 结果按类型分组，键盘上下选择、回车跳转；章节跳正文，角色/设定跳对应页签。
 */
import { foldVh } from '@/lib/settings/theme'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualSlice } from '@/components/common/useVirtualSlice'
import { Search, FileText, Users, BookMarked, CornerDownLeft, Hash, X, Zap } from 'lucide-react'
import { Modal } from '@/components/dialogs/Modal'
import {
  acquireSharedSearchEngine, searchChaptersFtsQuick, searchNativeFts, nativeFtsSearchAvailable,
  SEARCH_TYPE_LABEL, type SearchDocType, type SearchEngine, type SearchResult,
} from '@/lib/search/search'
import HelpPopover from '@/components/common/HelpPopover'
import { tabVisible, type VisCtx } from '@/lib/schema'
import { Button } from '@/components/common/Button'
import { showToast } from '@/components/dialogs/dialogs'

interface Props {
  onClose: () => void
  /**
   * 打开某章节正文。
   *
   * 🔴 3.3.1 · T1：带上命中位置。以前只传章节 id ⇒ 一律落在章首，作者还得自己在整章里翻一遍。
   *    位置只来自**正文**里的整段短语命中；命中在标题/摘要里时传 undefined，宁可只开章节也不瞎跳。
   */
  onOpenChapter: (chapterId: string, position?: { offset: number; matchLength?: number; revision?: string }) => void
  /** 跳转到某设定/角色页签；有记录 id 时页面会选中并高亮该条 */
  onNavigateTab: (tabId: string, recordId?: string) => void
  /** 可见性上下文；精简 / 极简项目下被隐藏的页签数据不纳入检索，自定义项目按启用功能集过滤 */
  ctx: VisCtx
}

const TYPE_ORDER: SearchDocType[] = ['chapter', 'character', 'setting']
const TYPE_ICON: Record<SearchDocType, typeof FileText> = {
  chapter: FileText,
  character: Users,
  setting: BookMarked,
}

interface QuickAction {
  id: string
  tabId: string
  label: string
  desc: string
  keywords: string[]
}

const QUICK_ACTIONS: QuickAction[] = [
  { id: 'act-editor', tabId: 'editor', label: '正文编辑', desc: '返回或打开章节写作台', keywords: ['正文', '写作', '编辑', '章节', 'editor'] },
  { id: 'act-dashboard', tabId: 'dashboard', label: '写作面板', desc: '查看字数统计、进度与快捷入口', keywords: ['写作面板', '看板', '统计', '仪表盘', 'dashboard'] },
  { id: 'act-material', tabId: 'material-library', label: '语料库 / 素材资料', desc: '管理描写语料库、内置参考与我的资料', keywords: ['语料库', '素材', '描写', '资料', '参考', 'prose'] },
  { id: 'act-char-main', tabId: 'char-main', label: '主要角色', desc: '查看与编辑主要角色卡', keywords: ['角色', '人物', '主要角色', '人设', 'character'] },
  { id: 'act-outline', tabId: 'chapter-outline', label: '章节细纲', desc: '查看与规划各章细纲', keywords: ['细纲', '大纲', '章节细纲', 'outline'] },
  { id: 'act-foreshadow', tabId: 'foreshadow', label: '伏笔追踪', desc: '核对未回收与已回收伏笔', keywords: ['伏笔', '追踪', 'foreshadow'] },
  { id: 'act-model', tabId: 'model-settings', label: '模型设置', desc: '配置 AI 模型、协议与提示词', keywords: ['模型', '设置', 'AI', '提示词', 'api', 'settings'] },
  { id: 'act-check', tabId: 'check-tools', label: '检查工具', desc: '行文体检、投稿预检与一致性检查', keywords: ['检查', '体检', '预检', '校对', 'audit', 'check'] },
  { id: 'act-bookbreak', tabId: 'bookbreak', label: '一键拆书', desc: '拆解参考作品结构与节奏', keywords: ['拆书', '一键拆书', '分析', 'bookbreak'] },
  { id: 'act-guide', tabId: 'guide', label: '使用指南', desc: '查看功能说明、快捷键与更新日志', keywords: ['指南', '帮助', '文档', '手册', '快捷键', 'guide', 'help'] },
]

function matchQuickActions(actions: QuickAction[], keyword: string, limit: number): QuickAction[] {
  const q = keyword.trim().toLowerCase()
  if (!q) return actions.slice(0, limit)
  const hits: Array<{ action: QuickAction; score: number }> = []
  for (const action of actions) {
    const label = action.label.toLowerCase()
    const desc = action.desc.toLowerCase()
    let score = 0
    if (label === q) score = 100
    else if (label.startsWith(q)) score = 80
    else if (label.includes(q)) score = 60
    else if (action.keywords.some(k => k.toLowerCase() === q)) score = 55
    else if (action.keywords.some(k => k.toLowerCase().includes(q))) score = 40
    else if (desc.includes(q)) score = 20
    if (score > 0) hits.push({ action, score })
  }
  hits.sort((a, b) => b.score - a.score)
  return hits.slice(0, limit).map(h => h.action)
}

export default function FullTextSearch({ onClose, onOpenChapter, onNavigateTab, ctx }: Props) {
  const [engine, setEngine] = useState<SearchEngine | null>(null)
  const [ready, setReady] = useState(false)
  const [native, setNative] = useState(false)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<SearchResult[]>([])
  const [sel, setSel] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setTimeout(() => inputRef.current?.focus(), 0)
    // 4.1.0 短篇小说合集：只检索当前篇目 —— 不走全项目 FTS 快查/原生索引（会跨篇命中），走按篇过滤后的 Worker 索引
    const scopedToPiece = ctx.collection === 'short-story'
    // 桌面/便携有 SQLite FTS5：直接查全表，不建全库倒排（省掉几秒索引与一份 Worker 内存）
    const canNative = !scopedToPiece && nativeFtsSearchAvailable()
    setNative(canNative)
    if (canNative) {
      setEngine(null)
      setReady(true)
      return
    }
    let alive = true
    const lease = acquireSharedSearchEngine(ctx)
    setEngine(lease.engine)
    setReady(lease.engine.built)
    lease.engine.buildInWorker(ctx).then(() => { if (alive) setReady(true) }).catch(() => undefined)
    return () => {
      alive = false
      lease.release()
    }
  }, [ctx])

  const isCommandMode = /^[>＞]/.test(query.trimStart())
  const commandKeyword = isCommandMode ? query.trimStart().slice(1).trim() : ''
  const visibleActions = useMemo(
    () => QUICK_ACTIONS.filter(a => tabVisible(a.tabId, ctx)),
    [ctx],
  )
  const matchedActions = useMemo(() => {
    if (isCommandMode) return matchQuickActions(visibleActions, commandKeyword, visibleActions.length)
    const trimmed = query.trim()
    if (!trimmed) return []
    return matchQuickActions(visibleActions, trimmed, 3)
  }, [isCommandMode, commandKeyword, query, visibleActions])

  useEffect(() => {
    let cancelled = false
    if (isCommandMode) {
      setResults([])
      setSel(0)
      return () => { cancelled = true }
    }
    if (native) {
      void searchNativeFts(ctx, query).then(res => {
        if (cancelled) return
        if (res !== null) {
          setResults(res)
          setSel(0)
          return
        }
        // 声称有原生索引但查询暂不可用（索引未就绪 / 旧主进程）：退回共享 Worker，三端结果仍齐全；
        // 连 Worker 都起不来时才只快查章节，绝不空口说「没结果」。
        const lease = acquireSharedSearchEngine(ctx)
        return (async () => {
          try {
            if (!lease.engine.built) await lease.engine.buildInWorker(ctx)
            const fallback = await lease.engine.searchAsync(query)
            if (cancelled) return
            setResults(fallback)
            setSel(0)
          } catch {
            const quick = await searchChaptersFtsQuick(query)
            if (cancelled) return
            setResults(quick)
            setSel(0)
          } finally {
            lease.release()
          }
        })()
      }).catch(() => undefined)
      return () => { cancelled = true }
    }
    if (!ready || !engine) {
      if (!query.trim()) { setResults([]); setSel(0); return () => { cancelled = true } }
      if (ctx.collection === 'short-story') { setResults([]); setSel(0); return () => { cancelled = true } }
      void searchChaptersFtsQuick(query).then(res => {
        if (cancelled) return
        setResults(res)
        setSel(0)
      }).catch(() => undefined)
      return () => { cancelled = true }
    }
    void engine.searchAsync(query).then(res => {
      if (cancelled) return
      setResults(res)
      setSel(0)
    })
    return () => { cancelled = true }
  }, [query, engine, ready, native, ctx, isCommandMode])

  const groups = useMemo(() => {
    const g: Record<SearchDocType, SearchResult[]> = { chapter: [], character: [], setting: [] }
    for (const r of results) g[r.type].push(r)
    return g
  }, [results])

  type FlatItem =
    | { kind: 'action'; action: QuickAction }
    | { kind: 'result'; result: SearchResult }

  type VirtualEntry =
    | { kind: 'header'; key: string; docType?: SearchDocType; label: string; count: number }
    | { kind: 'action'; key: string; action: QuickAction; flatIdx: number }
    | { kind: 'item'; key: string; docType: SearchDocType; result: SearchResult; flatIdx: number }

  const { flat, entries, flatToEntry } = useMemo(() => {
    const f: FlatItem[] = []
    const e: VirtualEntry[] = []
    const map: number[] = []
    if (matchedActions.length > 0) {
      e.push({ kind: 'header', key: 'hdr-action', label: '快捷指令', count: matchedActions.length })
      for (const action of matchedActions) {
        const flatIdx = f.length
        f.push({ kind: 'action', action })
        map.push(e.length)
        e.push({ kind: 'action', key: `act-${action.id}`, action, flatIdx })
      }
    }
    if (!isCommandMode) {
      for (const docType of TYPE_ORDER) {
        const items = groups[docType]
        if (items.length === 0) continue
        e.push({ kind: 'header', key: `hdr-${docType}`, docType, label: SEARCH_TYPE_LABEL[docType], count: items.length })
        for (const result of items) {
          const flatIdx = f.length
          f.push({ kind: 'result', result })
          map.push(e.length)
          e.push({ kind: 'item', key: `item-${result.id}`, docType, result, flatIdx })
        }
      }
    }
    return { flat: f, entries: e, flatToEntry: map }
  }, [groups, matchedActions, isCommandMode])

  const entryHeightAt = useCallback((i: number) => (entries[i]?.kind === 'header' ? 28 : 58), [entries])
  const virtual = useVirtualSlice({ count: entries.length, heightAt: entryHeightAt, scrollRef: listRef, overscan: 6, fallbackVisible: 40 })

  /** 从结果 id（card-xxx / row-xxx）还原记录 id，用于跳转后选中目标行 */
  const recordIdOf = (r: SearchResult): string | undefined => {
    const m = /^(?:card|row)-(.+)$/.exec(r.id)
    return m ? m[1] : undefined
  }

  const openAction = (action: QuickAction) => {
    onNavigateTab(action.tabId)
    onClose()
  }

  const open = (r: SearchResult) => {
    // 多处命中时，跳过去之后列表就没了 —— 说明一句「这是第几处」，作者才知道自己看到的是哪一句
    if (r.type === 'chapter' && r.hitCount != null && r.hitCount > 1) {
      showToast(`已定位到第 ${r.hitIndex} 处（本章共 ${r.hitCount} 处）`, 'info')
    }
    if (r.type === 'chapter' && r.chapterId) {
      onOpenChapter(r.chapterId, r.matchAt == null ? undefined : {
        offset: r.matchAt, matchLength: r.matchLength, revision: r.contentRevision,
      })
    } else if (r.tabId) onNavigateTab(r.tabId, recordIdOf(r))
    onClose()
  }

  const openFlatItem = (item: FlatItem) => {
    if (item.kind === 'action') openAction(item.action)
    else open(item.result)
  }

  const onKey = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel(s => Math.min(Math.max(0, flat.length - 1), s + 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel(s => Math.max(0, s - 1)) }
    else if (e.key === 'Enter') { e.preventDefault(); if (flat[sel]) openFlatItem(flat[sel]) }
  }

  useEffect(() => {
    const entryIdx = flatToEntry[sel]
    if (entryIdx !== undefined) virtual.ensureVisible(entryIdx)
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${sel}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [sel, flatToEntry, virtual])

  return (
    <Modal open onClose={onClose} hideHeader ariaLabel="全文检索" align="top" topOffset="12vh" width="xl" bodyClassName="!p-0">
      <div onKeyDown={onKey}>
        {/* 搜索框 */}
        <div className="flex items-center gap-2 px-4 h-12 border-b border-ink-700">
          <Search size={15} className="text-amber shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="搜全书正文 / 角色 / 设定，或输入 > 打开快捷指令"
            className="flex-1 !bg-transparent !border-0 !px-0 text-14 text-ink-50 focus:!outline-none"
          />
          {!ready && !isCommandMode && <span className="text-11 text-ink-500 shrink-0">建索引…</span>}
          <HelpPopover title="全文检索与快捷指令" width="24rem" size={13} className="shrink-0">
            {'全书级检索与快捷跳转：章节正文、角色卡、全部设定表一次搜尽。\n\n· Ctrl/Cmd + K 随时唤起；\n· 输入 > 进入快捷指令模式（如 > 语料库 / > 模型设置 / > 检查工具）；\n· 普通输入也会在顶部推荐最多 3 条匹配的快捷指令；\n· ↑ ↓ 选择，回车跳转，Esc 关闭。\n\n中文按词/字切分，英文按单词；标题命中优先置顶。'}
          </HelpPopover>
          <Button variant="icon-muted" onClick={onClose} className="p-1 shrink-0" title="关闭"><X size={16} /></Button>
        </div>

        {/* 结果 */}
        <div ref={listRef} className="overflow-y-auto py-2"
style={{ maxHeight: foldVh('60vh') }}>
          {isCommandMode && flat.length === 0 && (
            <div className="text-center text-ink-500 text-12 py-10">
              没有匹配「{commandKeyword}」的快捷指令
            </div>
          )}
          {!isCommandMode && query.trim() && flat.length === 0 && (
            <div className="text-center text-ink-500 text-12 py-10">
              {ready ? `没有匹配「${query.trim()}」的内容` : '索引构建中…'}
            </div>
          )}
          {!query.trim() && (
            <div className="px-4 py-6 space-y-3">
              <div className="text-center text-ink-500 text-12">
                输入关键词搜遍全书正文与设定，输入 &gt; 查看快捷指令，或直接跳转常用页签
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {visibleActions.slice(0, 6).map(action => (
                  <Button
                    key={action.id}
                    variant="secondary"
                    size="xs"
                    onClick={() => openAction(action)}
                  >
                    {action.label}
                  </Button>
                ))}
              </div>
            </div>
          )}
          {virtual.topPad > 0 && <div style={{ height: virtual.topPad }} aria-hidden="true" />}
          {entries.slice(virtual.start, virtual.end).map(entry => {
            if (entry.kind === 'header') {
              const Icon = entry.docType ? TYPE_ICON[entry.docType] : Zap
              return (
                <div key={entry.key} className="flex items-center gap-1.5 px-4 py-1 text-11 text-ink-500 sticky top-0 bg-ink-850/95">
                  <Icon size={11} className="text-amber/70" />
                  {entry.label} · {entry.count}
                </div>
              )
            }
            if (entry.kind === 'action') {
              const { action, flatIdx: idx } = entry
              const active = idx === sel
              return (
                <Button variant="bare"
                  key={entry.key}
                  data-idx={idx}
                  onMouseEnter={() => setSel(idx)}
                  onClick={() => openAction(action)}
                  className={`w-full text-left !justify-start px-4 py-2 flex items-start gap-2.5 transition-colors
                    ${active ? 'bg-amber/15' : 'hover:bg-ink-800/60'}`}
                >
                  <span className="mt-0.5 text-11 px-1.5 py-px rounded shrink-0 border border-amber/35 text-amber">
                    跳转
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="text-13 text-ink-100 font-medium truncate block">{action.label}</span>
                    <span className="text-11 text-ink-500 line-clamp-1 block">{action.desc}</span>
                  </span>
                  <CornerDownLeft size={12} className={`mt-1 shrink-0 ${active ? 'text-amber' : 'text-ink-700'}`} />
                </Button>
              )
            }
            const { result: r, flatIdx: idx, docType: type } = entry
            const active = idx === sel
            return (
              <Button variant="bare"
                key={entry.key}
                data-idx={idx}
                onMouseEnter={() => setSel(idx)}
                onClick={() => open(r)}
                className={`w-full text-left !justify-start px-4 py-2 flex items-start gap-2.5 transition-colors
                  ${active ? 'bg-amber/15' : 'hover:bg-ink-800/60'}`}
              >
                <span className={`mt-0.5 text-11 px-1.5 py-px rounded shrink-0 border
                  ${type === 'chapter' ? 'border-info/30 text-info' : type === 'character' ? 'border-violet-400/30 text-violet-300' : 'border-success/30 text-success'}`}>
                  {r.source}
                  {r.hitCount != null && r.hitCount > 1 && (
                    <span className="ml-1 text-ink-400">第 {r.hitIndex}/{r.hitCount} 处</span>
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="text-13 text-ink-100 font-medium truncate block">{r.title}</span>
                  <span className="text-11 text-ink-500 line-clamp-1 block">{r.snippet || '（无正文摘要）'}</span>
                </span>
                <CornerDownLeft size={12} className={`mt-1 shrink-0 ${active ? 'text-amber' : 'text-ink-700'}`} />
              </Button>
            )
          })}
          {virtual.bottomPad > 0 && <div style={{ height: virtual.bottomPad }} aria-hidden="true" />}
        </div>

        {/* 底部提示 */}
        <div className="flex items-center gap-3 px-4 h-9 border-t border-ink-700 text-11 text-ink-600 bg-ink-900/60">
          <span className="flex items-center gap-1"><Hash size={10} />{flat.length} 条结果</span>
          <span className="flex-1" />
          <span>↑↓ 选择 · 回车打开 · Esc 关闭</span>
        </div>
      </div>
    </Modal>
  )
}
