/**
 * 酒馆模式引擎 · 统一出口（3.8.4 · C5/F5 拆文件后的门面）。
 *
 * 原 966 行的单文件按「剧情推演 vs 自由对话」拆成三个同目录模块：
 *   · `enginePlot.ts`   —— 剧情模式：角色分配、五层 system、历史裁剪、单回合推演
 *   · `engineFree.ts`   —— 自由对话：角色卡渲染、自由 system、单回合推演、润色/自动回复
 *   · `engineShared.ts` —— 两模式共用的纯逻辑（导演指令、重说、预览后处理、变量键、预算兜底）
 *
 * 本文件只做 re-export，保持 `@/lib/tavern/engine` 的既有导入签名不变；
 * 新增逻辑请落到对应子模块，不要再把代码堆回这里。
 */
export {
  splitCast, buildPlotSystem, buildPlotMessages, runPlotTurn,
} from '@/lib/tavern/enginePlot'
export type {
  PlotSystemResult, PlotTurnCallbacks, PlotTurnResult,
} from '@/lib/tavern/enginePlot'

export {
  renderFreeCharacter, buildFreeSystem, runFreeTurn, buildFreeMessages, runFreeAssist,
} from '@/lib/tavern/engineFree'
export type {
  FreeSystemResult, FreeTurnCallbacks, FreeTurnResult,
} from '@/lib/tavern/engineFree'

export {
  injectDirectorNote, tickDirectorNote, dropTrailingAssistant, applyPostRulesForPreview, varsEnabledKeys,
} from '@/lib/tavern/engineShared'
