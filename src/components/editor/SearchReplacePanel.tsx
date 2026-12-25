/**
 * 搜索替换面板（4.0 · Phase A：选项行 / 自动搜索 / 替换预览；Phase 0 从 EditorModals 抽出）
 *
 * 既有约定（不得回退）：
 *  · 默认「仅搜索」，替换需显式切到「搜索并替换」；
 *  · 搜索语料 = 正文 + 章名，替换只改正文；只命中章名不计可替换数；
 *  · 替换前逐章 createSnapshot（auto）+ patchChapter 部分写（owner 归属）；
 *  · 分批渲染（首次 40 章、每次 +100），替换按完整命中集执行并支持取消。
 *
 * 4.0 新增：
 *  · 选项：区分大小写（默认开 = 旧行为）、全字匹配、正则；默认组合直通 3.9.5 旧入口；
 *  · 输入防抖 220ms 自动搜索；IME 组合期间不搜，选字结束再搜；回车立即搜；
 *  · 替换前预览「将改写 N 章 / 共 M 处」+ 最多 5 条上下文样例；非法正则/非法 $n 引用给出提示；
 *  · 结果与快照绑定（searchedQuery / searchedScope），改输入后的旧结果不允许直接点替换。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import * as db from '@/lib/db'
import { countWords } from '@/lib/editor/textStats'
import { normalizeAiSpans, updateAiSpansOnEdit } from '@/lib/ai/aiOrigin'
import type { Chapter } from '@/lib/types'
import type { OwnedOperation } from '@/lib/storage/ownedOperation'
import {
  MAX_REPLACE_SAMPLES, planReplace, replaceableCount, replaceAllInContent, replaceAllWithQuery,
  replaceTargets, searchChapters, searchChaptersV2, type SearchHit,
} from '@/lib/editor/searchReplace'
import { compileQuery, REGEX_REPLACEMENT_HELP, type SearchQuery } from '@/lib/editor/searchQuery'
import { Search, X } from 'lucide-react'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { saveFailureMessage } from '@/lib/app/saveFailureHint'
import { Button } from '@/components/common/Button'
import { ToolModal } from '@/components/editor/ToolModal'

// ============ 搜索 / 搜索替换（3.6.1 范围；3.6.2 默认仅搜索；4.0 查询选项）============
//
// 3.6.1 起是通用「搜索替换」，进来先选范围：
//   · 本章：只搜 / 改当前这一章，其它章一个字都不动（默认，误点也伤不到全书）；
//   · 全书：搜索全部章，替换前再确认一次并写明会动几章。
// 3.6.2 起在「搜索替换」弹窗里拆成两种模式：**默认仅搜索**（只定位、不改正文），
//   作者确实要批量改写时再切到「搜索并替换」——替换输入与按钮在仅搜索模式下根本不出现。
//
// 🔴 两个口径要分清：
//   · 搜索的语料 = 正文 + 章名（章名便于定位）；
//   · 替换只改**正文** —— 章名不参与替换。只命中章名的条目会标出来，
//     并**不计入**可替换数量，避免「提示替换 3 处、实际只改了 2 处」。
/** 输入防抖时长（毫秒） */
export const SEARCH_DEBOUNCE_MS = 220

/**
 * 命中列表首屏最多渲染多少章。
 *
 * 🔴 为什么要限：`hits` 是**每章一条 + 每章最多 5 段上下文**。一本 300 章的书搜「剑」
 *    命中 300 章就是 300 条卡片、约 1500 个 DOM 节点，一次性挂载会明显掉帧；
 *    三千章的长篇更甚。**替换数量不受影响** —— `replaceTargets(hits)` 用的仍是完整
 *    命中集，这里只限制「渲染多少」。
 */
export const MAX_RENDER_HITS = 40
/** 每次「展开更多」追加多少章（分批，避免一次展开又把列表拉爆） */
export const RENDER_HITS_STEP = 100

/** 输入框右侧清空按钮 */
function ClearInputBtn({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-500 hover:text-ink-200 p-0.5 rounded"
    >
      <X size={12} />
    </button>
  )
}

export function GlobalSearch({ chapters, activeChapter, onOpenChapter, onReplaced, onClose, owner }: {
  chapters: Chapter[]
  /** 当前打开的章。没有打开章时「本章」范围不可选（只能全书） */
  activeChapter?: Chapter | null
  onOpenChapter: (id: string, position?: { offset: number; matchLength?: number }) => void
  onReplaced: (id: string, content: string) => void
  onClose: () => void
  /** 编辑器挂载捕获的存储归属：替换落库不得写进切换后的账号或存储空间 */
  owner: OwnedOperation
}) {
  type Scope = 'chapter' | 'book'
  /** find = 只搜不改；replace = 搜索并批量替换 */
  type Mode = 'find' | 'replace'
  const [mode, setMode] = useState<Mode>('find')
  const [scope, setScope] = useState<Scope>('chapter')
  const [q, setQ] = useState('')
  const [replacement, setReplacement] = useState('')
  /** 选项默认值 = 3.9.5 行为：区分大小写开、全字关、正则关（字面） */
  const [caseSensitive, setCaseSensitive] = useState(true)
  const [wholeWord, setWholeWord] = useState(false)
  const [regexMode, setRegexMode] = useState(false)
  const [hits, setHits] = useState<SearchHit[]>([])
  const [searched, setSearched] = useState(false)
  /** 这批命中对应的查询快照：改输入后旧结果不允许直接替换，避免「新查询 + 旧命中集」错配 */
  const [searchedQuery, setSearchedQuery] = useState<SearchQuery | null>(null)
  const [searchedScope, setSearchedScope] = useState<Scope>('chapter')
  const [queryError, setQueryError] = useState<string | undefined>(undefined)
  /** 中文输入法组合期间暂停自动搜索，选字结束再搜 */
  const [composing, setComposing] = useState(false)
  const [searchNonce, setSearchNonce] = useState(0)
  /** 命中列表当前渲染到第几章（分批展开；重搜 / 换范围时复位） */
  const [visibleCount, setVisibleCount] = useState(MAX_RENDER_HITS)
  const [replacing, setReplacing] = useState<{ done: number; total: number } | null>(null)
  const cancelReplaceRef = useRef(false)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const isReplace = mode === 'replace'

  const clearDebounce = useCallback(() => {
    if (debounceRef.current !== null) {
      clearTimeout(debounceRef.current)
      debounceRef.current = null
    }
  }, [])

  /**
   * 换范围就清空结果。
   * 🔴 必须清：拿「全书」的命中结果去点「替换」，等于绕过了范围选择。
   */
  useEffect(() => { setSearched(false); setHits([]); setVisibleCount(MAX_RENDER_HITS); setSearchedQuery(null); setQueryError(undefined) }, [scope])

  /** 可替换处数（只算正文；章名命中不计） */
  const replaceable = replaceableCount(hits)
  /** 实际渲染的命中（分批；替换不看这个，见 MAX_RENDER_HITS 说明） */
  const visibleHits = hits.slice(0, visibleCount)
  const hiddenCount = hits.length - visibleHits.length

  const performSearch = useCallback(() => {
    const query: SearchQuery = { text: q, literal: !regexMode, caseSensitive, wholeWord }
    if (!query.text || (query.literal && !query.text.trim())) {
      setQueryError(undefined)
      setHits([])
      setSearched(false)
      setSearchedQuery(null)
      setVisibleCount(MAX_RENDER_HITS)
      return
    }
    const compiled = compileQuery(query)
    if (!compiled.valid) {
      setQueryError(compiled.error ?? '查询无效')
      setHits([])
      setSearched(false)
      setSearchedQuery(null)
      setVisibleCount(MAX_RENDER_HITS)
      return
    }
    setQueryError(undefined)
    // 交给纯函数的语料：本章 = 只当前章，全书 = 全部章
    const corpus: Chapter[] = scope === 'chapter' ? (activeChapter ? [activeChapter] : []) : chapters
    const legacy = query.literal && query.caseSensitive && !query.wholeWord
    // 🔴 默认三选项（字面 / 区分大小写 / 非全字）与 3.9.5 完全一致，直通旧入口；其余走 V2 查询内核
    const nextHits = legacy ? searchChapters(corpus, q) : searchChaptersV2(corpus, query)
    setHits(nextHits)
    setSearchedQuery(query)
    setSearchedScope(scope)
    setSearched(true)
    setVisibleCount(MAX_RENDER_HITS)
  }, [q, regexMode, caseSensitive, wholeWord, scope, activeChapter, chapters])

  // 输入 / 选项 / 范围变化后防抖 220ms 自动搜索；IME 组合期间不搜（cleanup 同时清掉旧定时器）
  useEffect(() => {
    if (composing) return
    const query: SearchQuery = { text: q, literal: !regexMode, caseSensitive, wholeWord }
    if (!query.text || (query.literal && !query.text.trim())) {
      setQueryError(undefined)
      setSearched(false)
      setHits([])
      setSearchedQuery(null)
      setVisibleCount(MAX_RENDER_HITS)
      return
    }
    clearDebounce()
    debounceRef.current = setTimeout(() => { performSearch() }, SEARCH_DEBOUNCE_MS)
    return () => clearDebounce()
  }, [q, regexMode, caseSensitive, wholeWord, scope, activeChapter, chapters, composing, searchNonce, performSearch, clearDebounce])

  const doSearch = () => {
    clearDebounce()
    performSearch()
  }

  const onInputOptionHotkey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return
    const key = e.key.toLowerCase()
    if (key === 'c') { e.preventDefault(); setCaseSensitive(v => !v) }
    else if (key === 'w') { e.preventDefault(); setWholeWord(v => !v) }
    else if (key === 'r') { e.preventDefault(); setRegexMode(v => !v) }
  }

  /** 当前结果是否与输入/选项/范围完全一致（不一致时旧结果仍可在 220ms 防抖期内显示，但不允许替换） */
  const resultsFresh = !!searchedQuery
    && searchedQuery.text === q
    && searchedQuery.literal === !regexMode
    && searchedQuery.caseSensitive === caseSensitive
    && searchedQuery.wholeWord === wholeWord
    && searchedScope === scope

  const displayQuery = searchedQuery
    ? (searchedQuery.literal ? searchedQuery.text.trim() : searchedQuery.text)
    : q.trim()
  const resultScopeLabel = searchedScope === 'chapter' ? '本章' : '全书'

  /** 点击命中章或某一段上下文：跳到精确偏移（只有章名命中时退回只开章节） */
  const jumpToHit = (hit: SearchHit, match?: { offset: number; length: number }) => {
    const target = match ?? hit.firstMatch
    onOpenChapter(hit.chapter.id, target ? { offset: target.offset, matchLength: target.length } : undefined)
    onClose()
  }

  const replacePlan = useMemo(() => {
    if (!isReplace || !searched || !searchedQuery || replaceable === 0) return null
    return planReplace(hits, searchedQuery, replacement)
  }, [isReplace, searched, searchedQuery, replaceable, hits, replacement])

  const replaceAll = async () => {
    const query = searchedQuery
    if (!query || replaceable === 0 || replacing || !resultsFresh) return
    const needle = query.literal ? query.text.trim() : query.text
    const runScope = searchedScope
    const runLabel = runScope === 'chapter' ? '本章' : '全书'
    const patternLabel = query.literal ? `「${needle}」` : `正则「${needle}」`
    const legacy = query.literal && query.caseSensitive && !query.wholeWord
    const targets = replaceTargets(hits)
    const chaptersTouched = targets.length
    const ok = await confirmDialog({
      title: runScope === 'chapter' ? '本章替换' : '全书替换',
      message: runScope === 'chapter'
        ? `把本章正文里的${patternLabel}替换为「${replacement || '（空）'}」，共 ${replaceable} 处。替换前会自动留存章节快照，确认执行？`
        : `把全书正文里的${patternLabel}替换为「${replacement || '（空）'}」，共 ${replaceable} 处（${chaptersTouched} 章）。替换前会自动为受影响章节留存快照，确认执行？`,
    })
    if (!ok) return
    cancelReplaceRef.current = false
    setReplacing({ done: 0, total: chaptersTouched })
    const compiled = !legacy ? compileQuery(query) : undefined
    let completed = 0
    let snapFailed = 0
    try {
      for (const hit of targets) {
        if (cancelReplaceRef.current) break
        const oldText = hit.chapter.content || ''
        const next = legacy
          ? replaceAllInContent(oldText, needle, replacement)
          : replaceAllWithQuery(oldText, query, replacement, compiled)
        const nextSpans = updateAiSpansOnEdit(normalizeAiSpans(hit.chapter.aiSpans ?? [], oldText.length), oldText, next)
        try {
          await db.createSnapshot(hit.chapter, 'auto', owner)
        } catch {
          snapFailed++
        }
        // 🔴 只写正文相关字段（字段级 patch），不用 `saveChapter({ ...hit.chapter, ... })`：
        //    chapter 是**搜索那一刻**的快照，整章写回会把作者期间改过的标题/状态覆盖掉，
        //    也会把旧快照的正文盖掉自动保存刚落库的新稿（2026-10-17 全量审计 P2）。
        // 🔴 先落库再回写界面：归属切换或落库失败时不改内存态，避免界面显示已替换而库里没写。
        // 4.0.2：同步落库平移/移除后的 aiSpans，避免刷新后标识错位。
        await db.patchChapter(hit.chapter.id, { content: next, wordCount: countWords(next), aiSpans: nextSpans }, owner)
        onReplaced(hit.chapter.id, next)
        completed++
        setReplacing({ done: completed, total: chaptersTouched })
      }
      const snapNote = snapFailed > 0 ? `；注意：${snapFailed} 章替换前快照未建成` : ''
      if (cancelReplaceRef.current) {
        showToast(`已取消批量替换（已完成 ${completed}/${chaptersTouched} 章${snapFailed > 0 ? snapNote : '，已保留替换前快照'}）`, snapFailed > 0 ? 'error' : 'info')
      } else {
        showToast(`已替换 ${replaceable} 处（${runLabel}${snapNote}）`, snapFailed > 0 ? 'error' : 'success')
      }
    } catch (e) {
      showToast(saveFailureMessage('替换失败：', e), 'error')
    } finally {
      setReplacing(null)
    }
    // 不清结果就是假象：重搜会拿到旧的 props 快照，看起来"还在"。改成清空让作者再搜一次核对。
    setSearched(false)
    setHits([])
    setSearchedQuery(null)
    setVisibleCount(MAX_RENDER_HITS)
  }

  const replaceBtnTitle = !resultsFresh
    ? '输入或选项已变化，等自动搜索完成后再替换'
    : searched && replaceable === 0
      ? '没有可替换的正文命中（只命中章名时不会替换）'
      : undefined

  return (
    <ToolModal title="搜索替换" icon={<Search size={16} />} onClose={onClose} wide>
      {/* 模式 + 范围：默认只搜不改；替换必须显式切换，避免"想查一下"结果误改正文 */}
      <div className="mb-3 rounded-lg border border-ink-700 bg-ink-800/50 p-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-11 text-ink-400">模式</span>
          <Button variant="toggle" size="xs" selected={!isReplace}
            title="只搜索并定位，不改动任何正文" onClick={() => setMode('find')}>
            仅搜索
          </Button>
          <Button variant="toggle" size="xs" selected={isReplace}
            title="搜索并批量替换命中的正文，替换前还会确认一次" onClick={() => setMode('replace')}>
            搜索并替换
          </Button>
          <span className="text-10 text-ink-500">
            {isReplace ? '替换只改正文，章名不动。' : '只搜索并定位，不改动任何正文；需要改写时切到「搜索并替换」。'}
          </span>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-11 text-ink-400">范围</span>
          <Button variant="toggle" size="xs" selected={scope === 'chapter'} disabled={!activeChapter}
            title={activeChapter ? '只处理当前这一章，其它章不动' : '还没有打开章节 —— 先打开一章才能用本章范围'}
            onClick={() => setScope('chapter')}>
            本章{activeChapter ? `（${activeChapter.title}）` : '（未打开章节）'}
          </Button>
          <Button variant="toggle" size="xs" selected={scope === 'book'}
            title={isReplace ? '会改动全书命中的章节，替换前还会再确认一次' : '搜索全书正文与章名，只定位不改动'}
            onClick={() => setScope('book')}>
            全书（{chapters.length} 章）
          </Button>
        </div>
        <div className="mt-1 text-10 text-ink-500 leading-relaxed">
          {scope === 'chapter'
            ? (isReplace
              ? '只搜索并替换当前这一章的正文，其它章节一个字都不会动。'
              : '只搜索当前这一章的正文与章名，其它章节不动。')
            : (isReplace
              ? '搜索全书正文与章名；替换只改正文，章名不动。替换前会再确认一次。'
              : '搜索全书正文与章名，只定位不改动。')}
          {' '}切换范围会清空上一次的结果，需要重新搜索。
        </div>
      </div>

      <div className="flex gap-2 mb-2">
        <div className="relative flex-1">
          <input
            value={q}
            onChange={e => setQ(e.target.value)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => { setComposing(false); setSearchNonce(n => n + 1) }}
            onKeyDown={e => {
              onInputOptionHotkey(e)
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) doSearch()
            }}
            placeholder={scope === 'chapter' ? '在本章正文中搜索…' : '在全书正文与章名中搜索…'}
            className="w-full !py-1.5 !pr-7 text-13"
            autoFocus
          />
          {q && <ClearInputBtn label="清空搜索词" onClick={() => setQ('')} />}
        </div>
        <Button onClick={doSearch} variant="primary" size="md">搜索</Button>
      </div>
      <div className="flex flex-wrap items-center gap-2 mb-2">
        <span className="text-11 text-ink-400">选项</span>
        <Button variant="toggle" size="xs" selected={caseSensitive}
          title="区分字母大小写（Alt+C，默认开，与旧版行为一致）；关闭后 a 与 A 都算命中"
          onClick={() => setCaseSensitive(v => !v)}>
          Aa 区分大小写
        </Button>
        <Button variant="toggle" size="xs" selected={wholeWord}
          title="只命中完整词（Alt+W）：命中首尾相邻字符不能是字母、数字、下划线或汉字（默认关）"
          onClick={() => setWholeWord(v => !v)}>
          ab 全字匹配
        </Button>
        <Button variant="toggle" size="xs" selected={regexMode}
          title={`按正则表达式匹配（Alt+R，自动加全局 g；不区分大小写时加 i；默认关 = 字面匹配）。${REGEX_REPLACEMENT_HELP}`}
          onClick={() => setRegexMode(v => !v)}>
          .* 正则匹配
        </Button>
        <span className="text-10 text-ink-500">
          {regexMode
            ? `正则模式：${REGEX_REPLACEMENT_HELP}；不存在的引用会按字面输出。`
            : '默认 = 旧版字面匹配：区分大小写、不全字（Alt+C/W/R 快捷切换）。'}
        </span>
      </div>
      {queryError && (
        <div role="alert" className="mb-2 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-11 text-danger leading-relaxed">
          {queryError}
        </div>
      )}
      {isReplace && (
        <div className="flex gap-2 items-center mb-2">
          <div className="relative flex-1">
            <input
              value={replacement}
              onChange={e => setReplacement(e.target.value)}
              onKeyDown={onInputOptionHotkey}
              placeholder="替换为…（留空即删除）"
              className="w-full !py-1.5 !pr-7 text-12"
            />
            {replacement && <ClearInputBtn label="清空替换词" onClick={() => setReplacement('')} />}
          </div>
          <Button onClick={replaceAll}
            disabled={!searched || !resultsFresh || replaceable === 0 || !!replacing} variant="secondary" size="md"
            title={replaceBtnTitle}>
            {replacing ? `替换中 ${replacing.done}/${replacing.total}` : `全部替换${searched && replaceable > 0 ? `（${replaceable} 处）` : ''}`}
          </Button>
          {replacing && (
            <Button onClick={() => { cancelReplaceRef.current = true }} variant="secondary" size="sm">
              取消
            </Button>
          )}
        </div>
      )}
      {isReplace && replacePlan && (
        <div className="mb-2 rounded-lg border border-ink-700 bg-ink-800/40 px-3 py-2">
          <div className="text-11 text-ink-300">
            将改写 <b>{replacePlan.chapterCount}</b> 章 / 共 <b>{replacePlan.totalMatches}</b> 处（只改正文，替换前会再确认一次）
          </div>
          {replacePlan.warning && (
            <div className="mt-1 text-11 text-amber leading-relaxed">{replacePlan.warning}</div>
          )}
          {replacePlan.samples.length > 0 && (
            <div className="mt-1.5 space-y-0.5">
              <div className="text-10 text-ink-500">替换样例（最多 {MAX_REPLACE_SAMPLES} 条）：</div>
              {replacePlan.samples.map(s => (
                <div key={s.chapterId} className="text-11 text-ink-400 leading-relaxed flex flex-wrap items-center gap-1">
                  <span className="text-ink-500">{s.chapterTitle}：</span>
                  <span className="rounded bg-danger/10 px-1 text-ink-300">{s.before}</span>
                  <span className="text-amber">→</span>
                  <span className="rounded bg-success/10 px-1 text-ink-100">{s.after}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {searched && (
        hits.length === 0 ? (
          <div className="py-8 text-center text-12 text-ink-500">{resultScopeLabel}未找到「{displayQuery}」</div>
        ) : (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-ink-700/80 bg-ink-850/60 px-3 py-1.5 text-11 text-ink-400">
              <span>{resultScopeLabel}命中 <b className="text-ink-100 tabular-nums">{hits.length}</b> 章</span>
              <span>· 正文可替换 <b className="text-amber tabular-nums">{replaceable}</b> 处</span>
              {hits.length > replaceTargets(hits).length && (
                <span className="text-10 text-ink-500">（含 {hits.length - replaceTargets(hits).length} 章仅章名命中）</span>
              )}
            </div>
            {isReplace && replaceable === 0 && (
              <div className="rounded-lg border border-amber/30 bg-amber/5 px-3 py-2 text-11 text-amber leading-relaxed">
                只命中章名 —— 章名不参与替换，所以「全部替换」不可用。要改章名请回左侧章节列表或本章标题框改。
              </div>
            )}
            {visibleHits.map(hit => (
              <div key={hit.chapter.id} className="bg-ink-800 border border-ink-700 rounded-lg p-3">
                <Button variant="bare" onClick={() => jumpToHit(hit)} className="text-12 font-semibold text-amber hover:underline text-left"
                  title={hit.firstMatch ? '跳转到正文第一处命中并高亮' : '打开该章'}>
                  {hit.chapter.title}（{hit.count > 0 ? `${hit.count} 处` : '仅章名命中'}）→ 点击跳转
                </Button>
                {hit.titleHit && hit.count > 0 && (
                  <span className="ml-2 text-10 text-ink-500">章名也含这个词（不参与替换）</span>
                )}
                {hit.truncated && (
                  <span className="ml-2 text-10 text-amber">命中过多，此处数字为前 {hit.count} 处下限</span>
                )}
                <div className="mt-1.5 space-y-0.5">
                  {hit.contexts.map((c, i) => {
                    const m = hit.matches?.[i]
                    return m ? (
                      <button
                        key={i}
                        type="button"
                        onClick={() => jumpToHit(hit, m)}
                        title="点击跳转到正文这一处命中并高亮"
                        className="block w-full text-left text-11 text-ink-400 hover:text-amber rounded px-1 -mx-1 py-0.5 hover:bg-ink-900/60 transition-colors"
                      >
                        {c}
                      </button>
                    ) : <div key={i} className="text-11 text-ink-400">{c}</div>
                  })}
                </div>
              </div>
            ))}
            {hiddenCount > 0 && (
              <div className="flex items-center justify-between rounded-lg border border-ink-700 bg-ink-800/40 px-3 py-2">
                <span className="text-11 text-ink-400">
                  还有 {hiddenCount} 章命中未展开（只影响显示，「全部替换」仍按完整命中集执行）
                </span>
                <Button variant="secondary" size="sm"
                  onClick={() => setVisibleCount(c => c + RENDER_HITS_STEP)}>
                  再显示 {Math.min(RENDER_HITS_STEP, hiddenCount)} 章
                </Button>
              </div>
            )}
          </div>
        )
      )}
    </ToolModal>
  )
}
