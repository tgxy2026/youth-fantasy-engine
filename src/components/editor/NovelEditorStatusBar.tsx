import { useEffect, useState, type RefObject } from 'react'
import type { EditorSurface } from '@/lib/editor/editorSurface'
import { Activity, AlignCenter, CheckSquare, ChevronDown, Eye, Flame, Gauge, Hash, Headphones, PanelsTopLeft, Save, SlidersHorizontal, Target } from 'lucide-react'
import HelpPopover from '@/components/common/HelpPopover'
import { Button } from '@/components/common/Button'
import { countWords } from '@/lib/editor/textStats'
import { wordCountModeOf } from '@/lib/editor/wordCountMode'
import { TtsPlayerBar, type TtsPlayRequest } from '@/components/editor/TtsPlayerBar'
import type { TtsSegment } from '@/lib/editor/ttsReader'
import {
  CHAPTER_GOAL_PRESETS, MAX_CHAPTER_GOAL, computeGoalProgress, estimateReadingMinutes, normalizeChapterGoal,
} from '@/lib/editor/writingSpeed'
import type { ProseTelemetryResult } from '@/lib/editor/proseTelemetry'

interface Props {
  draftContent: string
  withPunct: boolean
  onToggleWithPunct?: () => void
  todayWords: number
  diskError: string | null
  saving: boolean
  diskPending: boolean
  savedFlash: boolean
  showPageWide: boolean
  pageWide: boolean
  setPageWide: (v: boolean) => void
  typewriter: boolean
  setTypewriter: (v: boolean) => void
  fontSize: number
  changeFontSize: (delta: number) => void
  chapterId: string
  taRef: RefObject<EditorSurface | null>
  /** 3.9.2 状态提升与增强项 */
  ttsOpen: boolean
  setTtsOpen: (v: boolean) => void
  ttsPlayRequest?: TtsPlayRequest | null
  manualScrollPaused?: boolean
  onActiveSegmentChange?: (seg: TtsSegment | null) => void
  ttsAutoNext?: boolean
  onToggleTtsAutoNext?: (v: boolean) => void
  onTtsChapterDone?: () => void
  onTtsManualStop?: () => void
  selectedWords?: number
  chapterGoal: number
  onSetChapterGoal: (v: number) => void
  wordsPerHour: number | null
  sessionNetWords: number
  focusDim: boolean
  setFocusDim: (v: boolean) => void
  telemetry?: ProseTelemetryResult | null
  styleWarnOn: boolean
  setStyleWarnOn: (v: boolean) => void
  onLocateRange?: (start: number, end: number) => void
  /** 4.0.6 · T2.2：「完成本章」收尾清单入口 */
  onOpenFinishCheck?: () => void
}

/** 编辑器底部状态栏：字数/目标进度/选中字数、时速、今日码字、保存状态、听书、遥测、段落聚焦、铺满/限宽、打字机、字号 */
export function NovelEditorStatusBar({
  draftContent, withPunct, onToggleWithPunct, todayWords, diskError, saving, diskPending, savedFlash,
  showPageWide, pageWide, setPageWide, typewriter, setTypewriter, fontSize, changeFontSize,
  chapterId, taRef, ttsOpen, setTtsOpen, ttsPlayRequest, manualScrollPaused, onActiveSegmentChange,
  ttsAutoNext, onToggleTtsAutoNext, onTtsChapterDone, onTtsManualStop,
  selectedWords = 0, chapterGoal, onSetChapterGoal, wordsPerHour, sessionNetWords,
  focusDim, setFocusDim, telemetry, styleWarnOn, setStyleWarnOn, onLocateRange, onOpenFinishCheck,
}: Props) {
  const mode = wordCountModeOf(withPunct)
  const chapterWords = countWords(draftContent, mode)
  const goal = computeGoalProgress(chapterWords, chapterGoal)
  const readMins = estimateReadingMinutes(selectedWords > 0 ? selectedWords : chapterWords)
  const [goalDraft, setGoalDraft] = useState(String(chapterGoal))
  useEffect(() => { setGoalDraft(String(chapterGoal)) }, [chapterGoal])

  return (
    <>
    {ttsOpen && (
      <TtsPlayerBar
        text={draftContent}
        chapterId={chapterId}
        taRef={taRef}
        playRequest={ttsPlayRequest}
        manualScrollPaused={manualScrollPaused}
        onActiveSegmentChange={onActiveSegmentChange}
        autoNext={ttsAutoNext}
        onToggleAutoNext={onToggleTtsAutoNext}
        onChapterDone={onTtsChapterDone}
        onManualStop={onTtsManualStop}
        onClose={() => { onTtsManualStop?.(); setTtsOpen(false) }}
      />
    )}
    <div className="@container/statusbar h-10 shrink-0 border-t border-ink-700/60 bg-ink-900/80 flex items-center gap-1 px-2 text-11 text-ink-400 overflow-x-auto overflow-y-hidden [&>*]:shrink-0 [&>*]:whitespace-nowrap">
      <span className="flex items-center gap-1" title={`本章字数（${withPunct ? '文字＋标点' : '文字'}口径 · 约需阅读 ${readMins} 分钟）`}>
        <Hash size={10} className="hidden @[44rem]/statusbar:inline" />
        {selectedWords > 0 ? (
          <>
            <span className="ws-num text-amber font-medium">已选 {selectedWords}</span>
            <span className="text-ink-500">/</span>
            <span className="ws-num text-ink-200 font-medium">{chapterWords}</span> 字
          </>
        ) : (
          <><span className="ws-num text-ink-200 font-medium">{chapterWords}</span>字</>
        )}
        <button
          type="button"
          onClick={onToggleWithPunct}
          disabled={!onToggleWithPunct}
          title="点击切换字数口径（文字 / 文字＋标点）；与数据看板同步"
          className="px-1 py-0.5 rounded border border-ink-700/75 text-11 text-ink-400 hover:text-amber hover:border-amber/40 transition-colors"
        >
          {withPunct ? '含标点' : '文字'}
        </button>
        <span className="hidden @[64rem]/statusbar:inline text-11 text-ink-500">· 约 {readMins} 分</span>
      </span>

      <HelpPopover
        title="单章目标字数"
        width="18rem"
        side="right"
        pin
        focusOnOpen
        triggerVariant="bare"
        triggerTitle="点击自定义单章目标字数（0–20000，与工作面板同步）"
        triggerClassName={`flex items-center gap-1.5 px-1.5 py-0.5 rounded border transition-colors ${
          goal.reached
            ? 'border-success/40 bg-success/10 text-success'
            : chapterGoal > 0
              ? 'border-ink-700/75 text-ink-300 hover:border-amber/40'
              : 'border-transparent text-ink-500 hover:text-ink-300'
        }`}
        trigger={(
          <>
            <Target size={10} />
            {chapterGoal > 0 ? (
              <span className="flex items-center gap-1 tabular-nums text-11">
                <span>{chapterWords}/{chapterGoal}</span>
                <span className="hidden @[40rem]/statusbar:inline-block w-6 h-1 rounded-full bg-ink-800 overflow-hidden">
                  <span
                    className={`block h-full ${goal.reached ? 'bg-success' : 'bg-amber'}`}
                    style={{ width: `${goal.pct}%` }}
                  />
                </span>
              </span>
            ) : (
              <span className="text-11">目标</span>
            )}
          </>
        )}
      >
        {close => (
          <div className="space-y-2.5 text-11">
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                min={0}
                max={MAX_CHAPTER_GOAL}
                step={500}
                value={goalDraft}
                onChange={e => setGoalDraft(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    const v = normalizeChapterGoal(goalDraft, chapterGoal)
                    onSetChapterGoal(v)
                    setGoalDraft(String(v))
                    close()
                  }
                }}
                aria-label="自定义单章目标字数"
                className="min-w-0 flex-1 rounded border border-ink-700 bg-ink-900 px-2 py-1 text-11 text-ink-100 outline-none focus:border-amber/50"
              />
              <Button
                variant="secondary"
                size="xs"
                onClick={() => {
                  const v = normalizeChapterGoal(goalDraft, chapterGoal)
                  onSetChapterGoal(v)
                  setGoalDraft(String(v))
                  close()
                }}
              >
                应用
              </Button>
            </div>
            <div className="flex flex-wrap gap-1">
              {CHAPTER_GOAL_PRESETS.map(p => (
                <Button
                  key={p}
                  variant="toggle"
                  size="xs"
                  selected={chapterGoal === p}
                  onClick={() => { onSetChapterGoal(p); setGoalDraft(String(p)); close() }}
                >
                  {p === 0 ? '关闭' : `${p} 字`}
                </Button>
              ))}
            </div>
            <p className="text-11 text-ink-500 leading-relaxed">
              与「工作面板 → 写作目标」共享本项目单章目标；当前按状态栏「{withPunct ? '文字+标点' : '文字'}」口径同步计算（0–{MAX_CHAPTER_GOAL}）。
            </p>
          </div>
        )}
      </HelpPopover>

      {wordsPerHour !== null && (
        <span className="flex items-center gap-1 text-11 text-ink-300 tabular-nums"
          title={`最近 10 分钟活跃码字时速（本会话净增 ${sessionNetWords >= 0 ? `+${sessionNetWords}` : sessionNetWords} 字）`}>
          <Gauge size={10} className="text-amber/80" /> {wordsPerHour} 字/时
        </span>
      )}

      <span className="flex items-center gap-1 text-amber/80" title="今日码字量（按增删自动累计，固定「文字」口径 —— 它记的是当天净增量，换口径也无法重算历史）">
        <Flame size={10} />今日<span className="ws-num font-medium">{todayWords}</span>
        <span className="hidden @[44rem]/statusbar:inline">字</span>
        <span className="hidden @[64rem]/statusbar:inline text-11 text-ink-500">(文字)</span>
      </span>
      <span
        className={`flex items-center gap-1 transition-colors ${diskError ? 'text-red-400' : savedFlash ? 'text-success' : ''}`}
        title={diskError ? `尚未写入磁盘：${diskError}` : '自动保存已开启'}
      >
        <Save size={10} />
        <span className="hidden @[38rem]/statusbar:inline">
        {diskError
          ? '未落盘'
          : saving ? '保存中…' : diskPending ? '写入中…' : savedFlash ? '已保存' : '自动保存'}
        </span>
      </span>
      <div className="flex-1 min-w-1" />

      {telemetry && telemetry.totalChars > 0 && (
        <HelpPopover
          title="实时文体遥测（零 AI 消耗）"
          width="22rem"
          triggerVariant="bare"
          triggerClassName="flex items-center gap-1 px-1.5 py-0.5 rounded-md border border-ink-700/75 text-ink-400 hover:text-ink-200 transition-colors whitespace-nowrap text-11"
          trigger={<><Activity size={11} /> 对话 {telemetry.dialogueRatio}%{telemetry.longParagraphs.length > 0 ? <span className="hidden @[46rem]/statusbar:inline"> · 长段 {telemetry.longParagraphs.length}</span> : null}</>}
        >
          {() => (
            <div className="space-y-2.5 text-11">
              <div className="flex items-center justify-between text-ink-300">
                <span>对话占比（按引号估算）：{telemetry.dialogueRatio}%（{telemetry.dialogueChars}/{telemetry.totalChars} 字）</span>
                <span>共 {telemetry.paragraphCount} 段</span>
              </div>
              <div className="flex items-center justify-between border-t border-ink-700/60 pt-2">
                <span className="text-ink-300">正文坏习惯词波浪标</span>
                <Button variant="toggle" size="xs" selected={styleWarnOn} onClick={() => setStyleWarnOn(!styleWarnOn)}>
                  {styleWarnOn ? '已开启' : '已关闭'}
                </Button>
              </div>
              {telemetry.habitHits.length > 0 && (
                <div className="border-t border-ink-700/60 pt-2 space-y-1">
                  <div className="text-11 text-ink-400">坏习惯词 / 省略号命中</div>
                  <div className="flex flex-wrap gap-1">
                    {telemetry.habitHits.slice(0, 8).map(h => (
                      <button
                        key={h.word}
                        type="button"
                        onClick={() => h.ranges[0] && onLocateRange?.(h.ranges[0].start, h.ranges[0].end)}
                        className="px-1.5 py-0.5 rounded border border-amber/30 bg-amber/10 text-11 text-amber hover:bg-amber/20"
                        title="点击跳至第一处"
                      >
                        {h.word} ×{h.count}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {telemetry.longParagraphs.length > 0 && (
                <div className="border-t border-ink-700/60 pt-2 space-y-1">
                  <div className="text-11 text-ink-400">超长段提示（&gt;180 字，点击定位）</div>
                  <div className="max-h-28 overflow-y-auto space-y-1">
                    {telemetry.longParagraphs.slice(0, 8).map(p => (
                      <button
                        key={p.index}
                        type="button"
                        onClick={() => onLocateRange?.(p.start, p.end)}
                        className="w-full text-left px-1.5 py-1 rounded hover:bg-ink-800 text-11 text-ink-300 flex items-center gap-1.5"
                      >
                        <span className="text-amber shrink-0">第{p.index}段({p.length}字)</span>
                        <span className="truncate text-ink-500">{p.preview}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {telemetry.repeatedPhrases.length > 0 && (
                <div className="border-t border-ink-700/60 pt-2">
                  <div className="text-11 text-ink-400 mb-1">高频重复短语（≥5 次）</div>
                  <div className="flex flex-wrap gap-1 text-11 text-ink-300">
                    {telemetry.repeatedPhrases.map(r => (
                      <span key={r.phrase} className="px-1.5 py-0.5 rounded bg-ink-800">{r.phrase} ×{r.count}</span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </HelpPopover>
      )}

      {onOpenFinishCheck && (
        <Button
          variant="bare"
          onClick={onOpenFinishCheck}
          className="flex items-center gap-1 px-1.5 py-0.5 rounded-md border border-amber/35 bg-amber/10 text-amber hover:bg-amber/20 transition-colors whitespace-nowrap"
          title="完成本章：一键核对保存、篇幅、批注、校对与章后整理五项收尾"
        >
          <CheckSquare size={11} /> <span className="hidden @[40rem]/statusbar:inline">完成本章</span><span className="@[40rem]/statusbar:hidden">收尾</span>
        </Button>
      )}
      {/* 窄中栏下将 4 项阅读模式收纳进「体验」弹层，宽中栏（≥54rem）全部平铺展开 */}
      <span className="@[54rem]/statusbar:hidden">
        <HelpPopover
          title="码字体验与模式"
          width="17rem"
          pin
          focusOnOpen
          triggerVariant="bare"
          triggerTitle="听书校对 / 段落聚焦 / 铺满或限宽 / 打字机模式"
          triggerClassName={`flex items-center gap-1 px-1.5 py-0.5 rounded-md border transition-colors whitespace-nowrap text-11 ${
            ttsOpen || focusDim || typewriter || (showPageWide && !pageWide)
              ? 'bg-amber/15 text-amber border-amber/35'
              : 'text-ink-400 border-ink-700/75 hover:text-ink-200'
          }`}
          trigger={<><SlidersHorizontal size={11} /> 模式 <ChevronDown size={10} /></>}
        >
          {close => (
            <div className="space-y-1.5 text-11">
              <button
                type="button"
                aria-pressed={ttsOpen}
                onClick={() => { const next = !ttsOpen; setTtsOpen(next); if (next) close() }}
                className={`w-full flex items-center justify-between px-2 py-1.5 rounded-md border transition-colors ${
                  ttsOpen ? 'bg-amber/15 text-amber border-amber/30' : 'border-ink-700/70 text-ink-200 hover:bg-ink-800'
                }`}
              >
                <span className="flex items-center gap-1.5"><Headphones size={12} /> 听书校对</span>
                <span className="text-ink-500">{ttsOpen ? '开启' : '关闭'}</span>
              </button>
              <button
                type="button"
                aria-pressed={focusDim}
                onClick={() => setFocusDim(!focusDim)}
                className={`w-full flex items-center justify-between px-2 py-1.5 rounded-md border transition-colors ${
                  focusDim ? 'bg-amber/15 text-amber border-amber/30' : 'border-ink-700/70 text-ink-200 hover:bg-ink-800'
                }`}
              >
                <span className="flex items-center gap-1.5"><Eye size={12} /> 段落聚焦</span>
                <span className="text-ink-500">{focusDim ? '开启' : '关闭'}</span>
              </button>
              {showPageWide && (
                <button
                  type="button"
                  onClick={() => { const v = !pageWide; setPageWide(v); try { localStorage.setItem('novel-page-wide', v ? '1' : '0') } catch { /* ignore */ } }}
                  className={`w-full flex items-center justify-between px-2 py-1.5 rounded-md border transition-colors ${
                    pageWide ? 'bg-amber/15 text-amber border-amber/30' : 'border-ink-700/70 text-ink-200 hover:bg-ink-800'
                  }`}
                >
                  <span className="flex items-center gap-1.5"><PanelsTopLeft size={12} /> 正文页宽</span>
                  <span className="text-ink-500">{pageWide ? '铺满' : '限宽'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => { const v = !typewriter; setTypewriter(v); try { localStorage.setItem('novel-typewriter', v ? '1' : '0') } catch { /* ignore */ } }}
                className={`w-full flex items-center justify-between px-2 py-1.5 rounded-md border transition-colors ${
                  typewriter ? 'bg-amber/15 text-amber border-amber/30' : 'border-ink-700/70 text-ink-200 hover:bg-ink-800'
                }`}
              >
                <span className="flex items-center gap-1.5"><AlignCenter size={12} /> 打字机居中</span>
                <span className="text-ink-500">{typewriter ? '开启' : '关闭'}</span>
              </button>
            </div>
          )}
        </HelpPopover>
      </span>
      <span className="hidden @[54rem]/statusbar:flex items-center gap-1">
      <Button variant="bare" aria-pressed={ttsOpen}
        onClick={() => setTtsOpen(!ttsOpen)}
        className={`flex items-center gap-1 px-1.5 py-0.5 rounded-md border transition-colors whitespace-nowrap
          ${ttsOpen ? 'bg-amber/15 text-amber border-amber/30' : 'text-ink-400 border-ink-700/75 hover:text-ink-200'}`}
        title="听书校对：用本机系统语音离线朗读本章，支持朗读段高亮与居中跟随">
        <Headphones size={11} /> 听书
      </Button>
      <Button variant="bare" aria-pressed={focusDim}
        onClick={() => setFocusDim(!focusDim)}
        className={`flex items-center gap-1 px-1.5 py-0.5 rounded-md border transition-colors whitespace-nowrap
          ${focusDim ? 'bg-amber/15 text-amber border-amber/30' : 'text-ink-400 border-ink-700/75 hover:text-ink-200'}`}
        title="段落聚焦：仅高亮当前光标所在自然段，淡化其余段落（只改明暗，不居中）">
        <Eye size={11} /> <span className="hidden @[62rem]/statusbar:inline">段落</span>聚焦
      </Button>
      {showPageWide && (
        <Button variant="bare"
          onClick={() => { const v = !pageWide; setPageWide(v); try { localStorage.setItem('novel-page-wide', v ? '1' : '0') } catch { /* ignore */ } }}
          className={`flex items-center gap-1 px-1.5 py-0.5 rounded-md border transition-colors whitespace-nowrap
            ${pageWide ? 'bg-amber/15 text-amber border-amber/30' : 'text-ink-400 border-ink-700/75 hover:text-ink-200'}`}
          title={pageWide ? '当前：码字区铺满窗口（点击改为限宽阅读）' : '当前：限宽阅读（点击改为铺满窗口）'}
        >
          <PanelsTopLeft size={11} /> {pageWide ? '铺满' : '限宽'}
        </Button>
      )}
      <Button variant="bare"
        onClick={() => { const v = !typewriter; setTypewriter(v); try { localStorage.setItem('novel-typewriter', v ? '1' : '0') } catch { /* ignore */ } }}
        className={`flex items-center gap-1 px-1.5 py-0.5 rounded-md border transition-colors whitespace-nowrap
          ${typewriter ? 'bg-amber/15 text-amber border-amber/30' : 'text-ink-400 border-ink-700/75 hover:text-ink-200'}`}
        title="打字机模式：输入行自动保持在屏幕中部（只改滚动，不改明暗）"
      >
        <AlignCenter size={11} /> 打字机
      </Button>
      </span>
      <div className="flex items-center gap-0.5 px-1 py-0.5 rounded-md border border-ink-700/75 bg-ink-800/70 ws-control">
        <Button variant="bare"
          onClick={() => changeFontSize(-1)}
          className="w-4 flex items-center justify-center rounded text-ink-400 hover:text-amber transition-colors"
          title="减小字号">
          −
        </Button>
        <span className="w-5 text-center text-ink-300 tabular-nums text-11">{fontSize}</span>
        <Button variant="bare"
          onClick={() => changeFontSize(1)}
          className="w-4 flex items-center justify-center rounded text-ink-400 hover:text-amber transition-colors"
          title="增大字号">
          +
        </Button>
      </div>
      <HelpPopover title="状态栏 · 码字体验设置" width="23rem" size={12} className="shrink-0">
        {'左侧显示实时字数、单章目标进度、10 分钟码字时速、今日净增与落盘状态。\n右侧提供零 AI 文体遥测（对话占比/超长段/坏习惯词）、听书校对（朗读段高亮居中跟随）、段落聚焦（仅当前自然段全亮，不居中）、铺满/限宽、打字机模式（输入行保持居中，不改明暗）与字号调节。'}
      </HelpPopover>
    </div>
    </>
  )
}
