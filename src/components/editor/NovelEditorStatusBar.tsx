import { useState, type RefObject } from 'react'
import { AlignCenter, Flame, Hash, Headphones, PanelsTopLeft, Save } from 'lucide-react'
import HelpPopover from '@/components/common/HelpPopover'
import { Button } from '@/components/common/Button'
import { countWords } from '@/lib/editor/textStats'
import { wordCountModeOf } from '@/lib/editor/wordCountMode'
import { TtsPlayerBar } from '@/components/editor/TtsPlayerBar'

interface Props {
  draftContent: string
  withPunct: boolean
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
  taRef: RefObject<HTMLTextAreaElement | null>
}

/** 编辑器底部状态栏：字数、今日码字、保存状态、听书、铺满/限宽、打字机模式、字号 */
export function NovelEditorStatusBar({
  draftContent, withPunct, todayWords, diskError, saving, diskPending, savedFlash,
  showPageWide, pageWide, setPageWide, typewriter, setTypewriter, fontSize, changeFontSize,
  chapterId, taRef,
}: Props) {
  const [ttsOpen, setTtsOpen] = useState(false)
  return (
    <>
    {ttsOpen && <TtsPlayerBar text={draftContent} chapterId={chapterId} taRef={taRef} onClose={() => setTtsOpen(false)} />}
    <div className="h-10 shrink-0 border-t border-ink-700/60 bg-ink-900/80 flex items-center gap-3 px-4 text-11 text-ink-400 overflow-x-auto overflow-y-hidden [&>*]:shrink-0 [&>*]:whitespace-nowrap">
      <span className="flex items-center gap-1" title={`本章字数（${withPunct ? '文字＋标点' : '文字'}口径 · 可在写作面板的「字数口径」里切换）`}>
        <Hash size={10} /><span className="ws-num text-ink-200 font-medium">{countWords(draftContent, wordCountModeOf(withPunct))}</span> 字
      </span>
      <span className="flex items-center gap-1 text-amber/80" title="今日码字量（按增删自动累计，固定「文字」口径 —— 它记的是当天净增量，换口径也无法重算历史）">
        <Flame size={10} />今日 <span className="ws-num font-medium">{todayWords}</span> 字
      </span>
      <span
        className={`flex items-center gap-1 transition-colors ${diskError ? 'text-red-400' : savedFlash ? 'text-success' : ''}`}
        title={diskError ? `尚未写入磁盘：${diskError}` : undefined}
      >
        <Save size={10} />
        {diskError
          ? '未写入磁盘'
          : saving ? '保存中…' : diskPending ? '正在写入…' : savedFlash ? '已保存' : '自动保存已开启'}
      </span>
      <div className="flex-1" />
      <Button variant="bare" aria-pressed={ttsOpen}
        onClick={() => setTtsOpen(value => !value)}
        className={`flex items-center gap-1 px-2 py-0.5 rounded-md border transition-colors whitespace-nowrap
          ${ttsOpen ? 'bg-amber/15 text-amber border-amber/30' : 'text-ink-400 border-ink-700/75 hover:text-ink-200'}`}
        title="听书校对：用本机系统语音离线朗读本章，可暂停 / 倍速 / 从光标起读（不占流量，正文不上传）">
        <Headphones size={11} /> 听书
      </Button>
      {showPageWide && (
        <Button variant="bare"
          onClick={() => { const v = !pageWide; setPageWide(v); localStorage.setItem('novel-page-wide', v ? '1' : '0') }}
          className={`flex items-center gap-1 px-2 py-0.5 rounded-md border transition-colors whitespace-nowrap
            ${pageWide ? 'bg-amber/15 text-amber border-amber/30' : 'text-ink-400 border-ink-700/75 hover:text-ink-200'}`}
          title={pageWide ? '当前：码字区铺满窗口（点击改为限宽阅读）' : '当前：限宽阅读（点击改为铺满窗口）'}
        >
          <PanelsTopLeft size={11} /> {pageWide ? '铺满' : '限宽'}
        </Button>
      )}
      <Button variant="bare"
        onClick={() => { const v = !typewriter; setTypewriter(v); localStorage.setItem('novel-typewriter', v ? '1' : '0') }}
        className={`flex items-center gap-1 px-2 py-0.5 rounded-md border transition-colors whitespace-nowrap
          ${typewriter ? 'bg-amber/15 text-amber border-amber/30' : 'text-ink-400 border-ink-700/75 hover:text-ink-200'}`}
        title="打字机模式：输入行自动保持在屏幕中部"
      >
        <AlignCenter size={11} /> 打字机
      </Button>
      <div className="flex items-center gap-0.5 px-1 py-0.5 rounded-md border border-ink-700/75 bg-ink-800/70 ws-control">
        <Button variant="bare"
          onClick={() => changeFontSize(-1)}
          className="w-5 flex items-center justify-center rounded text-ink-400 hover:text-amber transition-colors"
          title="减小字号">
          −
        </Button>
        <span className="w-6 text-center text-ink-300 tabular-nums text-11">{fontSize}</span>
        <Button variant="bare"
          onClick={() => changeFontSize(1)}
          className="w-5 flex items-center justify-center rounded text-ink-400 hover:text-amber transition-colors"
          title="增大字号">
          +
        </Button>
      </div>
      <HelpPopover title="状态栏 · 码字体验设置" width="23rem" size={12} className="shrink-0">
        {'左侧三项是实时状态：\n· 字数：本章当前字数（所有语言文字的字母、数字逐字符计）；跟随「字数口径」设置 —— 默认「文字」，可在写作面板切到「文字＋标点」（含所有标点符号）；\n· 今日 xx 字：今天的净产出，按增删自动累计（固定「文字」口径，历史增量无法换口径重算），写作面板的码字日历用的就是它；\n· 自动保存已开启：停止输入 2 秒自动保存，也可 Ctrl+S 立即保存。\n\n右侧四项是可调设置（本机记忆，换章不重置）：\n· 听书：用本机系统语音离线朗读本章，可暂停 / 倍速 / 选音色 / 从光标起读，正文不上传；\n· 铺满 / 限宽：铺满 = 码字区宽度跟随窗口铺满；限宽 = 回到舒适阅读宽度居中显示；\n· 打字机：开启后当前输入行始终保持在屏幕中部，眼睛不用一直往下追；\n· 字号 −/＋：正文字号 14–28px。'}
      </HelpPopover>
    </div>
    </>
  )
}
