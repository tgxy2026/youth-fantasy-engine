/**
 * 表格页签的 **AI 写回链路**（从 `useTableSheetModel.ts` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 【为什么拆】3.8.0 收官后 `useTableSheetModel.ts` 仍是 1162 行。AI 写回（建行补全 /
 *   补全本行 / 批量整理）自带 3 段基准复核与逐值类型校验，占 ~300 行，且与视图状态无关。
 *
 * 🔴 搬动时逐条保住的红线（原文照搬，不改判据）：
 *   · **R12 基准复核**：生成期间字段定义 / 行内容变过 ⇒ 本次结果作废，绝不拿旧清单写新库；
 *   · 未知键不再默默当普通草稿写进去；自定义字段先过 `coerceAiValue`，失败如实报数；
 *   · 整理 / 导入逐行落库，中途失败时**已成功的行先并入内存再抛**（避免"库里有、界面没有"）；
 *   · 编号在循环内累加计算，多行不会拿到同一个编号。
 */
import { useCallback, useMemo, type SetStateAction } from 'react'
import type { AiModeTag, TableRow, TabDef } from '@/lib/types'
import { markAiRecord } from '@/lib/ai/aiOrigin'
import { getCurrentProjectId, saveTableRow } from '@/lib/db'
import { AUTONUM_GROUPS, nextAutoCodeForTab } from '@/lib/ai/autoCode'
import { loadAtlasAiWriteTargets, type AtlasAiWriteTargets } from '@/lib/ai/atlasContext'
import { aiWriteFieldsOf, fieldHintForAI } from '@/lib/templates/consumers'
import { guardTabWrite } from '@/lib/templates/migrationGuard'
import { coerceAiValue } from '@/lib/atlas/values'
import { uid } from '@/lib/app/id'
import { captureCandidateOwner } from '@/lib/ai/candidateContext'
import { useAiWriteBasis } from '@/components/templates/useSheetTemplate'
import { showToast } from '@/components/dialogs/dialogs'
import type { EffectiveTemplate } from '@/lib/templates/types'
import type { TemplateField } from '@/lib/ai'

/** 与 `beginRecordOperation()` 的返回结构一致（只用到这三项） */
type OperationOwner = { projectId: string; current: () => boolean; assertCurrent: () => void }

type Args = {
  tab: TabDef
  /** 仅「编号」列参与锁定与自动补号；「章节号」由系统生成，不在校验范围 */
  codeCol: string | undefined
  rows: TableRow[]
  rowsRef: { current: TableRow[] }
  drafts: Record<string, Record<string, string>>
  setRows: (action: SetStateAction<TableRow[]>) => void
  /** 写入草稿（含「发生时间 → 结束时间」跟随规则，由模型侧实现）；AI 写回时跳出手动编辑守卫 */
  setCellDraft: (rowId: string, colName: string, value: string, opts?: { skipAiGuard?: boolean }) => void
  /** 把 AI 写入草稿的字段来源记进该行草稿补丁（保存时随行落库） */
  markDraftFields: (rowId: string, keys: readonly string[], mode: AiModeTag) => void
  setShowFill: (open: boolean) => void
  setFillRow: (row: TableRow | null) => void
  /** 按存储键找自定义字段定义（内置列返回 null） */
  atlasFieldOf: (key: string) => Parameters<typeof coerceAiValue>[0] | null
  beginOperation: () => OperationOwner
  /** `purpose:'aiWrite'` 的解析结果（AI 输出目标） */
  aiWriteTemplate: EffectiveTemplate
  /** 补全 / 整理任一弹窗是否打开（生成期基准从打开那一刻记账） */
  writeOpen: boolean
  /** 整理完成后的页面级联动（人物关系分组展开等），由视图侧决定 */
  onOrganizeCreated?: (created: TableRow[]) => void
  /** 4.1.0 短篇小说合集：AI 新建的行必须归属当前篇目（无公共层）；未选篇目时拒绝写入 */
  pieceScoped?: boolean
  pieceId?: string
}

export function useTableAiWriteback({
  tab, codeCol, rows, rowsRef, drafts, setRows, setCellDraft, markDraftFields, setShowFill, setFillRow,
  atlasFieldOf, beginOperation, aiWriteTemplate, writeOpen, onOrganizeCreated, pieceScoped = false, pieceId = '',
}: Args) {
  /**
   * 🔴 AI 的**输出目标**按 `purpose:'aiWrite'` 独立解析（3.1.3 · R12）：只看 `aiWritable`、
   *    不看 `tableVisible`（隐藏列＝不占地方，≠ 不许 AI 写）。
   * 3.2.0 · WT0-4：改从有效模板取 —— 内置＝`source==='builtin'`，自定义＝已筛过 `aiWritable` 的投影。
   */
  const aiFieldTargets = useMemo(() => aiWriteFieldsOf(aiWriteTemplate), [aiWriteTemplate])
  // WT2 生成期基准：弹窗打开那一刻的写回语义摘要（见 `useAiWriteBasis` 头注）
  const aiGenBasisRef = useAiWriteBasis(writeOpen, aiWriteTemplate.semanticDigest)

  /**
   * 交给 AI 的字段清单（AI 新增 / 补全本行 / 整理共用同一份）。
   * 3.1.3：包含自定义字段，但只收 `aiWritable` 的 —— 作者在「字段设置」里关掉「允许 AI 填写」之后，
   * 这个字段就不再是输出目标（模型看不到它，也就不会去编它的值）。
   * 🔴 R12：自定义字段把**类型 / 单位 / 候选 / 说明**一并交给模型（否则它只能瞎编，
   *    写出来的值又被 `coerceAiValue` 拒掉 —— 作者看到的就是"AI 又跳过一堆字段"）。
   */
  const tableFields = useMemo<TemplateField[]>(() => [
    ...aiFieldTargets.builtinKeys.map(k => ({ key: k, label: k, locked: k === codeCol })),
    ...aiFieldTargets.custom.map(p => ({
      key: p.key,
      label: p.label,
      locked: p.key === codeCol,
      ...(fieldHintForAI(p) ? { desc: fieldHintForAI(p) } : {}),
    })),
  ], [codeCol, aiFieldTargets])

  /**
   * 按存储键找字段定义：先看已渲染列，再看「隐藏但允许 AI 写」的投影（R12）。
   * 🔴 隐藏了但仍允许 AI 写的字段也要能找到定义，否则类型校验会被跳过。
   */
  const atlasFieldOfAny = (key: string) =>
    atlasFieldOf(key) ?? aiFieldTargets.custom.find(f => f.key === key) ?? null

  /**
   * 应用 AI 结果前的**基准复核**（R12；WT2 改语义摘要）：重读最新可写目标，
   * 锁写 / 生成期语义变了 / 字段被删 ⇒ 放弃本次回填，绝不拿旧清单往新库里写。
   * 🔴 不与配置 `revision` 比：采用快照后那是快照自己的代号，与配置各数各的。
   */
  const verifyAiWriteBase = useCallback(async (): Promise<AtlasAiWriteTargets | null> => {
    const pid = getCurrentProjectId()
    // 3.2.0：迁移期间**在途 AI 结果不许回填**（方案 §3.6）—— 它们出自旧字段清单
    const conflict = await guardTabWrite(pid, tab.id, 'ai-writeback')
    if (conflict) { showToast(`${conflict.message}${conflict.hint}`, 'error'); return null }
    const targets = await loadAtlasAiWriteTargets(tab, pid)
    if (targets.lockedReason) {
      showToast(`已放弃本次 AI 回填：${targets.lockedReason}`, 'error')
      return null
    }
    if (aiGenBasisRef.current && targets.basis && targets.basis !== aiGenBasisRef.current) {
      showToast('字段定义在生成期间被人改过（为避免写错字段，本次结果已作废），请重新生成', 'error')
      return null
    }
    return targets
  }, [tab, aiGenBasisRef])

  // AI 补全：建行（自动编号）+ 用模型补全的单元格值填充各列（编号列 locked，不覆盖）
  const handleFill = async (values: Record<string, string>, mode: AiModeTag = 'api') => {
    if (pieceScoped && !String(pieceId ?? '').trim()) { showToast('请先选择或新建一个篇目，再使用 AI 写入本篇设定', 'error'); return false }
    const owner = captureCandidateOwner()
    // 🔴 R12：先核基准 —— 生成期间字段定义若变过，旧结果一律作废（不拿旧清单写新库）
    const base = await verifyAiWriteBase()
    if (!base) return false
    if (!owner.current()) return false
    // 先逐项校验（未知键 / 自定义字段类型），再建行 —— 才能把真正写入的字段一并记成 AI 来源
    const accepted: Record<string, string> = {}
    const rejected: string[] = []
    for (const [k, v] of Object.entries(values)) {
      if (k === codeCol) continue
      // 🔴 R12：未知键**不再**默默当普通草稿写进去（修复前没有统一允许键校验）
      if (!base.allowedKeys.has(k)) { rejected.push(`「${k}」不是这张表的字段`); continue }
      const af = base.fields.get(k) ?? atlasFieldOfAny(k)
      if (af) {
        // 3.1.3：自定义字段先过类型校验（与「补全本行」同一口径）
        const r = coerceAiValue(af, v)
        if (!r.ok) { rejected.push(r.reason); continue }
        if (r.value) accepted[k] = r.value
        continue
      }
      accepted[k] = v
    }
    const data: Record<string, string> = {}
    tab.columns!.forEach(col => { data[col.name] = '' })
    if (codeCol && AUTONUM_GROUPS.has(tab.group)) {
      data[codeCol] = nextAutoCodeForTab(tab, rows, data, drafts, codeCol)
    }
    const produced = Object.keys(accepted)
    if (pieceScoped) { data.__workId = pieceId.trim() }
    const row: TableRow = {
      id: uid(), projectId: owner.projectId, tabId: tab.id,
      data: produced.length ? markAiRecord(data, mode, produced) : data,
      order: rows.length, createdAt: Date.now(),
    }
    await saveTableRow(row)
    if (!owner.current()) return false
    setRows(list => [...list, row])
    for (const [k, v] of Object.entries(accepted)) setCellDraft(row.id, k, v, { skipAiGuard: true })
    if (rejected.length > 0) {
      showToast(`AI 返回的 ${rejected.length} 个值没被采用，已跳过：${rejected[0]}`, 'error')
    }
    setShowFill(false)
  }

  /**
   * AI 补全本行空白：只把当前行「仍未填写（含未保存草稿为空）」的单元格交给 AI 结果回填，
   * 已填的单元格一律不动 —— 作用域严格限定在「当前表 / 这一行」，不影响其他行或其他表（如种族生物）。
   *
   * 3.1.3：自定义字段先过 `coerceAiValue`（数字 / 选项 / 是真假 都要校验），
   * 不合法的值**跳过并如实报数**，绝不静默写进去（方案 §7.3）。
   *
   * 🔴 R12：另外核两道基准 ——
   *   · 字段定义在生成期间变过 ⇒ 作废（值可能已不属于现在的字段）；
   *   · **这一行的内容在生成期间变过** ⇒ 作废（AI 是按"当时还空着哪些格"补的，
   *     作者中途手填过的话，补出来的东西就是基于过期事实的）。
   */
  const handleFillRow = async (row: TableRow, values: Record<string, string>, mode: AiModeTag = 'api') => {
    const owner = captureCandidateOwner()
    const base = await verifyAiWriteBase()
    if (!owner.current()) return false
    if (!base) { setFillRow(null); return false }
    const now = rowsRef.current.find(r => r.id === row.id)
    if (!now) {
      showToast('这一行已经不在了（本次补全结果已作废）', 'error')
      setFillRow(null)
      return false
    }
    if (JSON.stringify(now.data) !== JSON.stringify(row.data)) {
      showToast('这一行的内容在生成期间变过（为避免覆盖，本次结果已作废），请重新生成', 'error')
      setFillRow(null)
      return false
    }
    const rejected: string[] = []
    const applied: string[] = []
    for (const [k, v] of Object.entries(values)) {
      if (k === codeCol) continue
      if (!base.allowedKeys.has(k)) { rejected.push(`「${k}」不是这张表的字段`); continue }
      const cur = ((drafts[row.id]?.[k] ?? row.data[k] ?? '') as string).trim()
      if (cur) continue
      const af = base.fields.get(k) ?? atlasFieldOfAny(k)
      if (af) {
        const r = coerceAiValue(af, v)
        if (!r.ok) { rejected.push(r.reason); continue }
        if (r.value) { setCellDraft(row.id, k, r.value, { skipAiGuard: true }); applied.push(k) }
        continue
      }
      setCellDraft(row.id, k, v, { skipAiGuard: true })
      applied.push(k)
    }
    if (applied.length) markDraftFields(row.id, applied, mode)
    if (rejected.length > 0) {
      showToast(`AI 返回的 ${rejected.length} 个值没被采用，已跳过：${rejected[0]}`, 'error')
    }
    setFillRow(null)
  }

  /**
   * AI 整理：批量落盘新条目。
   * 直接写库（不进 drafts）—— 整理出来的是已确认的事实条目，作者在弹窗里已逐条勾选过，
   * 再让他手动按一次「保存」纯属多余；写完仍可在表格里继续改。
   * 编号在循环内累加计算，避免多行拿到同一个编号。
   */
  const handleOrganize = async (newRows: Record<string, string>[], mode: AiModeTag = 'api') => {
    if (pieceScoped && !String(pieceId ?? '').trim()) { showToast('请先选择或新建一个篇目，再使用 AI 整理本篇设定', 'error'); return }
    const owner = beginOperation()
    // 🔴 R12：整理也是 AI 写入 —— 同样要核基准（字段定义在生成期间改过就作废）
    const base = await verifyAiWriteBase()
    owner.assertCurrent()
    if (!base) return
    const created: TableRow[] = []
    let rejectedCustom = 0
    try {
      for (const vals of newRows) {
        owner.assertCurrent()
        const data: Record<string, string> = {}
        tab.columns!.forEach(col => { data[col.name] = vals[col.name] ?? '' })
        // 3.1.3：自定义字段（只收作者允许 AI 填写、且通过类型校验的值；未知键一律丢弃）
        // 🔴 R12：目标清单取自**重读的**可写目标（隐藏但允许写的字段也算，被禁写的一律不算）
        for (const [key, af] of base.fields) {
          if (!(key in vals)) continue
          const r = coerceAiValue(af, vals[key])
          if (!r.ok) { rejectedCustom++; continue }
          if (r.value) data[key] = r.value
        }
        if (codeCol && AUTONUM_GROUPS.has(tab.group)) {
          data[codeCol] = nextAutoCodeForTab(tab, [...rows, ...created], data, drafts, codeCol)
        }
        if (pieceScoped) { data.__workId = pieceId.trim() }
        const producedKeys = Object.keys(data).filter(k => k !== codeCol && k !== '__workId' && String(data[k] ?? '').trim().length > 0)
        const row: TableRow = {
          id: uid(),
          projectId: owner.projectId,
          tabId: tab.id,
          data: producedKeys.length ? markAiRecord(data, mode, producedKeys) : data,
          order: rows.length + created.length,
          createdAt: Date.now(),
        }
        await saveTableRow(row)
        owner.assertCurrent()
        created.push(row)
      }
    } catch (e) {
      // 🔴 2026-10-02 六维审计 P1（与 handleImport 同一条纪律）：已成功落库的行**必须先并入内存再抛**，
      //    否则「库里有、界面没有」—— 作者重试这批行会被再写一遍，变成重复条目。
      if (created.length) setRows(prev => [...prev, ...created])
      throw e
    }
    setRows(prev => [...prev, ...created])
    if (rejectedCustom > 0) {
      showToast(`AI 整理的结果里有 ${rejectedCustom} 个自定义字段值不符合规则，已跳过`, 'error')
    }
    // 关系网分组视图：把新整理出的关系所属分组展开，作者一眼能看到成果（页面级联动由视图侧实现）
    onOrganizeCreated?.(created)
  }

  return { tableFields, handleFill, handleFillRow, handleOrganize }
}
