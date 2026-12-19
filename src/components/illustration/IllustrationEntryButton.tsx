/**
 * 插图入口按钮（4.0 · Phase E）
 *
 * 挂在五个图片槽位旁：注册「如何应用候选图」到目标注册表，点击打开插图工坊。
 * 未配置可用后端时置灰，title 写明原因与「模型设置 → 插图生成」入口。
 */
import { useEffect, useRef } from 'react'
import { Sparkles } from 'lucide-react'
import { openIllustrationStudio } from '@/lib/illustration/session'
import { registerIllustrationTarget, type IllustrationTarget } from '@/lib/illustration/targets'
import { useIllustrationReady } from '@/components/illustration/useIllustrationReady'
import type { IllustrationSlot, PromptField, StudioCandidate } from '@/lib/illustration/types'

interface Props {
  targetKey: string
  slot: IllustrationSlot
  targetLabel: string
  identity?: PromptField[]
  sceneHint?: string
  /** 当前槽位已有图片（dataURL），用于在工坊内一键设为参考图 */
  currentImage?: string
  onApply: IllustrationTarget['apply']
  label?: string
  compact?: boolean
  className?: string
  disabled?: boolean
}

export default function IllustrationEntryButton({
  targetKey, slot, targetLabel, identity, sceneHint, currentImage, onApply,
  label = 'AI 生成', compact = false, className = '', disabled = false,
}: Props) {
  const { ready, reason } = useIllustrationReady()
  const applyRef = useRef(onApply)
  applyRef.current = onApply

  useEffect(() => registerIllustrationTarget(targetKey, {
    slot,
    label: targetLabel,
    apply: (file: File, cand: StudioCandidate) => applyRef.current(file, cand),
  }), [targetKey, slot, targetLabel])

  const title = ready
    ? `AI 插图：为「${targetLabel}」生成一张图（打开插图工坊）`
    : `尚未配置可用的插图后端：${reason}。请到「模型设置 → 插图生成」配置`
  const shownLabel = compact ? 'AI' : label

  return (
    <button
      type="button"
      disabled={disabled || !ready}
      onClick={() => openIllustrationStudio({
        slot, targetKey, targetLabel,
        ...(identity && identity.length ? { identity } : {}),
        ...(sceneHint ? { sceneHint } : {}),
        ...(currentImage && /^data:image\//i.test(currentImage) ? { currentImage } : {}),
      })}
      title={title}
      aria-label={title}
      className={`inline-flex items-center justify-center gap-1 rounded-lg border transition-colors disabled:opacity-45 disabled:cursor-not-allowed border-ink-700 bg-ink-850/60 text-ink-300 hover:text-amber hover:border-amber/40 ${
        compact ? 'h-6 px-1.5 text-10' : 'h-7 px-2.5 text-11'
      } ${className}`}
    >
      <Sparkles size={compact ? 10 : 11} className="shrink-0" />
      {shownLabel}
    </button>
  )
}
