/**
 * AI 插图工坊 · 目标槽位注册表（4.0 · Phase E）
 *
 * 各图片槽位组件挂载时把「如何应用一张图」注册进来（键 = targetKey，同键后注册者优先）；
 * 工坊必须在目标槽位仍处页面内且已注册时才能应用 —— 不自动覆盖、不跨页乱写。
 */
import { dataUrlToFile } from '@/lib/illustration/net'
import type { IllustrationSlot, StudioCandidate } from '@/lib/illustration/types'

export interface IllustrationTarget {
  slot: IllustrationSlot
  label: string
  /** 返回 false 表示槽位拒绝（例如槽位忙碌 / 压缩失败）；其余视为已受理 */
  apply: (file: File, candidate: StudioCandidate) => void | boolean | Promise<void | boolean>
}

const registry = new Map<string, IllustrationTarget[]>()

export function registerIllustrationTarget(key: string, target: IllustrationTarget): () => void {
  const list = registry.get(key) ?? []
  list.push(target)
  registry.set(key, list)
  return () => {
    const cur = registry.get(key)
    if (!cur) return
    const idx = cur.indexOf(target)
    if (idx >= 0) cur.splice(idx, 1)
    if (cur.length === 0) registry.delete(key)
  }
}

export function findIllustrationTarget(key: string): IllustrationTarget | undefined {
  const list = registry.get(key)
  return list && list.length ? list[list.length - 1] : undefined
}

/** 把候选图应用到目标槽位（调用前由界面二次确认目标名） */
export async function applyCandidateToTarget(key: string, candidate: StudioCandidate): Promise<{ ok: boolean; message?: string }> {
  const target = findIllustrationTarget(key)
  if (!target) return { ok: false, message: '目标图片槽位不在当前页面：请回到对应页面后再点「应用」' }
  try {
    const file = dataUrlToFile(candidate.dataUrl, `illustration-${candidate.id}.png`)
    const result = await target.apply(file, candidate)
    if (result === false) return { ok: false, message: '槽位没有接受这张图（原因见当前页面提示）' }
    return { ok: true }
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) }
  }
}
