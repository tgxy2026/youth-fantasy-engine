// ============ 表格自动编号（单一来源） ============
// 「编号」列的续号规则原先只写在 TableSheet 内部；1.9.1「设定补登」也要往设定表写新行，
// 若各写一套必然漂移，故抽成共享模块，两处共用同一规则。
import type { TableRow, TabDef } from '@/lib/types'

/** 需要自动编号的页签分组（世界构建 / 创作管理 / 运营维护）。这些分组的「编号」列在新增行时自动续号。 */
export const AUTONUM_GROUPS = new Set(['世界构建', '创作管理', '运营维护'])

/** 各表编号前缀（与 schema 的 codeRule 一致）；空表新增行时使用默认前缀 */
const CODE_PREFIX: Record<string, string> = {
  nations: 'N', geography: 'G', races: 'R', items: 'I', history: 'H', terms: 'T',
  foreshadow: 'F', subplots: 'LINE', secrets: 'S', changelog: 'C', ideas: 'IDEA',
  geomaps: 'MAP',
  // ⚠️ 「其他设定」（misc-settings）**不在此表**，是有意的：它在 2026-09-20 晚间改成了
  // **卡片型**，而卡片表一律没有「编号」列（角色卡 / 分卷大纲 / 章节细纲都没有）。
  // 原先给它登记过 'MISC'，是表格时代的事；留着只会是一条永远取不到的死配置。
}

/** 层次化子编号与顶层自动编号的上下文选项 */
export interface AutoCodeHierarchy {
  /** 自引用父级列名（如 '上级' / '层级归属'）；提供时扫描顶层编号会跳过带父级且形如 `xxx-NNN` 的子行 */
  parentCol?: string | null
  /** 新增条目的父级名称（取自 data[parentCol]）；能在 rows 中匹配到父级行时，生成 `${父级编号}-${NNN}` */
  parentName?: string
  /** 主显示列名（如 '名称' / '事件名称'），默认 '名称' */
  displayCol?: string
}

/** 从表定义中提取自引用父级列名（如《国家势力》的「上级」、《地理风物》的「层级归属」）。 */
export function findSelfParentCol(tab: Pick<TabDef, 'id' | 'columns'>): string | null {
  return tab.columns?.find(c => c.type === 'tableRef' && c.refTab === tab.id)?.name ?? null
}

/** 读取某行某列的当前值（未落盘草稿优先于已保存值），去首尾空白。 */
function cellValue(row: TableRow, col: string, drafts: Record<string, Record<string, string>>): string {
  const v = drafts[row.id]?.[col] ?? row.data[col] ?? ''
  return typeof v === 'string' ? v.trim() : String(v).trim()
}

/**
 * 计算某父级下的下一个子条目编号：`${parentCode}-${三位序号}`，**优先补最小的未使用正整数**。
 *
 * - 已有 `G0001-001`、`G0001-003` → 返回 `G0001-002`（修复原 `siblingCount + 1` 删中间项撞号）
 * - 仅扫描直接子级形态（`${parentCode}-纯数字`），孙级 `G0001-001-001` 不干扰父级直接子序号
 * - 原值与未落盘草稿值都算已占用
 */
export function nextChildCode(
  parentCode: string,
  rows: TableRow[],
  drafts: Record<string, Record<string, string>> = {},
  codeCol = '编号',
): string {
  const prefix = `${parentCode.trim()}-`
  const used = new Set<number>()
  for (const r of rows) {
    const orig = ((r.data[codeCol] ?? '') as string).trim()
    const draft = ((drafts[r.id]?.[codeCol] ?? '') as string).trim()
    for (const raw of [orig, draft]) {
      if (!raw || !raw.startsWith(prefix)) continue
      const tail = raw.slice(prefix.length)
      if (/^\d+$/.test(tail)) {
        const n = parseInt(tail, 10)
        if (n >= 1) used.add(n)
      }
    }
  }
  let n = 1
  while (used.has(n)) n++
  return `${prefix}${String(n).padStart(3, '0')}`
}

/**
 * 计算某表「编号」列的下一个自动编号：**补最小的空号**（2026-09-29 改）。
 *
 * - 若传入 `hierarchy.parentName` 且在同表中匹配到父级行（含同批已创建行），
 *   按 `${父级编号 || 父级名称}-${三位序号}` 补最小未使用正整数；
 * - 否则沿用平铺流水号规则（顺序补缺）：
 *   - 0001~0005 全在 → 0006
 *   - 删掉末尾 0005 → 新增仍是 0005（补末尾空位）
 *   - 删掉中间 0003 → 新增是 0003（补中间缺口）
 * - 混用层级子编号（如 `G0001-001` 或父级无编号回退的 `北域-001`）时，自动跳过子编号，
 *   避免干扰顶层前缀沿用与流水号续号。
 *
 * @param drafts 未落盘的草稿值优先于已保存值；不传则只读已保存数据
 */
export function nextAutoCode(
  tabId: string,
  rows: TableRow[],
  drafts: Record<string, Record<string, string>> = {},
  codeCol = '编号',
  hierarchy?: AutoCodeHierarchy,
): string {
  const parentName = hierarchy?.parentName?.trim() ?? ''
  if (parentName) {
    const displayCol = hierarchy?.displayCol ?? '名称'
    const parentRow = rows.find(r => cellValue(r, displayCol, drafts) === parentName)
    if (parentRow) {
      const parentCode = cellValue(parentRow, codeCol, drafts)
      const base = parentCode || parentName
      return nextChildCode(base, rows, drafts, codeCol)
    }
  }

  const prefix = CODE_PREFIX[tabId] ?? ''
  const parentCol = hierarchy?.parentCol ?? null
  const used = new Set<number>()
  const rowPrefixes = new Set<string>()
  for (const r of rows) {
    const hasParent = parentCol ? cellValue(r, parentCol, drafts).length > 0 : false
    // 🔴 原值与草稿值**都算已占用**：草稿还没落库，库里那个编号仍然占着。
    //    只按草稿算会把库里的编号「释放」掉 —— 新增行就可能抢用别人正在改的那个号。
    const orig = ((r.data[codeCol] ?? '') as string).trim()
    const draft = ((drafts[r.id]?.[codeCol] ?? '') as string).trim()
    for (const raw of [orig, draft]) {
      if (!raw) continue
      // 跳过子条目编号（如 `G0001-001`、`北域-001`），避免干扰顶层前缀与序号
      if (hasParent && /-\d+$/.test(raw)) continue
      const m = raw.match(/^(\D*)(\d+)$/)
      if (m) {
        if (m[1].endsWith('-') && !prefix.endsWith('-')) continue
        rowPrefixes.add(m[1])
        used.add(parseInt(m[2], 10))
      }
    }
  }
  // 前缀沿用：用户把整表编号改成了自定义前缀（如「北域001」）时，新增行应跟随表内前缀，
  // 而不是回到出厂默认（旧版这里是个永假的死分支 —— 默认前缀非空，`if (!usedPrefix)` 永不成立）。
  // 表内前缀不一致（混用）时退回出厂默认，由重复校验兜底。
  const usedPrefix = rowPrefixes.size === 1 ? [...rowPrefixes][0] : prefix
  let n = 1
  while (used.has(n)) n++
  return usedPrefix + String(n).padStart(4, '0')
}

/**
 * 按页签定义与待插入行数据计算自动编号（UI 子条目与所有 MCP 写入入口的单一来源）。
 * 自动识别自引用父级列（`上级` / `层级归属`）与主显示列（`名称` / `事件名称`）。
 */
export function nextAutoCodeForTab(
  tab: Pick<TabDef, 'id' | 'displayCol' | 'columns'>,
  rows: TableRow[],
  data: Record<string, string> = {},
  drafts: Record<string, Record<string, string>> = {},
  codeCol = '编号',
): string {
  const parentCol = findSelfParentCol(tab)
  const parentName = parentCol ? (data[parentCol] ?? '').trim() : ''
  return nextAutoCode(tab.id, rows, drafts, codeCol, {
    parentCol,
    parentName: parentName || undefined,
    displayCol: tab.displayCol ?? '名称',
  })
}
