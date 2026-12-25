// ============ 描写素材库 · 设置读写（4.1.1）============
//
// 全局设置存 `ai.proseLibrary`（仅 5 个字段：enabled / dir / maxCards / maxChars / localOnly）。
// 🔴 只存路径与参数：卡片与索引永远不写进引擎数据文件、作品数据、.yfe 导出、云同步。
// 🔴 总开关出厂默认关（enabled:false）—— 不打开就不出现在任何写作提示词里。
import * as db from '@/lib/db'
import { normalizeSettings, DEFAULTS, LIMITS, type ProseSettings } from '../../../shared/proseLibrary.mjs'

export const PROSE_SETTINGS_KEY = 'ai.proseLibrary'

export const PROSE_DEFAULTS: ProseSettings = normalizeSettings(DEFAULTS)

/** 读设置；任何异常 / 脏值逐项回退默认值（读不出来绝不能把写作链路带崩） */
export async function getProseSettings(): Promise<ProseSettings> {
  try {
    const raw = await db.getMeta<Partial<ProseSettings> | null>(PROSE_SETTINGS_KEY, null)
    return normalizeSettings(raw)
  } catch {
    return { ...PROSE_DEFAULTS }
  }
}

/** 保存设置（逐项归一化后落库）；返回归一化后的实际值 */
export async function saveProseSettings(patch: Partial<ProseSettings>): Promise<ProseSettings> {
  const cur = await getProseSettings()
  const next = normalizeSettings({ ...cur, ...patch })
  await db.setMeta(PROSE_SETTINGS_KEY, next)
  return next
}

export { LIMITS as PROSE_LIMITS, DEFAULTS as PROSE_CONTRACT_DEFAULTS }
export type { ProseSettings }