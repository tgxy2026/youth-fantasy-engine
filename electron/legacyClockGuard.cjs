/**
 * 旧版整库（data.json）与 v3 分域库的「谁更新」判定（3.8.2 真机点验抽出）。
 *
 * 为什么单独成文件：这段判定直接决定「加载哪份数据」，写错就是要么静默丢新稿、
 * 要么把正常用户锁在门外。抽成纯函数后用极端时钟值逐条钉住。
 *
 * 判据：
 *   · 旧文件 savedAt 在**未来 >5 分钟** ⇒ 系统时钟被改过/回拨过，无法可靠比较 ⇒
 *     `clock-uncertain`：**锁写盘并要求人确认**（宁可让人选，也不静默丢任何一边）。
 *   · 旧文件 savedAt 比 v3 最近写入晚 >5 秒 ⇒ `prefer-legacy`（降级期间写过新内容）。
 *   · 其余 ⇒ `ignore`（用 v3）。
 */

const FUTURE_TOLERANCE_MS = 5 * 60 * 1000
const NEWER_TOLERANCE_MS = 5000

/**
 * @param {{ legacySavedAt:number, v3Latest:number, now:number, hasStores:boolean }} input
 * @returns {'ignore'|'prefer-legacy'|'clock-uncertain'}
 */
function classifyLegacy({ legacySavedAt, v3Latest, now, hasStores }) {
  if (!hasStores) return 'ignore'
  const saved = Number(legacySavedAt) || 0
  const latest = Number(v3Latest) || 0
  const current = Number(now) || Date.now()
  if (saved > current + FUTURE_TOLERANCE_MS) return 'clock-uncertain'
  if (saved > latest + NEWER_TOLERANCE_MS) return 'prefer-legacy'
  return 'ignore'
}

module.exports = { classifyLegacy, FUTURE_TOLERANCE_MS, NEWER_TOLERANCE_MS }
