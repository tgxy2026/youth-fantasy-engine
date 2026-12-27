/**
 * AI 生成内容来源标识组件与编辑确认守卫（4.0.2）
 *
 * 视觉语言：采用主题变量 `--info`（与暖琥珀焦点/批注自然区分），适配全部 9 套主题与纯黑白主题。
 * - `AiOriginBadge`：字段 / 条目级精致微徽章（可点击主动移除）。
 * - `AiOriginSummaryPill`：页头 / 工具栏汇总胶囊（如「AI 原生 5 项」）。
 * - `useAiOriginGuard`：结构化字段手动编辑确认守卫 —— 仅在用户首次手动修改带 AI 标识的字段时
 *   防抖弹窗询问是否移除标识；若选择「保留标识」，本会话内不再对同一字段重复打扰。
 */
import { useCallback, useEffect, useRef } from 'react'
import { Sparkles, X } from 'lucide-react'
import { aiOriginModeLabel } from '@/lib/ai/aiOrigin'
import type { AiModeTag } from '@/lib/types'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'

interface AiOriginBadgeProps {
  mode: AiModeTag
  /** 紧凑模式（用于表格行内等高密度位置，仅显示图标 + AI） */
  compact?: boolean
  /** 传入后允许用户点击徽章主动移除标识 */
  onRemove?: () => void
  /** 自定义提示语 */
  title?: string
  className?: string
}

export function AiOriginBadge({
  mode,
  compact = false,
  onRemove,
  title,
  className = '',
}: AiOriginBadgeProps) {
  const modeLabel = aiOriginModeLabel(mode)
  const label = compact ? 'AI' : `AI · ${modeLabel}`
  const tooltip = title ?? (
    onRemove
      ? `由 AI（${modeLabel}）原生生成且尚未手动修改；修改后可移除，或点击此处直接移除标识`
      : `由 AI（${modeLabel}）原生生成且尚未手动修改`
  )
  const baseCls =
    `ai-origin-badge inline-flex items-center gap-1 rounded-full border border-info/40 bg-info/12 text-info font-medium leading-none select-none transition-colors shrink-0 ${
      compact ? 'px-1.5 py-0.5 text-11' : 'px-1.5 py-0.5 text-11'
    } ${onRemove ? 'cursor-pointer hover:bg-info/20 hover:border-info/65' : ''} ${className}`

  if (onRemove) {
    return (
      <button
        type="button"
        onClick={e => { e.stopPropagation(); onRemove() }}
        title={tooltip}
        aria-label={`移除 AI 标识（${modeLabel}）`}
        className={baseCls}
      >
        <Sparkles size={compact ? 9 : 10} className="shrink-0" />
        <span>{label}</span>
      </button>
    )
  }

  return (
    <span title={tooltip} className={baseCls}>
      <Sparkles size={compact ? 9 : 10} className="shrink-0" />
      <span>{label}</span>
    </span>
  )
}

interface AiOriginSummaryPillProps {
  count: number
  label?: string
  onClearAll?: () => void
  className?: string
  /** 覆盖默认提示语（如编辑器里说明「手动改到片段即自动移除」） */
  title?: string
  /**
   * 尺寸档（4.0.2 主人反馈）：与所在工具栏的普通按钮等高。
   * - `md`（默认）：h-9 / text-13，对齐表单、表格、大纲、角色页头的标准按钮；
   * - `sm`：h-8 / px-3 / text-12，对齐正文编辑器 32px 工具条按钮。
   */
  size?: 'sm' | 'md'
}

/** 页头或工具栏展示的 AI 原生条目/字段统计胶囊 */
export function AiOriginSummaryPill({
  count,
  label,
  onClearAll,
  className = '',
  title,
  size = 'md',
}: AiOriginSummaryPillProps) {
  if (count <= 0) return null
  const text = label ?? `AI 原生 ${count} 项`
  const sizeCls = size === 'sm' ? 'h-8 px-3 text-12' : 'h-9 px-3.5 text-13'
  return (
    <span
      className={`ai-origin-badge inline-flex items-center gap-1.5 rounded-full border border-info/35 bg-info/10 font-medium leading-none text-info shrink-0 ${sizeCls} ${className}`}
      title={title ?? '这些内容由内置 AI 模式生成且尚未经过人工修改；手动编辑时可选择移除标识'}
    >
      <Sparkles size={size === 'sm' ? 12 : 13} className="shrink-0" />
      <span className="ws-num">{text}</span>
      {onClearAll && (
        <button
          type="button"
          onClick={onClearAll}
          title="清除当前页面的全部 AI 标识"
          aria-label="清除全部 AI 标识"
          className="ml-0.5 rounded-full p-0.5 text-info/70 hover:text-info hover:bg-info/20 transition-colors"
        >
          <X size={10} />
        </button>
      )}
    </span>
  )
}

interface GuardPromptRequest {
  /** 会话内唯一键（如 `${tabId}:${recordId}:${fieldKey}`） */
  sessionKey: string
  /** 弹窗显示的字段名 */
  fieldLabel: string
  /** 当前 AI 来源模式 */
  mode: AiModeTag
  /** 用户确认「移除 AI 标识」后执行的回调 */
  onConfirmRemove: () => void
}

/**
 * 结构化字段手动编辑守卫：
 * - 防抖 650ms，避免打字或中文输入法上屏过程中弹窗打断输入；
 * - 同一字段同一会话内若用户选择「保留标识」，不再重复弹窗打扰；
 * - 同一时刻只允许一个确认弹窗在队列，避免连续编辑多个字段弹出堆叠对话框。
 */
export function useAiOriginGuard() {
  const keptRef = useRef(new Set<string>())
  const promptingRef = useRef(new Set<string>())
  const timersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    const timers = timersRef.current
    return () => {
      mountedRef.current = false
      for (const t of timers.values()) clearTimeout(t)
      timers.clear()
    }
  }, [])

  const schedulePrompt = useCallback((req: GuardPromptRequest) => {
    const { sessionKey, fieldLabel, mode, onConfirmRemove } = req
    if (keptRef.current.has(sessionKey) || promptingRef.current.has(sessionKey)) return
    const prev = timersRef.current.get(sessionKey)
    if (prev) clearTimeout(prev)

    const timer = setTimeout(() => {
      timersRef.current.delete(sessionKey)
      if (!mountedRef.current) return
      if (keptRef.current.has(sessionKey) || promptingRef.current.has(sessionKey)) return
      promptingRef.current.add(sessionKey)
      const modeLabel = aiOriginModeLabel(mode)
      void confirmDialog({
        title: '是否移除 AI 生成标识？',
        message: `检测到你已手动修改「${fieldLabel}」（原由 AI · ${modeLabel} 生成）。\n\n确认已完成人工加工并移除它的 AI 标识吗？选择「保留标识」后，本次会话内编辑该项不再重复提示。`,
        confirmText: '移除 AI 标识',
        cancelText: '保留标识',
      }).then(remove => {
        promptingRef.current.delete(sessionKey)
        if (!mountedRef.current) return
        if (remove) {
          keptRef.current.delete(sessionKey)
          onConfirmRemove()
        } else {
          keptRef.current.add(sessionKey)
        }
      })
    }, 650)
    timersRef.current.set(sessionKey, timer)
  }, [])

  /** 清除某条记录或字段的会话内「保留」记忆（例如用户再次用 AI 重新生成了该字段） */
  const resetSessionKey = useCallback((sessionKey: string) => {
    keptRef.current.delete(sessionKey)
    const prev = timersRef.current.get(sessionKey)
    if (prev) {
      clearTimeout(prev)
      timersRef.current.delete(sessionKey)
    }
  }, [])

  return { schedulePrompt, resetSessionKey }
}

/** 统一的一键清除 AI 来源标识确认框（表单 / 世界设定 / 平行设定 / 角色卡 / 大纲卡复用） */
export function confirmClearAiOrigin(opts: {
  title: string
  targetLabel: string
  count: number
  toastText: string
  onConfirmed: () => void
}) {
  void confirmDialog({
    title: opts.title,
    message: `确定移除${opts.targetLabel} ${opts.count} 个字段的 AI 来源标识？（内容本身不会改变）`,
    confirmText: '清除标识',
  }).then(ok => {
    if (!ok) return
    opts.onConfirmed()
    showToast(opts.toastText, 'success')
  })
}
