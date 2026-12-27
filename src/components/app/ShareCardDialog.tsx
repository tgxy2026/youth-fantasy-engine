/**
 * M4｜进度打卡分享卡预览与导出弹窗（懒加载，零首屏开销）
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Copy, Download } from 'lucide-react'
import type { DailyStat } from '@/lib/db'
import { todayKey } from '@/lib/app/date'
import { Modal } from '@/components/dialogs/Modal'
import { Button } from '@/components/common/Button'
import { showToast } from '@/components/dialogs/dialogs'
import {
  DEFAULT_SHARE_MOTTO,
  buildRecentHeatmap,
  computeWritingStreak,
  renderShareCardToCanvas,
} from '@/lib/dashboard/shareCardRenderer'

interface Props {
  open: boolean
  bookTitle: string
  tagLabel?: string
  totalWords: number
  dailyStats: DailyStat[]
  onClose: () => void
}

export default function ShareCardDialog({
  open,
  bookTitle,
  tagLabel = '',
  totalWords,
  dailyStats,
  onClose,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [motto, setMotto] = useState(DEFAULT_SHARE_MOTTO)
  const todayStr = todayKey()

  const payload = useMemo(() => {
    const todayWords = dailyStats.find(d => d.date === todayStr)?.words ?? 0
    return {
      bookTitle,
      tagLabel,
      dateLabel: todayStr,
      todayWords,
      totalWords,
      streakDays: computeWritingStreak(dailyStats, todayStr),
      heatmap: buildRecentHeatmap(dailyStats, todayStr),
      motto,
    }
  }, [bookTitle, tagLabel, todayStr, totalWords, dailyStats, motto])

  useEffect(() => {
    if (!open || !canvasRef.current) return
    renderShareCardToCanvas(canvasRef.current, payload)
  }, [open, payload])

  if (!open) return null

  const handleDownload = () => {
    const canvas = canvasRef.current
    if (!canvas) return
    canvas.toBlob(async blob => {
      if (!blob) { showToast('生成图片失败，请重试', 'error'); return }
      const { downloadBlob } = await import('@/lib/storage/zip')
      const safeTitle = (bookTitle || '写作打卡').replace(/[\\/:*?"<>|]+/g, '_').trim() || '写作打卡'
      downloadBlob(`${safeTitle}-${todayStr}.png`, blob)
      showToast('已下载打卡分享卡 PNG', 'success')
    }, 'image/png')
  }

  const handleCopyImage = () => {
    const canvas = canvasRef.current
    if (!canvas) return
    canvas.toBlob(async blob => {
      if (!blob) { showToast('生成图片失败', 'error'); return }
      try {
        const nav = navigator as Navigator & { clipboard?: { write?: (items: unknown[]) => Promise<void> } }
        const Ctor = (globalThis as unknown as { ClipboardItem?: new (items: Record<string, Blob>) => unknown }).ClipboardItem
        if (nav.clipboard?.write && Ctor) {
          await nav.clipboard.write([new Ctor({ 'image/png': blob })])
          showToast('已复制分享卡图片到剪贴板', 'success')
          return
        }
        showToast('当前环境不支持直接复制图片，请点击「下载 PNG」', 'info')
      } catch {
        showToast('复制图片失败，请点击「下载 PNG」保存', 'info')
      }
    }, 'image/png')
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="生成打卡分享卡"
      width="xl"
      footer={(
        <div className="flex items-center justify-between gap-2">
          <span className="text-11 text-ink-500">隐私保证：仅包含统计数字与热力图，绝不渲染正文或设定。</span>
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={handleCopyImage}>
              <Copy size={13} /> 复制图片
            </Button>
            <Button variant="primary" size="sm" onClick={handleDownload}>
              <Download size={13} /> 下载 PNG
            </Button>
          </div>
        </div>
      )}
    >
      <div className="space-y-3">
        <div className="rounded-xl overflow-hidden border border-ink-700 bg-ink-900/40">
          <canvas ref={canvasRef} className="w-full h-auto block" />
        </div>
        <label className="block space-y-1 text-11 text-ink-400">
          <span>自定义座右铭（最多 48 字）</span>
          <input
            value={motto}
            maxLength={48}
            onChange={e => setMotto(e.target.value)}
            placeholder={DEFAULT_SHARE_MOTTO}
            className="w-full h-8 px-2.5 rounded-lg bg-ink-900 border border-ink-700 text-12 text-ink-100"
          />
        </label>
      </div>
    </Modal>
  )
}
