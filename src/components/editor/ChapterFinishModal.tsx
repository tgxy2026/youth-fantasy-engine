/**
 * 「完成本章」一站式收尾弹窗（4.0.6 · T2.2）
 *
 * 纯编排复用现有保存 / 目标 / 批注 / 校对 / 章后整理能力，不重复造轮子。
 */
import { CheckCircle2, AlertCircle, Clock, Check } from 'lucide-react'
import { Modal } from '@/components/dialogs/Modal'
import { Button } from '@/components/common/Button'
import { evaluateChapterFinish, type FinishCheckItem } from '@/lib/editor/chapterFinishCheck'

interface Props {
  open: boolean
  onClose: () => void
  chapterTitle: string
  chapterStatus?: string
  isSaved: boolean
  saving: boolean
  diskError: string | null
  wordCount: number
  chapterGoal: number
  openNotesCount: number
  proofChecked: boolean
  postProcessDone: boolean
  onSaveNow: () => void
  onOpenNotes: () => void
  onOpenProof: () => void
  onOpenPostProcess: () => void
  onMarkDone: () => void
}

function StatusIcon({ status }: { status: FinishCheckItem['status'] }) {
  if (status === 'ok') return <CheckCircle2 size={15} className="text-success shrink-0 mt-0.5" />
  if (status === 'warn') return <AlertCircle size={15} className="text-amber shrink-0 mt-0.5" />
  return <Clock size={15} className="text-ink-500 shrink-0 mt-0.5" />
}

export function ChapterFinishModal({
  open, onClose, chapterTitle, chapterStatus,
  isSaved, saving, diskError, wordCount, chapterGoal, openNotesCount,
  proofChecked, postProcessDone,
  onSaveNow, onOpenNotes, onOpenProof, onOpenPostProcess, onMarkDone,
}: Props) {
  const report = evaluateChapterFinish({
    isSaved, saving, diskError, wordCount, chapterGoal,
    openNotesCount, proofChecked, postProcessDone, chapterStatus,
  })

  const handleItemAction = (id: FinishCheckItem['id']) => {
    if (id === 'saved') onSaveNow()
    else if (id === 'notes') { onClose(); onOpenNotes() }
    else if (id === 'proof') { onClose(); onOpenProof() }
    else if (id === 'post-process') { onClose(); onOpenPostProcess() }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`完成本章 · ${chapterTitle || '未命名章节'}`}
      width="md"
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onClose}>稍后继续</Button>
          <Button
            variant="primary"
            size="sm"
            disabled={saving || report.alreadyDone}
            onClick={() => { if (!report.alreadyDone) { onMarkDone(); onClose() } }}
            className="gap-1.5"
          >
            <Check size={13} />
            {report.alreadyDone ? '本章已定稿' : '确认标为已完成'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex items-center justify-between text-12">
          <span className="text-ink-300">
            收尾核对进度：<b className="text-ink-100">{report.readyCount} / {report.totalCount}</b> 项就绪
          </span>
          {report.allOk && <span className="text-success text-11">全部检查项已就绪</span>}
        </div>
        <div className="divide-y divide-ink-700/70 rounded-lg border border-ink-700 bg-ink-900/40 overflow-hidden">
          {report.items.map(item => (
            <div key={item.id} className="flex items-start gap-2.5 px-3 py-2.5">
              <StatusIcon status={item.status} />
              <div className="min-w-0 flex-1">
                <div className="text-12 font-medium text-ink-100">{item.label}</div>
                <div className="text-11 text-ink-400 leading-relaxed mt-0.5">{item.detail}</div>
              </div>
              {item.actionLabel && (
                <Button
                  variant="secondary"
                  size="xs"
                  className="shrink-0"
                  onClick={() => handleItemAction(item.id)}
                >
                  {item.actionLabel}
                </Button>
              )}
            </div>
          ))}
        </div>
        <p className="text-10 text-ink-500 leading-relaxed">
          以上检查项仅作收尾提醒，不会强制阻断定稿；如需先保存并运行章后整理，可点击对应快捷按钮直达。
        </p>
      </div>
    </Modal>
  )
}
