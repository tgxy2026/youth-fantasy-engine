// ============ 描写素材库 · 召回调用（默认实例；核心在 proseRefCore.ts）============
//
// 写作链路（整章改写 rewrite.ts / 选区改稿 jieWenJi.ts）从 `@/lib/ai/proseRef` 取默认实例。
// 纯核心与传输层分离：单测直接 import `proseRefCore`，不会把 db / preload 桥拉进 Node。
import * as db from '@/lib/db'
import { getProseSettings } from '@/lib/prose/settings'
import { proseApi } from '@/lib/prose/bridge'
import { createProseRef } from '@/lib/ai/proseRefCore'

export { createProseRef, EMPTY_PROSE_RECEIPT } from '@/lib/ai/proseRefCore'
export type { ProseRefReceipt, ProseRefDeps, ProseRecallResponse } from '@/lib/ai/proseRefCore'

let defaultRef: ReturnType<typeof createProseRef> | null = null

/** 默认实例（真实依赖；首次调用时才创建） */
export function proseRef(): ReturnType<typeof createProseRef> {
  if (!defaultRef) {
    defaultRef = createProseRef({
      getSettings: getProseSettings,
      recall: (p) => proseApi.recall(p),
      markUsed: (dir, projectHash, cardIds) => proseApi.markUsed(dir, projectHash, cardIds),
      getProjectId: () => {
        try { return String(db.getCurrentProjectId() || '') } catch { return '' }
      },
      now: () => Date.now(),
    })
  }
  return defaultRef
}