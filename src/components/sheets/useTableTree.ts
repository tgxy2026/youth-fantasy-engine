/**
 * 表格页签的 **自引用层级树**（从 `useTableSheetModel.ts` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 【为什么拆】国家势力·上级 / 地理风物·层级归属这类「同一表内的上下级隶属」需要把表格
 *   渲染成可折叠的树：折叠状态、层级顺序、子条目补号是独立的一小组纯计算 + 一个持久化偏好。
 *
 * 🔴 搬动时保住的红线：
 *   · 折叠状态**按页签记忆**（`table-collapsed:<tabId>`），存的是「已折叠的行 id」；
 *     行被删除后留下的 id 无害（新行 id 不复用）；
 *   · 建树必须防环（异常数据也不会死循环）；
 *   · 子条目编号 = 父级编号 + `-NNN`，父级顺序自动编号规则不变；
 *   · 新增子条目后强制展开（`setCollapsed(new Set())`），否则作者看不到刚建的行。
 */
import { useMemo } from 'react'
import type { TableRow, TabDef } from '@/lib/types'
import { getCurrentProjectId, saveTableRow } from '@/lib/db'
import { AUTONUM_GROUPS } from '@/lib/ai/autoCode'
import { uid } from '@/lib/app/id'
import { usePersistedSet } from '@/lib/settings/uiPrefs'

type DraftMap = Record<string, Record<string, string>>

type Args = {
  tab: TabDef
  /** 已并入草稿 + 列筛选后的行（树的输入必须是视图真正显示的那批） */
  filteredRows: TableRow[]
  drafts: DraftMap
  rows: TableRow[]
  codeCol: string | undefined
  setRows: (action: TableRow[] | ((prev: TableRow[]) => TableRow[])) => void
}

export function useTableTree({ tab, filteredRows, drafts, rows, codeCol, setRows }: Args) {
  /**
   * 自引用父级列（同一表内的上下级隶属）：国家势力·上级 / 地理风物·层级归属。
   * 检测到即把表格渲染成可折叠的树（缩进 + 折叠箭头），并提供「在其下新增子条目」。
   */
  const parentCol = useMemo(
    () => (tab.columns?.find(c => c.type === 'tableRef' && c.refTab === tab.id)?.name) ?? null,
    [tab],
  )
  // 树折叠状态**按页签记忆**（见 lib/uiPrefs）：国家势力的层级、历史事件的上下级
  // 各记各的；切到别的表不会继承上一个表的折叠。存的是「已折叠的行 id」，
  // 空集合 = 全展开 = 首次安装的默认观感。行被删除后留下的 id 无害（新行 id 不复用）。
  const [collapsed, setCollapsed] = usePersistedSet(`table-collapsed:${tab.id}`)
  const toggleCollapse = (id: string) =>
    setCollapsed(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n })

  // 树形层级计算（仅当存在自引用父级列时）
  const tree = useMemo(() => {
    if (!parentCol) return null
    const dCol = tab.displayCol ?? '名称'
    const nameOf = (r: TableRow) => ((drafts[r.id]?.[dCol] ?? r.data[dCol] ?? '') as string).trim()
    const parentOf = (r: TableRow) => ((drafts[r.id]?.[parentCol] ?? r.data[parentCol] ?? '') as string).trim()
    const byName = new Map<string, TableRow>()
    for (const r of filteredRows) {
      const n = nameOf(r)
      if (n && !byName.has(n)) byName.set(n, r)
    }
    const childrenByRowId = new Map<string, TableRow[]>()
    for (const r of filteredRows) {
      const p = parentOf(r)
      if (!p) continue
      const pr = byName.get(p)
      if (!pr) continue // 父级不在本表名称中 → 视为根
      const arr = childrenByRowId.get(pr.id) ?? []
      arr.push(r); childrenByRowId.set(pr.id, arr)
    }
    const descendantNames = (rowId: string, acc: Set<string>) => {
      for (const k of childrenByRowId.get(rowId) ?? []) {
        const n = nameOf(k); if (n) acc.add(n)
        descendantNames(k.id, acc)
      }
    }
    const order: { row: TableRow; depth: number; hasChildren: boolean }[] = []
    const visited = new Set<string>()
    const walk = (r: TableRow, depth: number) => {
      if (visited.has(r.id)) return // 防环（异常数据时也不会死循环）
      visited.add(r.id)
      const kids = childrenByRowId.get(r.id) ?? []
      order.push({ row: r, depth, hasChildren: kids.length > 0 })
      if (!collapsed.has(r.id)) for (const k of kids) walk(k, depth + 1)
    }
    for (const r of filteredRows) {
      const p = parentOf(r)
      if (!p || !byName.has(p)) walk(r, 0) // 根节点
    }
    return { order, childrenByRowId, descendantNames, nameOf }
  }, [parentCol, tab.displayCol, filteredRows, drafts, collapsed])

  const bodyRows: { row: TableRow; depth: number; hasChildren: boolean }[] =
    parentCol && tree ? tree.order : filteredRows.map(r => ({ row: r, depth: 0, hasChildren: false }))

  /** 在指定父级下新增子条目：新建一行并预置父级列，落库即生效 */
  const addChild = (parentName: string) => {
    if (!parentCol) return
    const dCol = tab.displayCol ?? '名称'
    const parentOf = (r: TableRow) => ((drafts[r.id]?.[parentCol] ?? r.data[parentCol] ?? '') as string).trim()
    const nameOf = (r: TableRow) => ((drafts[r.id]?.[dCol] ?? r.data[dCol] ?? '') as string).trim()
    const data: Record<string, string> = {}
    tab.columns!.forEach(col => { data[col.name] = '' })
    data[parentCol] = parentName
    if (codeCol && AUTONUM_GROUPS.has(tab.group)) {
      // 子条目编号 = 父级编号 + "-NNN"（如 N0001 → N0001-001）；父级顺序自动编号规则不变
      const parentRow = rows.find(r => nameOf(r) === parentName)
      const parentCode = parentRow ? ((drafts[parentRow.id]?.[codeCol] ?? parentRow.data[codeCol] ?? '') as string).trim() : ''
      const base = parentCode || parentName
      const siblingCount = rows.filter(r => parentOf(r) === parentName).length
      data[codeCol] = `${base}-${String(siblingCount + 1).padStart(3, '0')}`
    }
    const row: TableRow = { id: uid(), projectId: getCurrentProjectId(), tabId: tab.id, data, order: rows.length, createdAt: Date.now() }
    void saveTableRow(row)
    setRows([...rows, row])
    setCollapsed(() => new Set<string>()) // 确保父级处于展开态，子条目立即可见
  }

  return { parentCol, collapsed, toggleCollapse, tree, bodyRows, addChild }
}
