import ResizeHandle, { type ResizablePane } from '@/components/common/ResizeHandle'
import { Z } from '@/lib/app/zLayer'
import { Button } from '@/components/common/Button'
import ReaderLaunchButton from '@/components/reader/ReaderLaunchButton'
import PieceProfileDialog from '@/components/collection/PieceProfileDialog'
import HelpPopover from '@/components/common/HelpPopover'
import type { CollectionKind, Volume, VolumeGroup, Chapter, ChapterStatus } from '@/lib/types'
import { BookMarked, Upload, FileDown, FolderPlus, Layers, GripVertical, ChevronDown, ChevronRight, FilePlus, FilePlus2, FileText, Trash2, Hash, Inbox } from 'lucide-react'
import { buildVolumeTreeEntries, nextVolumeGroupTitle } from '@/lib/outline/volumeGroups'
import { VolumeGroupHeader, VolumeGroupMoveMenu } from '@/components/editor/ChapterTreeVolumeGroup'
import type { Dispatch, SetStateAction } from 'react'
import { isFreeVolume, realVolumes, nextVolumeTitle } from '@/lib/outline/freeVolume'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { foldVh } from '@/lib/settings/theme'
import { flattenChapters } from '@/lib/outline/chapterSeq'
import { chapterTreeWindow } from '@/lib/editor/chapterTreeWindow'
import { getCurrentProjectId } from '@/lib/db/core'
import { chapterWriteIssues } from '@/lib/outline/chapterWriteLog'
import { BatchActionBar, BatchCheckbox, BatchDangerButton, BatchToggleButton } from '@/components/common/BatchActionBar'
import { CHAPTER_STATUS_OPTIONS, useChapterTreeBatch } from '@/components/editor/useChapterTreeBatch'

/** 展开卷后最多同时渲染的章节行数；超过它按窗口切片（千章长篇不一次铺满 DOM） */
const CHAPTER_TREE_WINDOW_SIZE = 120

/**
 * 正文编辑页的**左侧章节树**（2026-09-19 从 NovelEditor.tsx 抽出，原 1113~1287 行）。
 *
 * 抽它的理由：这是编辑器里唯一「自成一体」的大块 —— 卷/章渲染 + 拖拽重排 +
 * 宽度拖拽 + 导出/新建入口都在这一棵子树里；搬出去之后父组件只剩「顶部工具栏 +
 * 编辑区叠层 + 弹窗调度」，读起来才像三件事而不是一团。
 *
 * 🔴 状态**一件都没搬**：拖拽态（dragKind / dragId / overKey）、展开态（expanded）、
 *    章节序号（chapterSeqs）全部留在父组件，以 props 传进来 ——
 *    因为父组件里还有别的地方在读它们（拖拽落点判定、状态栏、导出）。这是「搬视图不搬状态」。
 */

/** 章节树状态圆点颜色 */
const STATUS_DOT: Record<ChapterStatus, string> = {
  '构思': 'bg-ink-500',
  '细纲': 'bg-sky-400',
  '草稿': 'bg-amber',
  '修改': 'bg-orange-400',
  '完稿': 'bg-emerald-400',
  '已发布': 'bg-emerald-500',
}

interface Props {
  /** 栏目宽度与拖拽手柄（useResizable 的返回值，整体传进来） */
  pane: ResizablePane
  projectName: string
  volumes: Volume[]
  chapters: Chapter[]
  expanded: Set<string>
  setExpanded: Dispatch<SetStateAction<Set<string>>>
  overKey: null | { kind: 'vol' | 'ch' | 'group'; id: string; pos: 'before' | 'after' }
  setOverKey: Dispatch<SetStateAction<null | { kind: 'vol' | 'ch' | 'group'; id: string; pos: 'before' | 'after' }>>
  dragKind: null | 'vol' | 'ch' | 'group'
  setDragKind: Dispatch<SetStateAction<null | 'vol' | 'ch' | 'group'>>
  setDragId: Dispatch<SetStateAction<string | null>>
  resetDrag: () => void
  handleDrop: () => void
  /** UX12 键盘替代入口：Alt+↑/↓ 在同卷内移动章节 / 在真卷之间移动分卷 */
  moveByKeyboard: (kind: 'vol' | 'ch', id: string, dir: -1 | 1) => void
  setNamePrompt: Dispatch<SetStateAction<null | { kind: 'addVol' | 'addVolInGroup' | 'addVolGroup' | 'renVolGroup' | 'addVolGroupWithVol' | 'addCh' | 'addFreeCh' | 'addLastCh' | 'addPiece' | 'renVol' | 'renCh'; title: string; def: string; payload?: unknown }>>
  nextChapterNo: number
  /**
   * 「新建最新章节」的落点：最新真卷 + 卷内下一序号；没有真卷时为 null（按钮禁用）。
   * 🔴 由模型层算好传进来（`latestChapterTarget`），不要在视图里再判一次卷序 —— 两份判定必然漂。
   */
  latestTarget: { volumeId: string; volumeTitle: string; order: number } | null
  activeId: string | null
  openChapter: (id: string) => void
  chapterSeqs: Map<string, number>
  removeVolume: (vol: Volume) => void
  removeChapter: (ch: Chapter) => void
  toggleExcludeNumbering: (ch: Chapter) => void
  runExport: (fn: (m: typeof import('@/lib/storage/exporter')) => void) => void
  /** 导出菜单开合 —— 状态留在 useNovelEditorModel（`runExport` 里要顺手关掉），此处只读用 */
  exportOpen: boolean
  setExportOpen: Dispatch<SetStateAction<boolean>>
  /** 打开「导出全书（Markdown / PDF / Word / 平台粘贴版）」格式弹窗 —— 弹窗本体挂在 NovelEditor 上 */
  setExportFormatTab: (t: 'platform' | 'markdown' | 'docx' | 'pdf' | null) => void
  /** 3.0.1：打开「批量导入正文」弹窗 —— 弹窗本体挂在 NovelEditor 上 */
  setImportOpen: Dispatch<SetStateAction<boolean>>
  /** 批量章节操作完成后的回调 */
  onBatchMutated?: () => Promise<void> | void
  /** 4.1.0 合集：不显示全书连续章号与「不计入序号」控件（篇目内标题优先） */
  hideNumbers?: boolean
  /** 4.1.0/4.1.5 合集（短篇 / 散文·诗歌）：把「卷」按篇目文案显示，新建即建篇目 + 首节 */
  pieceMode?: boolean
  /** 4.1.5 合集子类型：区分短篇合集（含按篇设定提示）与散文·诗歌合集（无设定页签） */
  collectionKind?: CollectionKind | null
  /** 篇目档案保存后的刷新（父组件 reload 卷章） */
  onProfileSaved?: () => Promise<void> | void
  /** 4.1.6：中长篇卷组（仅非合集长篇使用） */
  volumeGroups?: VolumeGroup[]
  collapsedGroups?: Set<string>
  onToggleGroupCollapsed?: (groupId: string) => void
  onDissolveGroup?: (group: VolumeGroup) => void
  onMoveVolumeToGroup?: (volumeId: string, groupId: string | null) => void
}

/**
 * 章节树 800 行，重渲染成本高：
 *   · 父组件每次击键都会重渲染（正文 state 在 NovelEditor）；
 *   · 切章后 effect 还会再同步一次草稿 state。
 * 用 memo 按数据做浅比较：动作 props 在 NovelEditor 里已转发成引用稳定的函数，
 * 其余数据 props 只在真正变化时才换引用。切章只渲染一次，打字时整棵树不参与重渲染。
 */
function NovelEditorChapterTree({
  pane, projectName, volumes, chapters, expanded, setExpanded,
  overKey, setOverKey, dragKind, setDragKind, setDragId, resetDrag, handleDrop, moveByKeyboard,
  setNamePrompt, nextChapterNo, latestTarget, activeId, openChapter, chapterSeqs,
  removeVolume, removeChapter, toggleExcludeNumbering, runExport,
  exportOpen, setExportOpen, setExportFormatTab, setImportOpen, onBatchMutated, hideNumbers = false, pieceMode = false, collectionKind = null,
  onProfileSaved,
  volumeGroups = [], collapsedGroups, onToggleGroupCollapsed, onDissolveGroup, onMoveVolumeToGroup,
}: Props) {
  /** 新建章节菜单开合（提示词弹窗由父组件管，这里只管这一小块 UI） */
  const [addOpen, setAddOpen] = useState(false)
  /** 哪一卷的「移入卷组」菜单当前展开（保持该卷行操作区可见，避免鼠标移入菜单时闪隐） */
  const [openMoveVolId, setOpenMoveVolId] = useState<string | null>(null)
  /** 篇目档案编辑目标（仅短篇合集篇目模式） */
  const [profileVol, setProfileVol] = useState<Volume | null>(null)
  /**
   * 3.6.0 · E：哪些章「正文已保存、整理没做完」。
   *
   * 🔴 只标**已提交但没全绿**的记录（摘要失败 / 设定未完成 / 总表未同步），
   *    这样列表里出现琥珀点时，含义是确定的「这章还欠收拾」，不是装饰。
   *    读取失败时给出 `writeErr` 并在标题上说明，不静默当作「都正常」。
   */
  const [writeState, setWriteState] = useState<{
    map: Map<string, string[]>
    writtenCount: Map<string, number>
    error?: string
  }>({ map: new Map(), writtenCount: new Map() })

  // 3.6.0 · E：写回执只在**保存后**可能变化，与「切到哪一章」无关。
  // 原先依赖 activeId，每次切章都重读 + setWriteState → 白白再渲染一遍 800 行。
  useEffect(() => {
    let cancelled = false
    void chapterWriteIssues(getCurrentProjectId()).then(r => {
      if (!cancelled) setWriteState(r)
    })
    return () => { cancelled = true }
  }, [chapters])

  // 2.6.1 配套：打开项目恢复到上次章节（可能在很深的卷里）时，把高亮行滚进可视区，
  // 否则长列表里落点根本看不见。block:'nearest' 保证用户手动点选时（本就在可视区内）零滚动。
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!activeId || !listRef.current) return
    const el = listRef.current.querySelector(`[data-chapter-id="${CSS.escape(activeId)}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [activeId])
  /**
   * 3.3.1（主人 2026-10-30）：**首次打开编辑器，列表直接停在最新一章**。
   *
   * 此前打开长书时列表停在最上面，作者每次都要往下翻几十行才看到新章。
   * 只在**第一次**（这个组件挂载后的首帧）滚一次：之后一律跟随选中的章节，
   * 免得作者正翻着目录被拽走。不改选中项 —— 想切哪章仍是作者自己点。
   */
  const didSeekLatest = useRef(false)
  useEffect(() => {
    if (didSeekLatest.current || !listRef.current) return
    // 章节还没进来（首次加载）时别标记为已完成，等有内容再说
    if (chapters.length === 0) return
    didSeekLatest.current = true
    const frame = requestAnimationFrame(() => {
      const list = listRef.current
      if (!list) return
      const rows = list.querySelectorAll('[data-chapter-id]')
      const last = rows[rows.length - 1] as HTMLElement | undefined
      last?.scrollIntoView({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [chapters.length])
  // 与 useNovelEditorModel 的 `active` 同一派生（同一份 chapters / activeId）：`active` 那边是
  // `chapters.find(c => c.id === activeId) ?? null`。此处自带一份，省得再往这棵树里传一个 prop。
  const activeChapter = chapters.find(c => c.id === activeId) ?? null
  // 按卷分组的章节（2026-10-04 六维审计 A5）：原先在 `volumes.map` 回调里对每卷 filter+sort 一次
  // （O(卷 × 章)，每次重渲染都重算）。这里提到渲染外算一次 —— 🔴 map 回调里不能调 hook，故必须先预分组。
  // 组内按 order 升序，与原先「每卷就地 filter + sort」的结果逐项一致。
  const chaptersByVolume = useMemo(() => {
    const m = new Map<string, Chapter[]>()
    for (const c of chapters) {
      const arr = m.get(c.volumeId)
      if (arr) arr.push(c)
      else m.set(c.volumeId, [c])
    }
    for (const arr of m.values()) arr.sort((a, b) => a.order - b.order)
    return m
  }, [chapters])
  /** 全书叙事顺序（扁平）—— 导出菜单与逐一导出共用，避免渲染期重复 flatten */
  const allChapters = useMemo(() => flattenChapters(volumes, chapters), [volumes, chapters])
  /** 视窗放大档位：每次「显示更多」多渲染一屏；切章时仍以当前激活章为中心 */
  const [windowExtra, setWindowExtra] = useState(0)
  /** 4.1.6：仅中长篇小说（非合集）启用卷组树结构 */
  const treeEntries = useMemo(
    () => (pieceMode ? volumes.map(volume => ({ kind: 'vol' as const, key: `vol:${volume.id}`, volume })) : buildVolumeTreeEntries(volumes, volumeGroups)),
    [pieceMode, volumes, volumeGroups],
  )
  /** 当前真的会渲染的章节 id 顺序（只含展开卷及未折叠卷组；用于窗口锚点计算） */
  const openChapterIds = useMemo(() => {
    const out: string[] = []
    for (const entry of treeEntries) {
      if (entry.kind === 'group') {
        if (collapsedGroups?.has(entry.group.id)) continue
        for (const vol of entry.volumes) {
          if (!expanded.has(vol.id)) continue
          const chs = chaptersByVolume.get(vol.id)
          if (chs) for (const c of chs) out.push(c.id)
        }
      } else {
        if (!expanded.has(entry.volume.id)) continue
        const chs = chaptersByVolume.get(entry.volume.id)
        if (chs) for (const c of chs) out.push(c.id)
      }
    }
    return out
  }, [treeEntries, collapsedGroups, expanded, chaptersByVolume])
  const windowRange = useMemo(
    () => chapterTreeWindow(openChapterIds, activeId, CHAPTER_TREE_WINDOW_SIZE * (1 + windowExtra)),
    [openChapterIds, activeId, windowExtra],
  )
  /** null = 全量渲染（未超过阈值）；Set = 只渲染窗口内的章 */
  const visibleChapterIds = useMemo(() => {
    if (windowRange.start === 0 && windowRange.end === openChapterIds.length) return null
    return new Set(openChapterIds.slice(windowRange.start, windowRange.end))
  }, [openChapterIds, windowRange])
  const hiddenBefore = windowRange.start
  const hiddenAfter = Math.max(0, openChapterIds.length - windowRange.end)
  const batch = useChapterTreeBatch({
    projectId: getCurrentProjectId(),
    volumes,
    chapters,
    visibleChapterIds: openChapterIds,
    onReload: onBatchMutated,
  })
  const unit = pieceMode ? '节' : '章'
  const effectiveCollectionKind: CollectionKind | null = collectionKind ?? (pieceMode ? 'short-story' : null)
  const isStoryPiece = effectiveCollectionKind === 'short-story'
  const pieceHelp = pieceMode
    ? (isStoryPiece
      ? '篇目 / 小节结构树：一个合集项目装多篇短篇，每篇一个篇目，篇下可建多个小节。\n\n· 右上「新建篇目」建篇目并自动建首节；篇名右侧悬停「＋」在该篇目下新建小节；\n· 顶部「新建章节」菜单：给最后一篇追加小节，或新建「自由章节」（暂不归篇）；\n· 悬停「⋮⋮」可拖动篇目排序、把小节拖到其他篇目；\n· 单击篇名改名，展开箭头查看并单击小节打开正文，双击小节名可改名；悬停篇名行的「档案」可填状态 / 目标字数 / 标签 / 备注；\n· 删除篇目不会删除其专属设定：设定保留为「未归属」，可在侧栏「未归属设定」改配或删除；\n· 合集内不显示全书连续章号；新增设定自动归属当前篇目（侧栏可切换当前篇目）。'
      : '篇目 / 小节结构树：一个散文·诗歌合集可按主题建多个篇目，每个篇目下支持新建多个小节（也可一篇一节直接写）。\n\n· 右上「新建篇目」建篇目并自动建首节；篇名右侧悬停「＋」在该篇目下新建小节；\n· 顶部「新建章节」菜单：给最后一篇追加小节，或新建「自由章节」（暂不归篇）；\n· 悬停「⋮⋮」可拖动篇目排序、把小节拖到其他篇目；\n· 单击篇名改名，展开箭头查看并单击小节打开正文，双击小节名可改名；悬停篇名行的「档案」可填状态 / 目标字数 / 标签 / 备注；\n· 合集内不显示全书连续章号；篇目仅包含一个同名小节时，阅读与导出自动去重标题。')
    : '全书的卷 / 章结构树，也是章节间切换的入口。\n\n· 右上「卷组」图标（叠层）可新建单层卷组，把多卷按视角/篇章折叠整理；卷行悬停「移入卷组」图标或直接拖到卷组头即可归组，解散卷组仅放回分卷、不删卷和章；\n· 右上「新建卷」建卷，卷名右侧悬停出现「＋」新建该卷下的章；\n· 右上「新建章节」是二选一：「最新章节」自动挂到**最后一卷的末尾**、正文序号接着上一章往下排；「自由章节」不归入任何卷、收进「自由章节」托管卷（排全书最前、不占正文序号），随时可拖进任意卷；\n· 悬停出现「⋮⋮」拖把，按住可拖动分卷/章节重排，章节可拖到其他卷（拖到空卷的「+ 新建第一章」处可加入该卷）；\n· 单击章节打开正文；双击章名可改名；单击卷名可改卷名；\n· 章前小圆点是状态色：灰=构思、蓝=细纲、黄=草稿、橙=修改、绿=完稿/已发布；\n· 圆点右侧的小数字是「正文序号」：由卷序与章序自动生成，跨卷连续，改名不会影响它，拖拽重排后会自动重算；\n· 悬停出现「＃」可把某章设为「不计入序号」（序章 / 番外 / 后记不占号），设后该图标变琥珀色常驻，再点一次恢复；\n· 悬停出现垃圾桶可删除，删除的卷章进回收站，可在工具栏「回收站」里恢复；\n· 右上「导出」图标是全书导出的唯一入口：本章 / 全本 TXT / Markdown / EPUB / Word（可排版、可导投稿稿）/ 平台粘贴版 / 按卷 / 按章节逐一导出。\n· 右上「导入」图标（导出左侧）可批量导入正文：选文件（.txt / .md / .docx / .json，可多选）或粘贴原文，自动切成卷章，预览里可改卷名/章名、逐章勾选，确认后追加到当前项目（纯本地、不接 AI）。\n\n新建章节会自动登记进该卷的「章节台账」，字数与摘要保存时同步。'
  return (
      <div
        data-guide="chapter-tree"
        className="relative shrink-0 border-r border-ink-700/70 bg-ink-900/95 flex flex-col"
        style={{ width: pane.size, minWidth: pane.size }}
      >
        {/* 拖拽调整章节树宽度 */}
        <ResizeHandle pane={pane} label="章节栏宽度" layer={Z.pageHandle} />
        <div className="flex items-center justify-between flex-wrap gap-x-1 gap-y-1 px-2.5 pr-3.5 py-1.5 min-h-12 border-b border-ink-700/70 shrink-0" data-chapter-toolbar>
          <span className="shrink-0 whitespace-nowrap text-12 font-semibold text-ink-200 flex items-center gap-1">
            <BookMarked size={13} className="text-amber" /> {pieceMode ? '篇目 / 小节' : '章节'}
            <HelpPopover title={pieceMode ? '篇目 / 小节怎么用' : '卷章目录怎么用'} width="22rem" side="right">
              {pieceHelp}
            </HelpPopover>
          </span>
          <div className="ml-auto flex items-center justify-end gap-0.5 shrink-0">
            {/* 3.0.1：批量导入正文 —— 把在别处写好的存稿整批搬进卷/章（纯本地，不接 AI）。
                放在「导出」左侧：导入/导出是对称的一对，作者心智里也在同一处找。 */}
            <Button variant="icon-amber" size="xs"
              onClick={() => setImportOpen(true)}
              className="shrink-0"
              title={pieceMode ? '批量导入正文：自动切成篇目 / 小节，预览确认后写入' : '批量导入正文：从文件或粘贴导入（.txt / .md / .docx / .json），自动切成卷章，预览确认后写入'}>
              <FileDown size={13} />
            </Button>
            {/* 导出：本章 / 全本 / 多格式 / 按卷 / 按章节 —— 全书导出的**唯一入口**。
                2.8.0 从编辑器工具栏迁来：原先工具栏与本处各挂一个导出按钮、功能重叠且不一致
                （本处只导全本 TXT），现统一收在这里的富功能版。
                按钮用 `bare` + 显式 `h-8`：要让「图标 + 折叠箭头」并排，不能用 icon-amber
                （它是定宽 w-8，会被箭头挤破）；h-8 与同排两个 icon-amber 键等高。 */}
            <div className="relative shrink-0">
              <Button variant="bare"
                onClick={() => setExportOpen(o => !o)}
                className={`flex items-center px-1 h-6 shrink-0 rounded-lg transition-colors ${exportOpen ? 'text-amber bg-amber/15' : 'text-ink-400 hover:text-amber'}`}
                title={pieceMode ? '导出全书：本篇 / 全书 / Markdown / PDF / Word / 平台粘贴版 / 按篇目 / 按小节' : '导出全书：本章 / 全本 TXT / Markdown / EPUB / 整书 PDF / Word（可排版·投稿稿）/ 平台粘贴版 / 按卷 / 按章节'}
              >
                <Upload size={13} />
                <ChevronDown size={9} className="ml-0.5 opacity-70" />
              </Button>
              {exportOpen && (
                <>
                  {/* 点外部关闭的遮罩：纯装饰性，给 aria-hidden 让朗读器忽略
                      （关闭功能本身由 Esc / 再点按钮提供，见 2026-09-22 六维审计 U5） */}
                  <div className="fixed inset-0" style={{ zIndex: Z.pagePanel }} onClick={() => setExportOpen(false)} aria-hidden />
                  {/* left-0 而非 right-0：章节栏最窄只有 200px、菜单 min-w 220px，右对齐会越过屏幕左缘 */}
                  <div className="absolute left-0 top-full mt-1 min-w-[220px] bg-ink-850 border border-ink-700 rounded-lg shadow-2xl py-1.5 overflow-y-auto ws-surface"
style={{ zIndex: Z.pagePanelTop, maxHeight: foldVh('60vh') }}>
                    {activeChapter && (
                      <Button variant="bare"
                        onClick={() => runExport(m => m.exportChapter(projectName, activeChapter))}
                        className="w-full text-left !justify-start px-3 py-1.5 text-12 text-ink-100 hover:bg-ink-700 flex items-center gap-2"
                      >
                        <Upload size={11} className="text-amber" /> 导出本章（{activeChapter.title}）
                      </Button>
                    )}
                    <Button variant="bare"
                      onClick={() => runExport(m => m.exportWholeBook(projectName, volumes, chapters))}
                      className="w-full text-left !justify-start px-3 py-1.5 text-12 text-ink-100 hover:bg-ink-700 flex items-center gap-2"
                    >
                      <Upload size={11} className="text-amber" /> {pieceMode ? '导出全书（合集）' : '导出全本（一卷一章）'}
                    </Button>
                    <div className="my-1 mx-2 border-t border-ink-700" />
                    <div className="px-3 py-1 text-11 text-ink-500">导出全文（多格式）</div>
                    <Button variant="bare"
                      onClick={() => { setExportOpen(false); setExportFormatTab('markdown') }}
                      className="w-full text-left !justify-start px-3 py-1.5 text-12 text-ink-100 hover:bg-ink-700 flex items-center gap-2"
                    >
                      <Upload size={11} className="text-amber" /> 导出全书（Markdown）
                    </Button>
                    <Button variant="bare"
                      onClick={() => runExport(m => m.exportEPUB(projectName, volumes, chapters))}
                      className="w-full text-left !justify-start px-3 py-1.5 text-12 text-ink-100 hover:bg-ink-700 flex items-center gap-2"
                    >
                      <Upload size={11} className="text-amber" /> 导出全书（EPUB）
                    </Button>
                    <Button variant="bare"
                      onClick={() => { setExportOpen(false); setExportFormatTab('pdf') }}
                      className="w-full text-left !justify-start px-3 py-1.5 text-12 text-ink-100 hover:bg-ink-700 flex items-center gap-2"
                      title={pieceMode ? '整书 PDF：含封面、目录与分篇目分页；桌面版直出中文 PDF，网页/便携版唤起打印预览另存为 PDF' : '整书 PDF：含封面、目录与分卷分页；桌面版直出中文 PDF，网页/便携版唤起打印预览另存为 PDF'}
                    >
                      <Upload size={11} className="text-amber" /> 导出全书（PDF）
                    </Button>
                    <Button variant="bare"
                      onClick={() => { setExportOpen(false); setExportFormatTab('docx') }}
                      className="w-full text-left !justify-start px-3 py-1.5 text-12 text-ink-100 hover:bg-ink-700 flex items-center gap-2"
                      title="Word（DOCX）：可选排版（字号 / 对齐 / 缩进 / 行距 / 字体），也可一键导出投稿稿（书名 + 简介 + 选定章节）"
                    >
                      <Upload size={11} className="text-amber" /> 导出全书（Word · 可排版 / 投稿稿）
                    </Button>
                    <Button variant="bare"
                      onClick={() => { setExportOpen(false); setExportFormatTab('platform') }}
                      className="w-full text-left !justify-start px-3 py-1.5 text-12 text-ink-100 hover:bg-ink-700 flex items-center gap-2"
                      title={pieceMode ? '干净纯文本，可配小节标题样式 / 段落间距 / 篇目标题 / 附设定集' : '干净纯文本，可配章节标题样式 / 段落间距 / 卷标题 / 附设定集'}
                    >
                      <Upload size={11} className="text-amber" /> 导出全书（平台粘贴版）
                    </Button>
                    <div className="my-1 mx-2 border-t border-ink-700" />
                    <div className="px-3 py-1 text-11 text-ink-500">{pieceMode ? '按篇目导出' : '按卷导出'}</div>
                    {volumes.length === 0 ? (
                      <div className="px-3 py-1.5 text-11 text-ink-500">{pieceMode ? '暂无篇目' : '暂无分卷'}</div>
                    ) : volumes.map(vol => (
                      <Button variant="bare"
                        key={vol.id}
                        onClick={() => runExport(m => m.exportVolume(projectName, vol, chapters))}
                        className="w-full text-left !justify-start pl-5 pr-3 py-1 text-12 text-ink-200 hover:bg-ink-700 truncate"
                        title={`导出「${vol.title}」`}
                      >
                        {/* 口径统一到上面已算好的 chaptersByVolume（原处是 O(卷×章) 的全表扫描，
                            且与第 88 行的分组算法各自为政，改一处容易漏另一处） */}
                        {vol.title}（{chaptersByVolume.get(vol.id)?.length ?? 0} {unit}）
                      </Button>
                    ))}
                    <div className="my-1 mx-2 border-t border-ink-700" />
                    <div className="px-3 py-1 text-11 text-ink-500">{pieceMode ? '按小节导出' : '按章节导出'}</div>
                    <Button variant="bare"
                      disabled={allChapters.length === 0}
                      onClick={async () => {
                        if (allChapters.length === 0) return
                        // 每章一个文件——使用循环 setTimeout 避免浏览器拦截多个下载
                        const m = await import('@/lib/storage/exporter')
                        let i = 0
                        const all = allChapters
                        const tick = () => {
                          if (i >= all.length) return
                          m.exportChapter(projectName, all[i++])
                          setTimeout(tick, 250)
                        }
                        tick()
                        setExportOpen(false)
                      }}
                      className="w-full text-left !justify-start px-3 py-1.5 text-12 text-ink-200 hover:bg-ink-700 flex items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <Upload size={11} /> {pieceMode ? '全部小节逐一导出' : '全部章节逐一导出'}（{chapters.length} 个文件）
                    </Button>
                    <div className="max-h-40 overflow-y-auto">
                      {allChapters.map(ch => (
                        <Button variant="bare"
                          key={ch.id}
                          onClick={() => runExport(m => m.exportChapter(projectName, ch))}
                          className="w-full text-left !justify-start pl-5 pr-3 py-0.5 text-11 text-ink-300 hover:bg-ink-700 truncate"
                          title={ch.title}
                        >
                          {ch.title}
                        </Button>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>
            {/* 3.7.5（Q-03）：阅读模式入口 —— 与导入 / 新建卷 / 新建章节 同排同款，只放图标 */}
            <BatchToggleButton
              active={batch.batchMode}
              onClick={batch.toggleBatchMode}
              disabled={chapters.length === 0}
              title={pieceMode ? '批量管理小节：批量改状态 / 移篇目 / 移入回收站' : '批量管理章节：批量改状态 / 移卷 / 移入回收站'}
              compact
            />
            <ReaderLaunchButton
              projectId={activeChapter?.projectId ?? volumes[0]?.projectId ?? ''}
              projectName={projectName}
              initialChapterId={activeChapter?.id ?? null}
              collectionKind={effectiveCollectionKind}
              mode="icon"
              variant="bare"
              size="xs"
              className="px-1 h-6 shrink-0 text-ink-400 hover:text-amber rounded-lg transition-colors"
            />
            {!pieceMode && (
              <Button variant="icon-amber" size="xs"
                onClick={() => setNamePrompt({ kind: 'addVolGroup', title: '新建卷组', def: nextVolumeGroupTitle(volumeGroups) })}
                title="新建卷组（用于折叠整理多卷，如按主角视角或篇章分部；解散不删卷和章）" className="shrink-0">
                <Layers size={13} />
              </Button>
            )}
            <Button variant="icon-amber" size="xs"
              onClick={() => pieceMode
                ? setNamePrompt({ kind: 'addPiece', title: '新建篇目', def: nextVolumeTitle(volumes, true) })
                : setNamePrompt({ kind: 'addVol', title: '新建卷', def: nextVolumeTitle(volumes, false) })}
              title={pieceMode ? '新建篇目（同时创建首节正文）' : '新建卷'} className="shrink-0">
              <FolderPlus size={13} />
            </Button>
            {/* 新建章节：一个入口、二选一（2026-10-30 主人要求，原「新建自由章节」的功能保留）。
                两条意图不一样，必须让作者自己选：
                  · 最新章节 —— 挂到最后一卷末尾、进正文序号；
                  · 自由章节 —— 不归卷、恒排全书最前、不占正文序号（见 lib/freeVolume.ts）。
                用 bare + h-8 与同排导出键等高；面板/遮罩层号沿用导出菜单那套（Z.pagePanel）。 */}
            <div className="relative shrink-0">
              <Button variant="bare"
                onClick={() => setAddOpen(o => !o)}
                className={`flex items-center px-1 h-6 shrink-0 rounded-lg transition-colors ${addOpen ? 'text-amber bg-amber/15' : 'text-ink-400 hover:text-amber'}`}
                title={pieceMode ? '新建小节：可追加到最后一个篇目，或新建自由章节' : '新建章节：可选择「最新章节」（追加到最后一卷末尾）或「自由章节」（不归卷）'}
                aria-haspopup="menu"
                aria-expanded={addOpen}
              >
                <FilePlus2 size={13} />
                <ChevronDown size={9} className="ml-0.5 opacity-70" />
              </Button>
              {addOpen && (
                <>
                  <div className="fixed inset-0" style={{ zIndex: Z.pagePanel }} onClick={() => setAddOpen(false)} aria-hidden />
                  <div
                    /* 🔴 右对齐 + 限宽：这个按钮在标题栏最右，用 left-0 展开会在窄面板里溢出被裁
                       （2026-10-31 实机验证：399px 宽时菜单右半边被面板边缘切掉，只看到「新建最…」）。
                       右侧两项的说明文字用 truncate，长卷名也不会把菜单撑出边界。 */
                    className="absolute right-0 top-full mt-1 min-w-[200px] bg-ink-850 border border-ink-700 rounded-lg shadow-2xl py-1.5 ws-surface"
                    style={{ zIndex: Z.pagePanelTop, maxWidth: `min(280px, calc(${foldVh('100vw')} - 24px))` }}
                    role="menu"
                  >
                    <Button variant="bare"
                      role="menuitem"
                      disabled={!latestTarget}
                      onClick={() => { setAddOpen(false); setNamePrompt({ kind: 'addLastCh', title: '新建最新章节', def: `第${nextChapterNo}章` }) }}
                      className="w-full !justify-start px-3 py-1.5 text-12 text-ink-100 hover:bg-ink-700 flex items-center gap-2 disabled:opacity-45"
                      title={latestTarget ? `追加到「${latestTarget.volumeTitle}」末尾，序号接着往下排` : (pieceMode ? '还没有篇目，请先「新建篇目」' : '还没有分卷，请先「新建卷」')}
                    >
                      <FilePlus size={11} className="text-amber" />
                      <span className="flex-1 min-w-0 text-left whitespace-nowrap">新建最新章节</span>
                      {/* 卷名可能很长（作者会写「第一卷 · 少年出山」这种）：截断而不是把菜单撑破 */}
                      <span className="shrink min-w-0 max-w-[92px] truncate text-11 text-ink-500">
                        {latestTarget ? latestTarget.volumeTitle : (pieceMode ? '暂无篇目' : '暂无分卷')}
                      </span>
                    </Button>
                    <Button variant="bare"
                      role="menuitem"
                      onClick={() => { setAddOpen(false); setNamePrompt({ kind: 'addFreeCh', title: '新建自由章节', def: `第${nextChapterNo}章` }) }}
                      className="w-full !justify-start px-3 py-1.5 text-12 text-ink-100 hover:bg-ink-700 flex items-center gap-2"
                      title={pieceMode ? '不归入任何篇目，收进「自由章节」托管卷（排全书最前、不占正文序号）' : '不归入任何卷，收进「自由章节」托管卷（排全书最前、不占正文序号）'}
                    >
                      <FilePlus2 size={11} className="text-amber" />
                      <span className="flex-1 min-w-0 text-left whitespace-nowrap">新建自由章节</span>
                      <span className="shrink-0 text-11 text-ink-500">{pieceMode ? '不归篇' : '不归卷'}</span>
                    </Button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {batch.batchMode && (
          <div className="px-2 py-1.5 border-b border-ink-700/70 shrink-0">
            <BatchActionBar
              compact
              alwaysShow
              selectedCount={batch.selectedCount}
              visibleCount={batch.visibleCount}
              allVisibleSelected={batch.allVisibleSelected}
              onSelectAll={batch.selectAllVisible}
              onClear={batch.exitBatch}
              unit={unit}
            >
              <select
                aria-label={pieceMode ? '批量修改小节状态' : '批量修改章节状态'}
                defaultValue=""
                disabled={batch.busy}
                onChange={e => {
                  const v = e.target.value as ChapterStatus | ''
                  e.target.value = ''
                  if (v) void batch.batchSetStatus(v)
                }}
                className="h-6 rounded-lg border border-ink-700 bg-ink-800 px-1 text-11 text-ink-200 outline-none focus:border-amber/50"
              >
                <option value="">状态…</option>
                {CHAPTER_STATUS_OPTIONS.map(s => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
              {volumes.length > 1 && (
                <select
                  aria-label={pieceMode ? '批量移动小节到篇目' : '批量移动章节到分卷'}
                  defaultValue=""
                  disabled={batch.busy}
                  onChange={e => {
                    const v = e.target.value
                    e.target.value = ''
                    if (v) void batch.batchMoveToVolume(v)
                  }}
                  className="h-6 max-w-[96px] rounded-lg border border-ink-700 bg-ink-800 px-1 text-11 text-ink-200 outline-none focus:border-amber/50"
                >
                  <option value="">{pieceMode ? '移篇目…' : '移卷…'}</option>
                  {volumes.map(v => (
                    <option key={v.id} value={v.id}>{v.title}</option>
                  ))}
                </select>
              )}
              <BatchDangerButton
                compact
                label={`删(${batch.selectedCount})`}
                busy={batch.busy}
                onClick={() => void batch.batchDelete()}
                title="批量移入回收站（可恢复）"
              />
            </BatchActionBar>
          </div>
        )}

        <div ref={listRef} className="flex-1 overflow-y-auto py-2 px-2">
          {realVolumes(volumes).length === 0 && (
            <div className="text-center py-14 text-ink-500 text-12 border border-dashed border-ink-700 rounded-lg mx-1">
              <FolderPlus size={18} className="mx-auto mb-2 text-ink-600" />
              {pieceMode ? '点击右上角「新建篇目」开始，或直接用「新建章节」写第一节' : '点击右上角「新建卷」开始，或直接用「新建章节」写第一章'}
            </div>
          )}
          {visibleChapterIds && hiddenBefore > 0 && (
            <Button variant="bare" onClick={() => setWindowExtra(n => n + 1)}
              className="w-full mb-1 px-2 py-1.5 rounded-md text-11 text-ink-500 hover:text-amber transition-colors"
              title={pieceMode ? '展开篇目后同时渲染的行数有上限；点这里向上放出一屏' : '展开卷后同时渲染的行数有上限；点这里向上放出一屏'}>
              上方还有 {hiddenBefore} {unit} · 显示更多
            </Button>
          )}
          {treeEntries.map(entry => {
            const renderVolumeNode = (vol: Volume) => {
            const chs = chaptersByVolume.get(vol.id) ?? []
            // 自由卷＝托管「未归类章节」的系统保留卷：不可拖、不可删，样式与真卷区分（见 lib/freeVolume.ts）
            const free = isFreeVolume(vol)
            const open = expanded.has(vol.id)
            const visibleChs = visibleChapterIds ? chs.filter(c => visibleChapterIds.has(c.id)) : chs
            const volWords = chs.reduce((s, c) => s + c.wordCount, 0)
            return (
              <div key={vol.id} className="mb-1.5" data-volume-id={vol.id}>
                <div
                  className={`group flex items-center gap-1 px-2 py-1.5 rounded-md hover:bg-ink-800 transition-colors ${overKey?.kind === 'vol' && overKey.id === vol.id ? 'ring-1 ring-amber/70 bg-amber/5' : ''}`}
                  data-volume-head
                  onDragOver={e => {
                    if (!dragKind) return
                    e.preventDefault()
                    const rect = e.currentTarget.getBoundingClientRect()
                    const pos: 'before' | 'after' = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
                    setOverKey({ kind: 'vol', id: vol.id, pos })
                  }}
                  onDrop={e => { e.preventDefault(); handleDrop() }}
                >
                  <span
                    draggable={!free}
                    onDragStart={e => { if (free) { e.preventDefault(); return } e.stopPropagation(); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', vol.id); setDragKind('vol'); setDragId(vol.id) }}
                    onDragEnd={() => resetDrag()}
                    // 🔴 键盘替代入口（UX12）：把手可聚焦，Alt+↑/↓ 等价于拖到上一/下一个真卷
                    tabIndex={free ? undefined : 0}
                    role={free ? undefined : 'button'}
                    aria-label={free ? undefined : `移动${pieceMode ? '篇目' : '卷'}「${vol.title}」：Alt 加向上/向下方向键`}
                    onKeyDown={free ? undefined : e => {
                      if (!e.altKey) return
                      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
                      e.preventDefault(); e.stopPropagation()
                      moveByKeyboard('vol', vol.id, e.key === 'ArrowUp' ? -1 : 1)
                    }}
                    className={free ? 'opacity-25 shrink-0 text-ink-600' : 'opacity-40 group-hover:opacity-100 cursor-grab active:cursor-grabbing text-ink-500 hover:text-amber transition-opacity shrink-0 focus-visible:opacity-100'}
                    title={free ? '「自由章节」固定在全书最前，不参与重排' : (pieceMode ? '拖动重排篇目；键盘：Alt+↑/↓' : '拖动重排分卷；键盘：Alt+↑/↓')}
                  >
                    <GripVertical size={12} />
                  </span>
                  <Button variant="icon-muted" size="xs"
                    title={open ? (pieceMode ? '收起本篇小节' : '收起本卷章节') : (pieceMode ? '展开本篇小节' : '展开本卷章节')}
                    aria-label={open ? (pieceMode ? '收起本篇小节' : '收起本卷章节') : (pieceMode ? '展开本篇小节' : '展开本卷章节')}
                    onClick={() => {
                      const next = new Set(expanded)
                      if (next.has(vol.id)) next.delete(vol.id); else next.add(vol.id)
                      setExpanded(next)
                    }}>
                    {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  </Button>
                  {free && <Inbox size={11} className="text-ink-500 shrink-0" />}
                  <span
                    onClick={() => setNamePrompt({ kind: 'renVol', title: pieceMode ? '修改篇目名' : '修改卷名', def: vol.title, payload: vol })}
                    className={`text-12 font-semibold cursor-pointer hover:text-amber transition-colors flex-1 min-w-0 truncate ${free ? 'text-ink-400' : 'text-ink-100'}`}
                    title={free ? '「自由章节」：托管未归类章节的系统保留卷（可改名，不可删除）' : vol.title}
                  >
                    {vol.title}
                  </span>
                  {pieceMode && vol.pieceStatus && (
                    <span className="shrink-0 rounded px-1 text-10 text-amber bg-amber/10" title="篇目状态">{vol.pieceStatus}</span>
                  )}
                  <span className={`${openMoveVolId === vol.id ? 'hidden' : 'group-hover:hidden'} shrink-0 text-10 text-ink-600`}>{chs.length}{pieceMode ? '节' : '章'}·{(volWords / 10000).toFixed(1)}万</span>
                  <div className={`${openMoveVolId === vol.id ? 'flex' : 'hidden group-hover:flex group-focus-within:flex'} items-center shrink-0 gap-0.5`}>
                  {pieceMode && !free && (
                    <Button variant="bare" iconOnly size="xs"
                      onClick={() => setProfileVol(vol)}
                      className="text-ink-400 hover:text-amber transition-colors duration-150"
                      title="篇目档案（状态 / 目标字数 / 标签 / 备注）"
                      aria-label="篇目档案"
                    >
                      <FileText size={12} />
                    </Button>
                  )}
                  {!pieceMode && !free && onMoveVolumeToGroup && (
                    <VolumeGroupMoveMenu
                      vol={vol}
                      groups={volumeGroups}
                      onMoveToGroup={onMoveVolumeToGroup}
                      onCreateGroupWithVolume={v => setNamePrompt({
                        kind: 'addVolGroupWithVol',
                        title: '新建卷组并移入',
                        def: nextVolumeGroupTitle(volumeGroups),
                        payload: v.id,
                      })}
                      onOpenChange={isOpen => setOpenMoveVolId(isOpen ? vol.id : null)}
                    />
                  )}
                  <Button variant="bare" iconOnly size="xs"
                    onClick={() => setNamePrompt({ kind: 'addCh', title: pieceMode ? '新建小节' : '新建章节', def: pieceMode ? `第${nextChapterNo}节` : `第${nextChapterNo}章`, payload: vol.id })}
                    className="text-ink-400 hover:text-amber transition-colors duration-150"
                    title={pieceMode ? '新建小节' : '新建章'}
                  >
                    <FilePlus2 size={12} />
                  </Button>
                  {!free && (
                    <Button variant="icon-danger" size="xs"
                      title={pieceMode ? '删除该篇目' : '删除该卷'}
                      aria-label={pieceMode ? '删除该篇目' : '删除该卷'}
                      onClick={() => removeVolume(vol)}
                      className="p-0.5 transition-colors duration-150">
                      <Trash2 size={12} />
                    </Button>
                  )}
                  </div>
                </div>
                {open && (
                  <div className="ml-3 border-l border-ink-700 pl-1 mt-0.5 space-y-0.5">
                    {visibleChs.map(ch => {
                      const isActive = activeId === ch.id
                      const isChecked = batch.selectedIds.has(ch.id)
                      return (
                        <div
                          key={ch.id}
                          data-chapter-id={ch.id}
                          onClick={e => { if (batch.batchMode) batch.toggle(ch.id, e.shiftKey); else openChapter(ch.id) }}
                          className={`group flex items-center gap-1.5 px-2 py-1.5 rounded cursor-pointer transition-colors
                            ${isChecked ? 'bg-amber/15 text-amber ring-1 ring-inset ring-amber/40' : isActive ? 'bg-amber/15 text-amber' : 'text-ink-300 hover:bg-ink-800'}
                            ${overKey?.kind === 'ch' && overKey.id === ch.id ? (overKey.pos === 'before' ? 'shadow-[inset_0_2px_0_0_rgb(var(--amber)/0.7)]' : 'shadow-[inset_0_-2px_0_0_rgb(var(--amber)/0.7)]') : ''}`}
                          onDragOver={e => {
                            if (dragKind !== 'ch') return
                            e.preventDefault(); e.stopPropagation()
                            const rect = e.currentTarget.getBoundingClientRect()
                            const pos: 'before' | 'after' = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
                            setOverKey({ kind: 'ch', id: ch.id, pos })
                          }}
                          onDrop={e => { e.preventDefault(); e.stopPropagation(); handleDrop() }}
                        >
                          <span
                            draggable
                            onDragStart={e => { e.stopPropagation(); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', ch.id); setDragKind('ch'); setDragId(ch.id) }}
                            onDragEnd={() => resetDrag()}
                            // 🔴 键盘替代入口（UX12）：章只能在自己卷内换位，跨卷仍走拖拽或「移到其他卷」
                            tabIndex={0}
                            role="button"
                            aria-label={`移动${pieceMode ? '小节' : '章节'}「${ch.title}」：Alt 加向上/向下方向键（仅在本${pieceMode ? '篇' : '卷'}内）`}
                            onKeyDown={e => {
                              if (!e.altKey) return
                              if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
                              e.preventDefault(); e.stopPropagation()
                              moveByKeyboard('ch', ch.id, e.key === 'ArrowUp' ? -1 : 1)
                            }}
                            className="opacity-0 group-hover:opacity-100 cursor-grab active:cursor-grabbing text-ink-500 hover:text-amber transition-opacity shrink-0 focus-visible:opacity-100"
                            title={pieceMode ? '拖动重排 / 移到其他篇目；键盘：Alt+↑/↓' : '拖动重排 / 移到其他卷；键盘：Alt+↑/↓'}
                          >
                            <GripVertical size={12} />
                          </span>
                            {batch.batchMode && (
                              <BatchCheckbox
                                checked={isChecked}
                                onToggle={shift => batch.toggle(ch.id, shift)}
                                label={`选择章节「${ch.title}」`}
                              />
                            )}
                            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${STATUS_DOT[ch.status]}`} title={ch.status} />
                            {/* 3.6.0 · E：正文已保存但整理没做完 —— 悬停看具体欠哪一步 */}
                            {writeState.map.get(ch.id)?.length ? (
                              <span
                                data-chapter-write-issue
                                className="shrink-0 text-10 leading-none text-amber"
                                title={`这章正文已保存，但还没收尾：${writeState.map.get(ch.id)!.join('；')}`
                                  + (writeState.writtenCount.get(ch.id)
                                    ? `（本轮设定已登记 ${writeState.writtenCount.get(ch.id)} 条，可在设定表核对）`
                                    : '')}
                              >
                                ●
                              </span>
                            ) : null}
                            {/* 系统派生的正文序号：与章名无关，改名字它也不会变（合集内不显示全书连号） */}
                            {!hideNumbers && (
                            <span
                              className="text-10 text-ink-600 shrink-0 tabular-nums min-w-[1.25rem] text-right"
                              title={ch.excludeFromNumbering ? '不计入序号（序章 / 番外 / 后记）' : (pieceMode ? '正文序号' : '正文序号（由卷序与章序派生）')}
                            >
                              {chapterSeqs.get(ch.id) || ''}
                            </span>
                            )}
                            <span className="text-12 truncate flex-1" onDoubleClick={() => setNamePrompt({ kind: 'renCh', title: '修改章名', def: ch.title, payload: ch })} title={`双击改章名 · 状态：${ch.status}${ch.wordCount > 0 ? ` · ${ch.wordCount}字` : ''}`}>
                              {ch.title}
                            </span>
                            {/* U2：把宽度还给章名。字数移入章名 tooltip；「＃/删除」收进悬停组，默认不占位。
                                🔴 悬停组必须用普通 span 包裹再 hidden —— Button 基类是 inline-flex，
                                直接给 Button 加 hidden 会被顶掉、永不隐藏（实测章名被挤成「第…」的根因）。
                                「不计入序号」的琥珀＃是持久状态，单独常驻，不受悬停组隐藏影响。 */}
                            {!hideNumbers && ch.excludeFromNumbering && (
                              <Button variant="bare"
                                onClick={e => { e.stopPropagation(); toggleExcludeNumbering(ch) }}
                                className="p-0.5 shrink-0 text-amber transition-colors"
                                title="已设为「不计入序号」（序章 / 番外 / 后记），点击恢复计号"
                              >
                                <Hash size={12} />
                              </Button>
                            )}
                            <span className="hidden group-hover:flex group-focus-within:flex items-center gap-0.5 shrink-0">
                              {!hideNumbers && !ch.excludeFromNumbering && (
                                <Button variant="bare"
                                  onClick={e => { e.stopPropagation(); toggleExcludeNumbering(ch) }}
                                  className="p-0.5 text-ink-500 hover:text-amber transition-colors"
                                  title="设为「不计入序号」：序章 / 番外 / 后记不占正文号"
                                >
                                  <Hash size={12} />
                                </Button>
                              )}
                              <Button variant="icon-danger"
                                title="删除该章节"
                                aria-label="删除该章节"
                                onClick={e => { e.stopPropagation(); removeChapter(ch) }}
                                className="p-0.5">
                                <Trash2 size={12} />
                              </Button>
                            </span>
                        </div>
                      )
                    })}
                    {chs.length === 0 && (
                      <Button variant="bare"
                        onClick={() => setNamePrompt({ kind: 'addCh', title: pieceMode ? '新建小节' : '新建章节', def: pieceMode ? `第${nextChapterNo}节` : `第${nextChapterNo}章`, payload: vol.id })}
                        onDragOver={e => { if (dragKind !== 'ch') return; e.preventDefault(); e.stopPropagation(); setOverKey({ kind: 'vol', id: vol.id, pos: 'after' }) }}
                        onDrop={e => { e.preventDefault(); e.stopPropagation(); handleDrop() }}
                        className={`w-full text-left px-2 py-1.5 text-11 transition-colors ${overKey?.kind === 'vol' && overKey.id === vol.id ? 'text-amber bg-amber/5 ring-1 ring-amber/70' : 'text-ink-500 hover:text-amber'}`}
                        title={pieceMode ? '拖动小节到此可加入本篇' : '拖动章节到此可加入本卷'}
                      >
                        {pieceMode ? '+ 新建第一小节' : '+ 新建第一章'}
                      </Button>
                    )}
                    {chs.length > 0 && visibleChs.length === 0 && (
                      <div className="px-2 py-1 text-11 text-ink-500">
                        {pieceMode ? '本篇' : '本卷'} {chs.length} {unit}在当前窗口外，可点上/下方「显示更多」
                      </div>
                    )}
                  </div>
                )}
              </div>
            )
            }
            if (entry.kind === 'vol') return renderVolumeNode(entry.volume)
            const gOpen = !(collapsedGroups?.has(entry.group.id) ?? false)
            const gChCount = entry.volumes.reduce((sum, v) => sum + (chaptersByVolume.get(v.id)?.length ?? 0), 0)
            const gWords = entry.volumes.reduce((sum, v) => sum + (chaptersByVolume.get(v.id) ?? []).reduce((s, c) => s + c.wordCount, 0), 0)
            const gOver = overKey?.kind === 'group' && overKey.id === entry.group.id
            return (
              <div key={entry.key} className="mb-2">
                <VolumeGroupHeader
                  group={entry.group}
                  volCount={entry.volumes.length}
                  chCount={gChCount}
                  wordCount={gWords}
                  open={gOpen}
                  isOver={gOver}
                  overPos={gOver ? overKey.pos : undefined}
                  dragKind={dragKind}
                  onToggle={() => onToggleGroupCollapsed?.(entry.group.id)}
                  onRename={() => setNamePrompt({ kind: 'renVolGroup', title: '修改卷组名', def: entry.group.title, payload: entry.group })}
                  onAddVolume={() => setNamePrompt({ kind: 'addVolInGroup', title: '新建卷', def: nextVolumeTitle(volumes, false), payload: entry.group.id })}
                  onDissolve={() => onDissolveGroup?.(entry.group)}
                  onDragStart={() => { setDragKind('group'); setDragId(entry.group.id) }}
                  onDragEnd={() => resetDrag()}
                  onDragOver={pos => setOverKey({ kind: 'group', id: entry.group.id, pos })}
                  onDrop={() => handleDrop()}
                />
                {gOpen && (
                  <div className="ml-2.5 pl-1.5 mt-1 border-l border-amber/25">
                    {entry.volumes.length === 0 ? (
                      <div
                        className="px-2 py-1.5 text-11 text-ink-500 border border-dashed border-ink-700/70 rounded-md mb-1"
                        onDragOver={e => {
                          if (dragKind !== 'vol') return
                          e.preventDefault(); e.stopPropagation()
                          setOverKey({ kind: 'group', id: entry.group.id, pos: 'after' })
                        }}
                        onDrop={e => { e.preventDefault(); e.stopPropagation(); handleDrop() }}
                      >
                        空卷组：可拖动分卷到此，或点组头「＋」新建卷
                      </div>
                    ) : entry.volumes.map(renderVolumeNode)}
                  </div>
                )}
              </div>
            )
          })}
          {visibleChapterIds && hiddenAfter > 0 && (
            <Button variant="bare" onClick={() => setWindowExtra(n => n + 1)}
              className="w-full mt-1 px-2 py-1.5 rounded-md text-11 text-ink-500 hover:text-amber transition-colors"
              title={pieceMode ? '展开篇目后同时渲染的行数有上限；点这里向下放出一屏' : '展开卷后同时渲染的行数有上限；点这里向下放出一屏'}>
              下方还有 {hiddenAfter} {unit} · 显示更多
            </Button>
          )}
        </div>
        <PieceProfileDialog
          open={!!profileVol}
          vol={profileVol}
          onClose={() => setProfileVol(null)}
          onSaved={async () => { await onProfileSaved?.() }}
        />
      </div>
  )
}

export default memo(NovelEditorChapterTree)

