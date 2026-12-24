/**
 * 「完成本章」一站式收尾检查纯函数（4.0.6 · T2.2）
 *
 * 串行核对 5 项：
 *   1. 保存状态（正文/标题/摘要是否已全部落库）
 *   2. 篇幅达标（对比当前项目单章目标字数，不强行阻断）
 *   3. 未处理批注（本章 open notes 数量）
 *   4. 校对 / 体检状态（是否已做过校对或文体检查）
 *   5. 章后整理（故事变化入库）
 */

export type FinishCheckStatus = 'ok' | 'warn' | 'pending'

export interface FinishCheckItem {
  id: 'saved' | 'goal' | 'notes' | 'proof' | 'post-process'
  label: string
  status: FinishCheckStatus
  detail: string
  actionLabel?: string
}

export interface ChapterFinishInput {
  isSaved: boolean
  saving: boolean
  diskError: string | null
  wordCount: number
  chapterGoal: number
  openNotesCount: number
  proofChecked: boolean
  postProcessDone: boolean
  chapterStatus?: string
}

export interface ChapterFinishReport {
  items: FinishCheckItem[]
  readyCount: number
  totalCount: number
  allOk: boolean
  alreadyDone: boolean
}

export function evaluateChapterFinish(input: ChapterFinishInput): ChapterFinishReport {
  const savedItem: FinishCheckItem = input.diskError
    ? {
        id: 'saved',
        label: '保存状态',
        status: 'warn',
        detail: `尚未写入磁盘：${input.diskError}`,
        actionLabel: '立即保存',
      }
    : input.saving
      ? {
          id: 'saved',
          label: '保存状态',
          status: 'pending',
          detail: '正在保存本章改动…',
        }
      : input.isSaved
        ? {
            id: 'saved',
            label: '保存状态',
            status: 'ok',
            detail: '正文已全部落库',
          }
        : {
            id: 'saved',
            label: '保存状态',
            status: 'warn',
            detail: '尚有未保存的正文改动',
            actionLabel: '立即保存',
          }

  const goalItem: FinishCheckItem = input.chapterGoal <= 0
    ? {
        id: 'goal',
        label: '篇幅达标',
        status: 'ok',
        detail: `当前 ${input.wordCount.toLocaleString()} 字（未设单章目标）`,
      }
    : input.wordCount >= input.chapterGoal
      ? {
          id: 'goal',
          label: '篇幅达标',
          status: 'ok',
          detail: `当前 ${input.wordCount.toLocaleString()} 字，已达目标 ${input.chapterGoal.toLocaleString()} 字`,
        }
      : {
          id: 'goal',
          label: '篇幅达标',
          status: 'warn',
          detail: `当前 ${input.wordCount.toLocaleString()} 字，距目标 ${input.chapterGoal.toLocaleString()} 字还差 ${(input.chapterGoal - input.wordCount).toLocaleString()} 字`,
        }

  const notesItem: FinishCheckItem = input.openNotesCount === 0
    ? {
        id: 'notes',
        label: '未处理批注',
        status: 'ok',
        detail: '没有待处理的本章批注',
      }
    : {
        id: 'notes',
        label: '未处理批注',
        status: 'warn',
        detail: `还有 ${input.openNotesCount} 条未处理批注`,
        actionLabel: '去查看批注',
      }

  const proofItem: FinishCheckItem = input.proofChecked
    ? {
        id: 'proof',
        label: '校对 / 体检状态',
        status: 'ok',
        detail: '本章已执行过校对检查',
      }
    : {
        id: 'proof',
        label: '校对 / 体检状态',
        status: 'pending',
        detail: '建议运行一次文字/逻辑校对',
        actionLabel: '打开校对',
      }

  const postItem: FinishCheckItem = input.postProcessDone
    ? {
        id: 'post-process',
        label: '章后整理（故事变化入库）',
        status: 'ok',
        detail: '已完成本章变化核对与入库',
      }
    : {
        id: 'post-process',
        label: '章后整理（故事变化入库）',
        status: 'pending',
        detail: '未运行章后整理，人物/伏笔/物品变化可能尚未入账',
        actionLabel: '打开章后整理',
      }

  const items: FinishCheckItem[] = [savedItem, goalItem, notesItem, proofItem, postItem]
  const readyCount = items.filter(i => i.status === 'ok').length
  return {
    items,
    readyCount,
    totalCount: items.length,
    allOk: readyCount === items.length,
    alreadyDone: input.chapterStatus === '完稿' || input.chapterStatus === '已发布',
  }
}

export interface ChapterFinishMarks {
  proofAt?: number
  postAt?: number
  proofContentLen?: number
  postContentLen?: number
}

function finishMarksKey(projectId: string, chapterId: string): string {
  return `yfe:finish:${projectId}:${chapterId}`
}

/** 读取单章收尾标记（仅本机辅助状态，异常静默回空对象） */
export function readChapterFinishMarks(projectId: string, chapterId: string): ChapterFinishMarks {
  if (!projectId || !chapterId || typeof localStorage === 'undefined') return {}
  try {
    const raw = localStorage.getItem(finishMarksKey(projectId, chapterId))
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as ChapterFinishMarks) : {}
  } catch {
    return {}
  }
}

/** 写入单章校对/章后整理完成标记（失败静默不阻断主流程） */
export function markChapterFinishStep(
  projectId: string,
  chapterId: string,
  step: 'proof' | 'post',
  contentLen?: number,
): void {
  if (!projectId || !chapterId || typeof localStorage === 'undefined') return
  try {
    const prev = readChapterFinishMarks(projectId, chapterId)
    const now = Date.now()
    const next: ChapterFinishMarks = step === 'proof'
      ? { ...prev, proofAt: now, ...(typeof contentLen === 'number' ? { proofContentLen: contentLen } : {}) }
      : { ...prev, postAt: now, ...(typeof contentLen === 'number' ? { postContentLen: contentLen } : {}) }
    localStorage.setItem(finishMarksKey(projectId, chapterId), JSON.stringify(next))
  } catch {
    /* localStorage 不可用或超额时忽略 */
  }
}
