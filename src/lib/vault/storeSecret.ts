/**
 * 保存配置时的凭证收口（Phase S1-2/S1-3）
 *
 * 统一规则：**有明文就写进 vault 并清空明文字段**；没有明文但已有引用就保留引用；
 * 两者都没有就什么都不加。写入失败**抛出**（不静默退回明文），由界面如实提示。
 */
import { vault } from './index'
import { maskSecret } from './refs'

export interface StashedSecret {
  secretRef?: string
  keyMask?: string
}

export async function stashSecret(
  ref: string,
  plain: string | undefined | null,
  existing?: { secretRef?: string; keyMask?: string } | null,
): Promise<StashedSecret> {
  const value = String(plain ?? '')
  if (value.trim()) {
    const st = await vault.status()
    if (!st.available) {
      // Node 单测 / 无安全存储的非浏览器环境：保持旧行为（内存库，不产生导出物）
      if (typeof window === 'undefined') return {}
      throw new Error(`凭证加密保存失败：${st.reason ?? '当前环境没有可用的凭证仓'}`)
    }
    const r = await vault.set(ref, value)
    if (!r.ok) throw new Error(`凭证加密保存失败：${r.error ?? '未知错误'}（配置未保存，明文没有被写回）`)
    const pv = await vault.preview(ref)
    return { secretRef: ref, keyMask: pv.ok ? (pv.mask ?? maskSecret(value)) : maskSecret(value) }
  }
  if (existing?.secretRef) {
    return { secretRef: existing.secretRef, ...(existing.keyMask ? { keyMask: existing.keyMask } : {}) }
  }
  return {}
}
