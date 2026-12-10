/**
 * 正文编辑器 · **引用名内联高亮**（从 `useNovelEditorModel.ts` 拆出来的，2026-09-19 D4-2）。
 *
 * 【职责】可用引用名的装载 → 120ms 防抖镜像 → 一次扫描同时产出「叠层 HTML」与「命中集合」
 *   → 叠层与 textarea 的滚动对齐（rAF 合并 + 尺寸变化 + 卸载清帧）。
 *
 * 🔴 三条不能丢的约束：
 *   · 叠层只走 `scanRefHighlight`（盒模型与 textarea 逐项一致的前提）；
 *   · 镜像值 120ms 防抖 —— 逐键全量重算长文会直接卡输入；
 *   · ⚠️ 叠层是 `dangerouslySetInnerHTML` 整块重建的，DOM 一换 scrollTop 就被重置为 0，
 *     凡是会让叠层重排/重建的因素（HTML / 切章 / 字号 / 页宽 / 专注 / 检索栏）都要在绘制前回填。
 *     （原实现把「ghost 叠层回填」也塞在同一 effect 里，拆出后归 `useNovelEditorGhost` 自己管 ——
 *      两者回填的都是同一来源 `textarea.scrollTop`，拆分不改变结果。）
 */
import { useCallback, useEffect, useMemo, useRef, useState, useLayoutEffect, type RefObject } from 'react'
import * as db from '@/lib/db'
import { TABS } from '@/lib/schema'
import { readAliases } from '@/lib/settings/aliases'
import { resolveRowTitle } from '@/lib/settings/rowTitle'
import { isRefHighlightTooLong, scanRefHighlight, type RefName } from '@/components/editor/novelEditorHelpers'
import { usePersistedBool } from '@/lib/settings/uiPrefs'
import { onDbChange } from '@/lib/db/changeBus'

type HighlightArgs = {
  /** 当前章正文（由调用方做 120ms 防抖镜像，见下方 deferredContent） */
  draftContent: string
  activeId: string | null
  fontSize: number
  pageWide: boolean
  focusMode: boolean
  showSearch: boolean
  /** 正文 textarea（滚动锚点） */
  taRef: RefObject<HTMLTextAreaElement | null>
  /** 伴写 ghost 叠层（与高亮层同层，必须同步滚动） */
  ghostRef: RefObject<HTMLDivElement | null>
  /** 编辑区滚动容器（ResizeObserver 观察对象） */
  scrollRef: RefObject<HTMLDivElement | null>
}

export function useNovelEditorHighlight({
  draftContent, activeId, fontSize, pageWide, focusMode, showSearch, taRef, ghostRef, scrollRef,
}: HighlightArgs) {
  // v1.3 编辑器体验：本章引用侧栏 + 内联高亮
  const [showRefs, setShowRefs] = usePersistedBool('editor-show-reference-sidebar', false)
  // 2.2.0：引用名内联高亮改为**默认关闭**（长章节全量着色太吵视线，需要时手动开）
  const [highlightOn, setHighlightOn] = usePersistedBool('editor-reference-highlight', false)
  const [refNames, setRefNames] = useState<RefName[]>([])
  const highlightRef = useRef<HTMLDivElement>(null)

  const scanActive = highlightOn || showRefs
  // 高亮叠层/引用命中等重计算与正文输入解耦：用 120ms 防抖的镜像值；未开启高亮且未打开引用侧栏时不运行扫描
  const [deferredContent, setDeferredContent] = useState<string>('')
  useEffect(() => {
    if (!scanActive) return
    const t = setTimeout(() => setDeferredContent(draftContent), 120)
    return () => clearTimeout(t)
  }, [draftContent, scanActive])

  /**
   * 3.7.0 · W8·F2：引用名清单**可重载**（原先挂载时加载一次，写作途中新增的设定/别称
   * 既不参与高亮，也不出现在「正文引用」侧栏 —— 作者必须重进编辑器才看得到）。
   */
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
    // 世界构建组下的全部设定表（国家/地理/种族/物品/历史/术语…）均以统一取名口径参与高亮
    for (const tab of TABS.filter(t => t.group === '世界构建' && t.type === 'table' && t.displayCol)) {
      const recs = await db.getTableRows(tab.id)
      for (const r of recs) {
        // 3.7.6：名字写在自定义字段 / 内置名称列留空时也能命中（原来只认 displayCol）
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

  /** 挂载加载 + 数据变更后 300ms 防抖重载（批量导入不会逐条重扫） */
  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const run = () => {
      void loadRefNames().then(list => { if (!cancelled) setRefNames(list) }).catch(() => undefined)
    }
    run()
    // 只对参与引用的页签重载（角色卡 + 世界构建表）：细纲/其它表的保存不该触发全量重扫
    const refTabs = new Set<string>(['char-main', 'char-secondary', 'char-npc', ...TABS.filter(t => t.group === '世界构建' && t.type === 'table' && t.displayCol).map(t => t.id)])
    const off = onDbChange(fact => {
      if (fact.kind !== 'card' && fact.kind !== 'row') return
      if (!refTabs.has(fact.tabId)) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(run, 300)
    })
    return () => { cancelled = true; off(); if (timer) clearTimeout(timer) }
  }, [loadRefNames])

  /**
   * 高亮扫描：一次联动同时产出「叠层 HTML」与「命中集合」，基于 120ms 防抖镜像避免逐键重算。
   * （旧实现这里先 filter/include 全扫一遍、再拼 HTML 又扫一遍，长章节卡顿的根因）
   */
  const refScan = useMemo(
    () => (scanActive ? scanRefHighlight(deferredContent, refNames.map(r => r.name)) : { html: '', hits: new Set<string>() }),
    [scanActive, deferredContent, refNames]
  )
  const highlightHTML = refScan.html
  /** 开着高亮/引用侧栏但正文超过扫描上限：界面需要说明「不是坏了」（见 novelEditorHelpers 阈值） */
  const highlightDegraded = scanActive && isRefHighlightTooLong(deferredContent)
  /** 当前章节正文里命中的引用名（用于侧栏）——直接取扫描结果，不再做第二次全文 includes */
  const referenced = useMemo(
    () => refNames.filter(r => refScan.hits.has(r.name)),
    [refNames, refScan]
  )

  /** 高亮叠层 / 伴写 ghost 叠层跟随 textarea 滚动（三者必须同滚动位置，否则文字与正文错位） */
  /**
   * 只读三个 ref 与常量 ⇒ 依赖为空也不会陈旧；改 useCallback 是为了能如实列进下面两个
   * effect 的依赖数组（拆分前它们是本地 useRef、规则能自动认定稳定，故无需显式声明）。
   */
  const syncHighlightScroll = useCallback(() => {
    if (!taRef.current) return
    const top = taRef.current.scrollTop
    if (highlightRef.current) highlightRef.current.scrollTop = top
    if (ghostRef.current) ghostRef.current.scrollTop = top
  }, [ghostRef, taRef])
  /** scroll 事件频率极高：用 rAF 合并同帧的多次同步，避免滚动时每个像素都写一次布局 */
  const scrollSyncRafRef = useRef(0)
  const scheduleHighlightSync = () => {
    if (scrollSyncRafRef.current) return
    scrollSyncRafRef.current = requestAnimationFrame(() => {
      scrollSyncRafRef.current = 0
      syncHighlightScroll()
    })
  }
  /**
   * ⚠️ 关键修复（2.0.1）：叠层是 dangerouslySetInnerHTML 整块重建的，DOM 一换 scrollTop 就被浏览器
   * 重置为 0，而 textarea 停在原位 → 画面与稿件错位，滚到中后段时可视区一片空白（老大反馈的
   * 「上下滑动查看时经常不显示文本」）。凡是会让叠层重排/重建的因素都要在绘制前回填一次。
   */

  /**
   * ⚠️ 关键修复（2.0.1）：叠层是 dangerouslySetInnerHTML 整块重建的，DOM 一换 scrollTop 就被浏览器
   * 重置为 0，而 textarea 停在原位 → 画面与稿件错位，滚到中后段时可视区一片空白（老大反馈的
   * 「上下滑动查看时经常不显示文本」）。凡是会让叠层重排/重建的因素都要在绘制前回填一次。
   *
   * （D4-2 拆出：原 deps 里还有 `ghost`，已移交 `useNovelEditorGhost` 自己的 layout effect。）
   */
  useLayoutEffect(() => {
    syncHighlightScroll()
    // 🔴 必须含 highlightOn：高亮层是**条件渲染**（`{highlightOn && …}`），从关到开时它才新挂载，
    //    而新 DOM 的 scrollTop 恒为 0。少了这个依赖，effect 不重跑 → 叠层停在顶部、与正文错位
    //    （正文滚在中后段时可视区一片空白，正是 2.0.1 修过的那个"上下滑动不显示文本"）。
  }, [highlightHTML, activeId, fontSize, pageWide, focusMode, showSearch, highlightOn, syncHighlightScroll])

  /** 编辑区尺寸变化（窗口缩放、检索栏开合）时同样需要对齐叠层 */
  useEffect(() => {
    const el = scrollRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => syncHighlightScroll())
    ro.observe(el)
    return () => ro.disconnect()
  }, [scrollRef, syncHighlightScroll])

  /** 卸载时清理尚未执行的同步帧，避免在已卸载的 ref 上写值 */
  useEffect(() => () => {
    if (scrollSyncRafRef.current) cancelAnimationFrame(scrollSyncRafRef.current)
  }, [])

  return {
    showRefs, setShowRefs, highlightOn, setHighlightOn, highlightRef, setDeferredContent,
    highlightHTML, highlightDegraded, referenced, syncHighlightScroll, scheduleHighlightSync, refNames,
  }
}
