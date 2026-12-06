/**
 * 自由对话 · 子视图共用类型与小工具（3.8.4 · C5/F5 从 TavernFree 拆出）。
 */
import type { useTavernFreeModel } from '@/components/tavern/useTavernFreeModel'
import { VAR_SCALE } from '@/lib/tavern/vars'
import type { CharVars, TavernVars } from '@/lib/tavern/types'
import type { RoundEndStage } from '@/lib/tavern/roundEnd'

export type TavernFreeModel = ReturnType<typeof useTavernFreeModel>

/** 收尾各阶段在界面上的措辞（多角色时还会附上「第几个/共几个」） */
export const STAGE_TEXT: Record<RoundEndStage, string> = {
  memory: '整理记忆与日记…',
  vars: '结算本场数值…',
  revise: '审查设定…',
  done: '已收尾',
}

/** 把角色卡上的持久状态（CharVars）转成面板要的 TavernVars 形状（面板只用 values，log/turnSeq 是会话级流水，这里给空壳） */
export function charVarsToTavern(cv?: CharVars): TavernVars | undefined {
  if (!cv) return undefined
  return { values: cv.values, turnSeq: 0, log: [], scale: VAR_SCALE }
}
