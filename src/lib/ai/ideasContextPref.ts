/**
 * 灵感素材 · 本次不带「未用」条的会话级偏好（4.0 · Phase D · D-3）
 *
 * 【口径】`aiContext.ts` 默认会把 `灵感素材` 表随项目资料带入（AUTHOR_SIDE_TABS 里，
 *   角色视角排除）。续写 / 创意类入口允许作者**显式**勾选「本次不带未用灵感素材」——
 *   只影响本次会话（sessionStorage + 内存兜底），**不写库、不落项目设置**；关掉软件即失效。
 * 【范围】只过滤 状态=未用 的行（见 contextSections.sectionOf 的 excludeUnusedIdeas）。
 */
const KEY = 'yfe:exclude-unused-ideas'
let memoryValue: boolean | null = null

export function readExcludeUnusedIdeas(): boolean {
  try {
    const raw = sessionStorage.getItem(KEY)
    if (raw === '1') return true
    if (raw === '0') return false
  } catch { /* 无 sessionStorage 的环境回退内存 */ }
  return memoryValue === true
}

export function writeExcludeUnusedIdeas(v: boolean): void {
  memoryValue = v
  try { sessionStorage.setItem(KEY, v ? '1' : '0') } catch { /* 忽略 */ }
}
