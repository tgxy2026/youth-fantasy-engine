/**
 * 表格页签的**导入 / 导出 / 清空**（从 `TableSheet.tsx` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 【为什么拆】`TableSheet.tsx` 在 3.8.0 收官后仍有 1070 行。这里收的是「菜单项 + CSV / 资料包 /
 *   批量导入 / 清空」这几条数据出入口 —— 它们只依赖表格模型与字段真源，与视图结构无关。
 *
 * 🔴 搬动时逐条保住的红线：
 *   · 导出用 `sortedRows`（屏幕上的视图，含未保存草稿），不是裸库 `rows`；
 *   · CSV 只对**自有格式**承诺无损：多维候选铺平、图片与附件不在里面，必须如实提示；
 *   · 资料包导入先校验、再预览确认、最后才动库；页签不一致要额外问一次；
 *   · 清空必须串行 await，失败如实报数（不能界面清空、库里残留）；
 *   · 母表（章节总表）不提供导入导出。
 */
import { useMemo } from 'react'
import type { TableRow, TabDef } from '@/lib/types'
import { addCustomItem, deleteTableRow } from '@/lib/db'
import type { AtlasColumn } from '@/lib/atlas/columns'
import type { AtlasSchemaConfig, CustomFieldType } from '@/lib/atlas/types'
import { ATLAS_FIELD_TYPE_LABEL } from '@/lib/atlas/values'
import { atlasCategoryOptions, atlasDisplayValue } from '@/lib/atlas/schema'
import {
  buildAtlasPackage, parseAtlasPackage, previewAtlasImport, typeLabelsOf,
} from '@/lib/atlas/packageIO'
import { exportRowsCsv } from '@/lib/storage/tableIO'
import { downloadBlob } from '@/lib/storage/zip'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import type { MoreMenuItem } from '@/components/sheets/TableMoreMenu'
import type { AtlasPackage } from '@/lib/atlas/packageIO'
import { FileDown, FileUp } from 'lucide-react'

type Args = {
  tab: TabDef
  rows: TableRow[]
  setRows: (action: TableRow[] | ((prev: TableRow[]) => TableRow[])) => void
  setDrafts: (action: Record<string, Record<string, string>> | ((prev: Record<string, Record<string, string>>) => Record<string, Record<string, string>>)) => void
  /** 屏幕上的视图（已排序 + 已并入草稿）—— 导出必须与它一致 */
  sortedRows: TableRow[]
  effectiveColumns: AtlasColumn[]
  atlasConfig: AtlasSchemaConfig | null
  isAtlasCapable: boolean
  isMaster: boolean
  importAtlasPackage: (pkg: AtlasPackage) => Promise<{
    added: number
    createdFields: number
    reusedFields: number
    strippedImages: number
    totalImages: number
    failed: number
    failure: string
  }>
  beginOperation: () => { projectId: string; current: () => boolean; assertCurrent: () => void }
  /** 列显示名（模板显示名 → 字段名 → 别名 → 存储键） */
  colLabelOf: (col: AtlasColumn) => string
  setShowImport: (open: boolean) => void
}

export function useTableSheetIO({
  tab, rows, setRows, setDrafts, sortedRows, effectiveColumns, atlasConfig,
  isAtlasCapable, isMaster, importAtlasPackage, beginOperation, colLabelOf, setShowImport,
}: Args) {
  /**
   * 自定义字段的**类型信息**（存储键 → 类型 / 单位）—— CSV 导入回导用（3.1.3 · R09）。
   * 导出写的是给人看的值（多选→顿号、布尔→是/否、带单位数字→"18 级"），
   * 导入时必须按这份类型表还原成库里存的值，否则控件全部回显不出来。
   */
  const atlasFieldTypes = useMemo(() => {
    const out: Record<string, { customType?: CustomFieldType; unit?: string }> = {}
    for (const c of effectiveColumns) {
      if (!c.atlasField) continue
      out[c.name] = { customType: c.atlasField.customType, unit: c.atlasField.unit }
    }
    return out
  }, [effectiveColumns])

  /**
   * 导出本表为 CSV（UTF-8 BOM，Excel 直接打开不乱码）。
   * 🔴 用 `sortedRows` 而不是 `rows`（2026-10-02 六维审计 P2）：它才是屏幕上这份视图 ——
   *    与表格排序一致、且已并入未保存草稿。旧实现导出的是裸库数据：作者刚改完还没保存就导出，
   *    导出的文件里**看不到自己的改动**，而屏幕上明明有。
   * 🔴 3.1.3：列清单走 `effectiveColumns`（含自定义字段），列头用**字段名**（不暴露 cf_ 键），
   *    自定义字段的值按显示形态导出（多选→顿号、布尔→是/否）；内置列一律原值，否则导不回来。
   */
  const exportCsv = () => {
    const columns = effectiveColumns.map(col => ({ name: col.name, label: colLabelOf(col) }))
    const textOf = (name: string, raw: string) => {
      const col = effectiveColumns.find(c => c.name === name)
      return col?.atlasField ? atlasDisplayValue(col.atlasField, raw) : raw
    }
    const csv = exportRowsCsv(tab, sortedRows, { columns, textOf })
    downloadBlob(`${tab.name}.csv`, new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' }))
    // 🔴 3.1.3 · R09（主人 2026-10-19 拍板）：只对**自有格式**承诺无损。
    //    CSV 是给 Excel 看的通用交换格式 —— 多维候选会被铺成一段纯文本、主图与附件根本不在里面、
    //    换行以外的排版还原不回来。导出后必须把这条边界说出来，
    //    否则作者会以为"导出的 CSV 就是完整备份"，换台机器导回来才发现少了东西。
    showToast(
      isAtlasCapable
        ? `已导出 CSV（${sortedRows.length} 条）· 通用交换格式：多维候选与主图不在里面，要完整保真请用「导出资料包」`
        : `已导出 CSV（${sortedRows.length} 条）· 只保文字：多维值按顿号铺平，格式与附件不跟着走`,
      'info', 6000,
    )
  }

  /**
   * 图鉴资料包 · 导出（方案 §8.2）：字段定义 + 全部条目 + 主图。
   * 🔴 用 `sortedRows`（含未保存草稿），与 CSV 同口径 —— 作者看到什么就带走什么。
   */
  const exportAtlasPackage = () => {
    const pkg = buildAtlasPackage(tab, atlasConfig, sortedRows)
    downloadBlob(
      `${tab.name}-图鉴资料包.json`,
      new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' }),
    )
    showToast(`已导出 ${pkg.rows.length} 条（自定义字段 ${pkg.schema.fields.length} 个）`, 'success')
  }

  /**
   * 图鉴资料包 · 导入（方案 §8.3）：**先校验、再预览确认、最后才动库**。
   * 不完整/超限的包在动目标项目之前就被拒绝；页签不一致会额外问一次。
   */
  const importAtlasPackageFile = async (file: File) => {
    let owner: ReturnType<typeof beginOperation>
    try { owner = beginOperation() } catch { return }
    let text: string
    try {
      text = await file.text()
    } catch {
      if (owner.current()) showToast('文件读取失败', 'error')
      return
    }
    if (!owner.current()) return
    const r = parseAtlasPackage(text)
    if (!r.ok) { showToast(r.reason, 'error'); return }

    if (r.pkg.tabId !== tab.id) {
      const go = await confirmDialog({
        title: '页签不一致',
        message: `这份资料包来自「${r.pkg.tabName}」，当前页签是「${tab.name}」。\n\n继续导入会把它的字段与条目并入当前页签（不会删除现有内容），确定吗？`,
        danger: true,
      })
      if (!go) return
      if (!owner.current()) return
    }

    const p = previewAtlasImport(r.pkg, atlasConfig, atlasCategoryOptions(tab))
    // 这份包涉及哪些字段类型：单选 / 多选导入后需要配选项，作者提前知道能少一次意外
    const pkgTypes = typeLabelsOf(r.pkg.schema.fields)
    const typeNote = pkgTypes.length > 0
      ? `（类型：${pkgTypes.map(t => ATLAS_FIELD_TYPE_LABEL[t]).join(' / ')}）`
      : ''
    // 🔴 R08：名字撞车但定义不同的字段会另建并改名 —— **导入前**就要说清楚，
    //    否则导完凭空多一个「食性（2）」，作者只会以为是 bug。
    const conflictNote = p.conflicts.length > 0
      ? `\n\n有 ${p.conflicts.length} 个字段与现有字段同名但定义不同，不会硬合并，将「另建并改名」：${p.conflicts.slice(0, 3).map(c => `「${c.label}」→「${c.label}（新）」(${c.reason})`).join('；')}`
      : ''
    const catNote = p.unknownCategories.length > 0
      ? `\n\n类别值里有 ${p.unknownCategories.length} 个目标表还没有（${p.unknownCategories.slice(0, 3).join('、')}${p.unknownCategories.length > 3 ? '…' : ''}）—— 导入后会自动登记成「类别」列的自定义选项，不会丢值。`
      : ''
    // 🔴 3.6.0 · H1：包里适用类别为空的字段 —— 原样保留（不静默改成「不限类别」），但必须提前说清楚它不会显示
    const scopeNote = p.emptyScopeFields.length > 0
      ? `\n\n有 ${p.emptyScopeFields.length} 个字段的「适用类别」是空的（${p.emptyScopeFields.slice(0, 3).join('、')}${p.emptyScopeFields.length > 3 ? '…' : ''}）—— 导入后表格里可见，图鉴与详情里不会显示。这个空范围会按原样保留，不会自动改成「不限类别」；需要的话可在字段设置里手动放宽。`
      : ''
    const ok = await confirmDialog({
      title: '导入图鉴资料包',
      message: `将导入 ${p.rows} 条条目；字段：复用 ${p.reusedFields} 个、新建 ${p.createdFields} 个${typeNote}；其中 ${p.images} 条带主图。\n\n导入只「新增」、不覆盖现有条目；图片受项目容量限制（装不下会跳过图片并在结果里说明）。${catNote}${conflictNote}${scopeNote}`,
    })
    if (!ok) return
    if (!owner.current()) return

    try {
      const res = await importAtlasPackage(r.pkg)
      owner.assertCurrent()
      // 未知类别值登记为「类别」列的自定义选项 —— 否则行内下拉显示空白，作者会以为值丢了
      for (const v of p.unknownCategories) {
        owner.assertCurrent()
        try { await addCustomItem(tab.id, '类别', v) } catch { /* 登记失败不影响条目本身 */ }
        owner.assertCurrent()
      }
      const strip = res.strippedImages > 0 ? `；容量不足，有 ${res.strippedImages} 条图片未导入` : ''
      // 🔴 R11：如实报"部分成功"—— 已入库的已并入列表，失败的那几条没进来；
      //    同一份包再导一次只会补上缺的（条目 id 由包指纹算出，重试幂等，不会翻倍）。
      const partial = res.failed > 0 ? `；${res.failed} 条落库失败（${res.failure}）—— 已导入的已在列表里，可再导一次补齐` : ''
      const level = res.failed > 0 ? 'error' : (strip ? 'error' : 'success')
      showToast(`已导入 ${res.added} 条，新建字段 ${res.createdFields} 个${strip}${partial}`, level)
    } catch (e) {
      if (!owner.current()) return
      showToast('导入失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    }
  }

  /**
   * 「导入导出」菜单的项（3.1.2 B 条起；2026-10-18 起菜单里**只剩导入/导出**）。
   * 母表（章节总表）不提供导入导出 —— 它的行由各卷台账驱动，手填会打架，故整份菜单为空 ⇒ 组件自动不渲染。
   *
   * 🔴 「清空全部」已从这个菜单里挪出去（见 `canClear`）：它一在里面，菜单就只能叫「更多」，
   *    而主人反馈「点开才知道是导入导出」。现在菜单永远只有导入导出 ⇒ 按钮名可以如实叫「导入导出」，
   *    清空变成旁边一个**常态中性、hover 才红**的图标键（危险色不常驻，见项目红线）。
   */
  const moreItems: MoreMenuItem[] = isMaster ? [] : [
    {
      key: 'import',
      label: '批量导入',
      icon: <FileDown size={13} />,
      title: '批量导入：粘贴表格 / CSV / 纯文本并上传文件；散文式设定可用「AI 智能拆分」自动解析成多条',
      onClick: () => setShowImport(true),
    },
    {
      key: 'export',
      label: '导出 CSV',
      icon: <FileUp size={13} />,
      title: '导出本表数据为 CSV（Excel 可直接打开）· 通用交换格式，多维候选与图片不在里面',
      onClick: exportCsv,
    },
  ]

  /** 只有人物关系 / 历史事件支持清空（与原来菜单项的可见条件逐字一致，功能不增减） */
  const canClear = ['relations', 'history'].includes(tab.id) && rows.length > 0

  /**
   * 清空本表全部记录。
   * 🔴 串行 await（2026-10-10 六维审计）：原先 forEach + void 是**并发发起且不等待**，
   *    失败被静默吞掉 ⇒ 界面已清空、库里可能残留（重开这一页它们又冒出来）。
   */
  const clearAll = async () => {
    if (!await confirmDialog({ title: `清空「${tab.name}」`, message: `确定清空「${tab.name}」中所有 ${rows.length} 条记录？`, danger: true })) return
    let failedCount = 0
    for (const row of rows) {
      try { await deleteTableRow(row.id) } catch { failedCount++ }
    }
    setRows([])
    setDrafts({})
    if (failedCount) showToast(`有 ${failedCount} 条没能删掉（其余已清除）—— 请再试一次`, 'error')
  }

  return { atlasFieldTypes, exportCsv, exportAtlasPackage, importAtlasPackageFile, moreItems, canClear, clearAll }
}
