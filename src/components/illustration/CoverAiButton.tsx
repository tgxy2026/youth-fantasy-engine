/**
 * 项目封面 · AI 生成入口（4.0 · Phase E）
 *
 * 封面的既有入口不做压缩；这里注册目标槽位 `cover-*`，把候选图先经
 * `compressCoverDataUrl` 居中裁成 2:3 → 800×1200 → ≤300KB，成功后才交给表单。
 */
import { useCallback } from 'react'
import IllustrationEntryButton from '@/components/illustration/IllustrationEntryButton'
import { showToast } from '@/components/dialogs/dialogs'
import { compressCoverDataUrl } from '@/lib/illustration/coverImage'
import { readAsDataURL } from '@/lib/media/imageShrink'
import { COVER_SPEC } from '@/lib/illustration/specs'

interface Props {
  targetKey: string
  projectName?: string
  currentImage?: string
  onApplied: (dataUrl: string) => void
  label?: string
  compact?: boolean
  className?: string
}

export default function CoverAiButton({ targetKey, projectName, currentImage, onApplied, label = 'AI 生成封面', compact = false, className }: Props) {
  const apply = useCallback(async (file: File) => {
    try {
      const raw = await readAsDataURL(file)
      const r = await compressCoverDataUrl(raw)
      if (!r.ok || !r.dataUrl) {
        showToast(r.reason || '封面压缩失败', 'error')
        return false
      }
      onApplied(r.dataUrl)
      showToast(`封面已更新（${Math.round((r.bytes ?? 0) / 1024)}KB · ${COVER_SPEC.w}×${COVER_SPEC.h}）`, 'success')
      return true
    } catch (e) {
      showToast(e instanceof Error ? e.message : '封面处理失败', 'error')
      return false
    }
  }, [onApplied])

  return (
    <IllustrationEntryButton
      targetKey={targetKey}
      slot="cover"
      targetLabel="项目封面"
      label={label}
      compact={compact}
      identity={projectName ? [{ key: 'name', label: '书名', value: projectName }] : []}
      sceneHint={projectName ? `《${projectName}》的竖版封面插画` : ''}
      currentImage={currentImage}
      onApply={apply}
      className={className}
    />
  )
}
