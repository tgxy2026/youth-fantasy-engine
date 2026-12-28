/**
 * 正文编辑器 · **引用名内联高亮与 Worker 扫描桥接**（CM6 单核升级）。
 *
 * 【职责】可用引用名的装载 → 120ms 防抖镜像 → `computeWorker` 异步区间扫描
 *   → 产出 `refRanges` 与命中集合 `referenced`，直接驱动 CodeMirror 6 视口装饰器。
 *
 * 🔴 约束：
 *   · 扫描通过 `runComputeTask('editor:scanRefs', ...)` 下沉 Worker（失败透明回退主线程），
 *     带递增请求序号防止慢请求覆盖新章节结果；
 *   · 切章同帧清空旧区间并更新 `deferredContent`，绝不把上一章高亮画进新章。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as db from '@/lib/db'
import { TABS } from '@/lib/schema'
import { readAliases } from '@/lib/settings/aliases'
import { resolveRowTitle } from '@/lib/settings/rowTitle'
import { type RefName } from '@/components/editor/novelEditorHelpers'
import { refToneForTab, type TextDecorationRange } from '@/lib/editor/decorations'
import { runComputeTask } from '@/lib/workers/computeBridge'
import { usePersistedBool, usePersistedEnum } from '@/lib/settings/uiPrefs'
import { onDbChange } from '@/lib/db/changeBus'

export const REF_HIGHLIGHT_PREFS_EVENT = 'yfe:ref-highlight-prefs'
const REF_COLOR_MODES = ['off', 'category'] as const
export type RefColorMode = (typeof REF_COLOR_MODES)[number]

type HighlightArgs = {
  /** 当前章正文 */
  draftContent: string
}

export function useNovelEditorHighlight({ draftContent }: HighlightArgs) {
  const [showRefs, setShowRefs] = usePersistedBool('editor-show-reference-sidebar', false)
  const [highlightOn, setHighlightOn] = usePersistedBool('editor-reference-highlight', false)
  const [caseSensitive] = usePersistedBool('editor-ref-case-sensitive', false)
  const [colorMode] = usePersistedEnum<RefColorMode>('editor-ref-color-mode', REF_COLOR_MODES, 'off')
  const [ignoreList, setIgnoreList] = useState<string[]>([])
  const [customColors, setCustomColors] = useState<Record<string, string>>({})
  const [refNames, setRefNames] = useState<RefName[]>([])
  const projectId = db.getCurrentProjectId()

  const loadHighlightPrefs = useCallback(async () => {
    const [ig, colors] = await Promise.all([
      db.getSetting<string[]>('refHighlightIgnoreList', []).catch(() => [] as string[]),
      db.getSetting<Record<string, string>>('refHighlightColors', {}).catch(() => ({} as Record<string, string>)),
    ])
    setIgnoreList(Array.isArray(ig) ? ig.filter(x => typeof x === 'string') : [])
    setCustomColors(colors && typeof colors === 'object' && !Array.isArray(colors) ? colors : {})
  }, [])

  useEffect(() => {
    void loadHighlightPrefs()
    const onPrefs = () => { void loadHighlightPrefs() }
    window.addEventListener(REF_HIGHLIGHT_PREFS_EVENT, onPrefs)
    return () => window.removeEventListener(REF_HIGHLIGHT_PREFS_EVENT, onPrefs)
  }, [projectId, loadHighlightPrefs])

  const scanActive = highlightOn || showRefs
  const [deferredContent, setDeferredContent] = useState<string>('')
  useEffect(() => {
    if (!scanActive) return
    const t = setTimeout(() => setDeferredContent(draftContent), 120)
    return () => clearTimeout(t)
  }, [draftContent, scanActive])

  const loadRefNames = useCallback(async (): Promise<RefName[]> => {
    const names: RefName[] = []
    const projectId = db.getCurrentProjectId()
    for (const tabId of ['char-main', 'char-secondary', 'char-npc']) {
      const recs = await db.getCardRecords(tabId)
      for (const r of recs) {
        if (r.name && r.name.trim()) {
          const nm = r.name.trim()
          const ref = { kind: 'card' as const, projectId, tabId, id: r.id }
          names.push({ name: nm, type: 'character', tabId, ref })
          for (const a of readAliases(tabId, r.data)) {
            if (a !== nm) names.push({ name: a, type: 'character', tabId, ref, aliasOf: nm })
          }
        }
      }
    }
    for (const tab of TABS.filter(t => t.group === '世界构建' && t.type === 'table' && t.displayCol)) {
      const recs = await db.getTableRows(tab.id)
      for (const r of recs) {
        const v = resolveRowTitle(tab, r.data)
        if (v) {
          const nm = v
          const ref = { kind: 'row' as const, projectId, tabId: tab.id, id: r.id }
          names.push({ name: nm, type: 'setting', tabId: tab.id, ref })
          for (const a of readAliases(tab.id, r.data)) {
            if (a !== nm) names.push({ name: a, type: 'setting', tabId: tab.id, ref, aliasOf: nm })
          }
        }
      }
    }
    return names
  }, [])

  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const run = () => {
      void loadRefNames().then(list => { if (!cancelled) setRefNames(list) }).catch(() => undefined)
    }
    run()
    const refTabs = new Set<string>(['char-main', 'char-secondary', 'char-npc', ...TABS.filter(t => t.group === '世界构建' && t.type === 'table' && t.displayCol).map(t => t.id)])
    const off = onDbChange(fact => {
      if (fact.kind !== 'card' && fact.kind !== 'row') return
      if (!refTabs.has(fact.tabId)) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(run, 300)
    })
    const onManualRefresh = () => { run() }
    window.addEventListener('yfe:refs-changed', onManualRefresh)
    return () => {
      cancelled = true; off()
      window.removeEventListener('yfe:refs-changed', onManualRefresh)
      if (timer) clearTimeout(timer)
    }
  }, [loadRefNames])

  // Worker 异步扫描引用名区间（带序号防乱序，切章立即重置）
  const [scanState, setScanState] = useState<{ ranges: TextDecorationRange[]; hits: Set<string> }>({
    ranges: [], hits: new Set(),
  })
  const scanSeqRef = useRef(0)
  const refNameStrings = useMemo(() => refNames.map(r => r.name), [refNames])
  const toneByName = useMemo(() => {
    if (colorMode === 'off' && Object.keys(customColors).length === 0) return undefined
    const map: Record<string, string> = {}
    for (const r of refNames) {
      const custom = customColors[r.name]
      if (custom) map[r.name] = custom
      else if (colorMode === 'category') map[r.name] = refToneForTab(r.type, r.tabId)
    }
    return map
  }, [refNames, colorMode, customColors])

  useEffect(() => {
    if (!scanActive) {
      scanSeqRef.current++
      setScanState({ ranges: [], hits: new Set() })
      return
    }
    const seq = ++scanSeqRef.current
    void runComputeTask('editor:scanRefs', {
      text: deferredContent,
      names: refNameStrings,
      ...(ignoreList.length ? { ignore: ignoreList } : {}),
      ...(caseSensitive ? { caseSensitive: true } : {}),
      ...(toneByName ? { toneByName } : {}),
    })
      .then(res => {
        if (seq !== scanSeqRef.current) return
        setScanState({ ranges: res.ranges, hits: new Set(res.hits) })
      })
      .catch(() => {
        if (seq !== scanSeqRef.current) return
        setScanState({ ranges: [], hits: new Set() })
      })
  }, [scanActive, deferredContent, refNameStrings, ignoreList, caseSensitive, toneByName])

  const resetRefScan = useCallback((text: string) => {
    scanSeqRef.current++
    setDeferredContent(text)
    setScanState({ ranges: [], hits: new Set() })
  }, [])

  // 在 120ms 防抖窗口内过滤掉因打字偏移不再对齐原文的旧区间，消除闪烁（剥离 \0tone 后缀比对）
  const refRanges = useMemo(() => {
    if (!highlightOn) return []
    return scanState.ranges.filter(r => {
      if (!r.meta) return true
      const sep = r.meta.indexOf('\u0000')
      const word = sep >= 0 ? r.meta.slice(0, sep) : r.meta
      return draftContent.slice(r.start, r.end) === word
    })
  }, [highlightOn, scanState.ranges, draftContent])

  const referenced = useMemo(
    () => refNames.filter(r => scanState.hits.has(r.name)),
    [refNames, scanState.hits],
  )

  return {
    showRefs, setShowRefs, highlightOn, setHighlightOn,
    setDeferredContent: resetRefScan,
    refRanges, referenced, refNames,
  }
}
