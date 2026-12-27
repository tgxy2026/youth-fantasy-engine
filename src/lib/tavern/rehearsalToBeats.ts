/**
 * M2｜酒馆试演 → 章节冲突节拍草稿（纯逻辑 + 节拍落库）
 *
 * 🔴 纪律：只写入目标章节的 `chapterBeats392:<chapterId>` 节拍草稿，
 *    绝不覆盖已有正文或章节细纲；写入前须由作者在预览弹窗确认目标章节与追加/替换模式。
 */
import type { TavernMessage } from '@/lib/tavern/types'
import { buildSceneBeat, mutateChapterBeats, type SceneBeat } from '@/lib/editor/chapterBeats'
import { planSceneBeats, type PlannedSceneBeat } from '@/lib/outline/sceneBeatDraft'

function compactLine(text: string, maxLen = 78): string {
  const oneLine = text.replace(/\s+/g, ' ').replace(/^[（(].*?[）)]\s*/, '').trim() || text.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= maxLen) return oneLine
  return oneLine.slice(0, maxLen - 1) + '…'
}

/**
 * 从试演消息区间提炼 2–8 条简洁冲突节拍草稿（跳过 system 与已隐藏消息）。
 */
export function extractRehearsalBeats(
  messages: readonly TavernMessage[],
  opts: { speakerNames?: Record<string, string>; maxBeats?: number } = {},
): string[] {
  const maxBeats = Math.max(1, Math.min(12, opts.maxBeats ?? 6))
  const visible = messages.filter(m => m.role !== 'system' && !m.hidden && m.content.trim().length > 0)
  if (visible.length === 0) return []

  // 若对话轮数较多，均匀抽样并保留首尾（开场摩擦 + 高潮收束）
  const picked: TavernMessage[] = []
  if (visible.length <= maxBeats) {
    picked.push(...visible)
  } else {
    const step = (visible.length - 1) / (maxBeats - 1)
    const used = new Set<number>()
    for (let i = 0; i < maxBeats; i++) {
      const idx = Math.round(i * step)
      if (!used.has(idx)) {
        used.add(idx)
        picked.push(visible[idx])
      }
    }
  }

  return picked.map(m => {
    const speaker = m.role === 'user'
      ? '主角 / 推演指令'
      : (m.speakerId && opts.speakerNames?.[m.speakerId]) || '角色回应'
    return `${speaker}：${compactLine(m.content)}`
  })
}

/** 将试演节拍转成与 `sceneBeatDraft.ts`（`generateChapterByBeats`）兼容的计划结构 */
export function toPlannedSceneBeats(beatTexts: readonly string[], targetWords = 2400): PlannedSceneBeat[] {
  const joined = beatTexts.map(s => s.trim()).filter(Boolean).join('\n')
  return planSceneBeats(joined, targetWords)
}

/**
 * 确认写入目标章节的节拍草稿（仅写 `chapterBeats392:<chapterId>`，绝不动正文或细纲）。
 */
export async function applyRehearsalBeatsToChapter(
  projectId: string,
  chapterId: string,
  beatTexts: readonly string[],
  mode: 'append' | 'replace',
): Promise<SceneBeat[]> {
  const cleaned = beatTexts.map(t => t.trim()).filter(Boolean)
  if (!cleaned.length) return []
  const created = cleaned.map(t => buildSceneBeat(projectId, chapterId, t))
  const updated = await mutateChapterBeats(projectId, chapterId, doc => ({
    schema: 1,
    beats: mode === 'append' ? [...doc.beats, ...created] : created,
    updatedAt: Date.now(),
  }))
  return updated.beats
}
