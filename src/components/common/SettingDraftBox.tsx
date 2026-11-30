/**
 * 「设定草稿箱」——表单页 / 卡片页共用的**同一块 UI**（3.8.1 推广自世界设定页签）。
 *
 * ## 为什么抽成一个组件
 * 3.8.1 之前，这块 UI 只长在 `WorldSetSheet`（世界设定 / 力量体系）里；本版把它推广到
 * 「作品信息」「全书总纲」「分卷大纲」「章节细纲」四个页签。四处各抄一遍 40 行 JSX 的结果
 * 一定是**慢慢长歪**（某个页签改了文案、某个页签忘了「不发给 AI」的角标）——
 * 所以这里只保留一份结构，各调用方只传「自己的文案 + 值 + 变更回调」。
 *
 * ## 三条口径（改这块时别破坏）
 *  ① **明示「不发给 AI」**：角标与帮助气泡都必须写清；草稿的存储键以 `__` 开头，
 *     由 `isInternalFieldKey` 在 AI 上下文 / 语义索引 / 设定集导出 / 已填统计四处统一挡掉。
 *  ② **无字数上限、随内容长高**：`maxHeight={0}` 是刻意的 —— 草稿就是「想到多少写多少」，
 *     出现内部滚动条反而逼作者删字数。
 *  ③ **「AI 整理」不是必需入口**：未接入模型时按钮保持禁用（`organizeDisabled` + `organizeTitle`
 *     说明原因），手写与保存完全不受影响 —— 这是本项目「AI 只做锦上添花」的第一原则。
 */
import { NotebookPen, Wand2 } from 'lucide-react'
import AutoTextarea from '@/components/common/AutoTextarea'
import HelpPopover from '@/components/common/HelpPopover'
import { Button } from '@/components/common/Button'

interface Props {
  /** 当前草稿文本（调用方从 `data[FREE_DRAFT_KEY]` 取） */
  value: string
  onChange: (value: string) => void
  /**
   * 帮助气泡正文。**必须按本页语境写**（表单页是「本页一份」，卡片页是「每张卡一份」），
   * 但不许删掉「不发给 AI」这条 —— 那是作者判断这段字会去哪的唯一依据。
   */
  help: string
  /** 「AI 整理到上方字段」的点击回调；不传则整颗按钮不出现 */
  onOrganize?: () => void
  /** 整理按钮是否禁用（未接入模型 / 草稿为空 / 正在保存…） */
  organizeDisabled?: boolean
  /** 整理按钮的 hover 说明（禁用时写清原因） */
  organizeTitle?: string
  placeholder?: string
  /** 底部说明（默认写保存方式与自动增高） */
  hint?: string
  className?: string
}

export default function SettingDraftBox({
  value,
  onChange,
  help,
  onOrganize,
  organizeDisabled,
  organizeTitle,
  placeholder = '想到什么就往这儿丢：一段没理顺的设定、几个互相打架的点子、跟朋友聊出来的碎片……先落档，之后再整理成上面那些字段。',
  hint = '随内容自动增高，无字数上限；改完点顶部的「保存」落库（切换页签 / 条目、离开页面也会自动保存）。',
  className,
}: Props) {
  const chars = value.trim().length
  return (
    <div className={`overflow-hidden rounded-xl border border-ink-600 bg-ink-850/40 ${className ?? ''}`}>
      <div className="flex items-center gap-2 border-b border-ink-700 px-3 py-2">
        <NotebookPen size={12} className="shrink-0 text-ink-300" />
        <span className="text-12 text-ink-100">设定草稿箱</span>
        <span className="rounded border border-ink-600 bg-ink-800 px-1 py-px text-10 text-ink-300"
          title="这块内容不会进入 AI 上下文，也不会进设定集导出"
        >不发给 AI</span>
        <HelpPopover title="设定草稿箱 · 怎么用" width="22rem" size={13}>{help}</HelpPopover>
        <span className="ml-auto text-10 text-ink-500 tabular-nums">{chars} 字</span>
        {onOrganize && (
          <Button variant="secondary" size="xs"
            onClick={onOrganize}
            disabled={organizeDisabled}
            className="flex items-center gap-1"
            title={organizeTitle}
          >
            <Wand2 size={11} /> AI 整理到上方字段
          </Button>
        )}
      </div>
      <div className="p-3">
        <AutoTextarea
          value={value}
          onChange={onChange}
          placeholder={placeholder}
          className="text-13 leading-relaxed"
          minRows={7}
          maxHeight={0}
        />
        <div className="mt-1.5 text-10 leading-relaxed text-ink-400">{hint}</div>
      </div>
    </div>
  )
}
