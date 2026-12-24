/**
 * 图鉴字段配置与图片配额（从 `useTableSheetModel.ts` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 【为什么拆】3.8.0 收官后 `useTableSheetModel.ts` 仍是 1162 行，处在 structureGates
 *   800–1200 软上限区间。本文件只搬「`atlasSchema::<tabId>` 的读写 + 项目级图片占用」这一块：
 *   状态、读取 effect、保存动作、配额派生值——与表格行、草稿、筛选没有耦合。
 *
 * 🔴 搬动时逐条保住的红线：
 *   · 读取**不写回空配置**：失败只提示，绝不把作者字段定义清掉（见原注释）；
 *   · 改字段 AI 可见性 ⇒ 旧语义索引必须作废；
 *   · 图片配额是**所有图鉴页签合计**，不是只算当前表；本地形态上限是 Infinity。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { TableRow, TabDef } from '@/lib/types'
import { getTableRows } from '@/lib/db'
import {
  ATLAS_TABS, atlasAiVisibilityChanged, emptyAtlasSchema,
} from '@/lib/atlas/schema'
import { loadAtlasSchema, newFieldId, saveAtlasSchema } from '@/lib/atlas/persistence'
import { ATLAS_TOTAL_LIMIT, atlasImageUsageOf } from '@/lib/atlas/quota'
import { invalidateIndex } from '@/lib/semantic/indexer'
import { WEB_CLOUD } from '@/lib/app/platform'
import { showToast } from '@/components/dialogs/dialogs'
import type { AtlasFieldDefinition, AtlasSchemaConfig, AtlasTabId, CustomFieldType } from '@/lib/atlas/types'

/** 与 `beginRecordOperation()` 的返回结构一致（只用到这三项） */
type OperationOwner = { projectId: string; current: () => boolean; assertCurrent: () => void }

type Args = {
  tab: TabDef
  /** 判据唯一来源是 `lib/atlas/schema.isAtlasTab(tab.id)`，不要在调用方另写 `tab.id === ...` */
  isAtlasCapable: boolean
  projectId: string
  /** 记录归属键：项目 / 账号 / 候选上下文变化时必须重读配置 */
  ownerKey: string
  isCurrent: () => boolean
  beginOperation: () => OperationOwner
  /** 当前表已加载的行（算「当前表」的图片占用，含刚上传/刚删的） */
  rows: TableRow[]
}

export function useTableAtlasConfig({
  tab, isAtlasCapable, projectId, ownerKey, isCurrent, beginOperation, rows,
}: Args) {
  /**
   * 3.1.3 图鉴：字段配置（项目级设置 `atlasSchema::<tabId>`，随项目 / 备份 / 同步走）。
   * 🔴 读取用**显式 projectId**（`loadAtlasSchema` 内部走 getSettingFor），
   *    读取失败只提示、**绝不回写空配置** —— 那会把作者的字段定义整份清掉。
   */
  const [atlasConfig, setAtlasConfig] = useState<AtlasSchemaConfig | null>(null)
  const [atlasNewerFormat, setAtlasNewerFormat] = useState(false)
  const [atlasConfigError, setAtlasConfigError] = useState<string | null>(null)
  useEffect(() => {
    if (!isAtlasCapable) {
      setAtlasConfig(null)
      setAtlasNewerFormat(false)
      setAtlasConfigError(null)
      return
    }
    let cancelled = false
    const pid = projectId
    void loadAtlasSchema(pid, tab.id as AtlasTabId).then(r => {
      if (cancelled || !isCurrent()) return
      setAtlasConfig(r.config)
      setAtlasNewerFormat(r.newerFormat)
      setAtlasConfigError(r.error ?? null)
      if (r.error) showToast(`字段配置读取失败：${r.error}`, 'error')
    })
    return () => { cancelled = true }
  }, [isAtlasCapable, tab.id, projectId, ownerKey, isCurrent])

  /**
   * 保存字段配置：revision 自增在 persistence 里做，界面状态必须用**返回值**覆盖。
   *
   * 🔴 3.1.3 · R04：**改了字段的 AI 可见性就必须作废旧索引**。
   *    语义索引是已经算好的文本快照，作者把「允许 AI 参考」关掉、或把字段归档之后，
   *    旧向量里那段内容还在 —— 语义召回照样能捞出来注回提示词，
   *    等于"开关关了、AI 还是知道"。宁可让他重建一次，也不能留这个口子。
   */
  const saveAtlasConfig = useCallback(async (next: AtlasSchemaConfig) => {
    const owner = beginOperation(), pid = owner.projectId
    const saved = await saveAtlasSchema(pid, tab.id as AtlasTabId, next)
    owner.assertCurrent()
    setAtlasConfig(saved)
    if (atlasAiVisibilityChanged(atlasConfig?.fields ?? [], saved.fields)) {
      try {
        await invalidateIndex(pid)
        owner.assertCurrent()
        showToast('字段的 AI 可见性已变更，旧语义索引作废 —— 请在「模型设置 → 语义检索」里重建后再使用', 'error')
      } catch {
        if (!owner.current()) return
        showToast('旧语义索引作废失败，请到「模型设置 → 语义检索」手动重建', 'error')
      }
    }
  }, [tab.id, atlasConfig, beginOperation])
  /** 3.3.3 · B-07：删除字段时由调用方**在锁内**写库，这里只把新配置同步到界面状态（不再写一次） */
  const syncAtlasConfig = useCallback((next: AtlasSchemaConfig) => setAtlasConfig(next), [])

  /**
   * 项目图鉴图片占用（方案 §6.2）：**所有图鉴页签合计**，不是只算当前表。
   * 当前表从内存 `rows` 算（含刚上传/刚删的），其余页签读一次库补上 —— 只在切页签时刷新。
   *
   * 🔴 别写回「只差一个页签」的老写法（`tab.id === 'races' ? 'items' : 'races'`）：
   *    3.1.3 起有四个图鉴页签，那样 nations / geography 的图根本不进配额，上限形同虚设。
   */
  const [otherAtlasImageBytes, setOtherAtlasImageBytes] = useState(0)
  useEffect(() => {
    if (!isAtlasCapable) { setOtherAtlasImageBytes(0); return }
    let cancelled = false
    const peers = ATLAS_TABS.filter(id => id !== tab.id)
    void Promise.all(peers.map(id => getTableRows(id).catch(() => [])))
      .then(lists => {
        if (!cancelled) setOtherAtlasImageBytes(lists.reduce((n, rs) => n + atlasImageUsageOf(rs).used, 0))
      })
      // 读不到就先按 0 算：这是"提示用"的量，不该阻断上传（真超限也还有硬闸兜底）
      .catch(() => { if (!cancelled) setOtherAtlasImageBytes(0) })
    return () => { cancelled = true }
  }, [isAtlasCapable, tab.id])

  /**
   * 批量新建自定义字段（3.1.3 · CSV 导入时「认不出的列」一步变成字段）。
   * 🔴 新字段一律落在「补充资料」组、`aiWritable: false`（作者没显式同意前，AI 不该往里写）；
   *    单选/多选先建空候选值 —— 让作者去「字段设置」补，别替他猜。
   */
  const createAtlasFields = useCallback(async (items: { label: string; type: CustomFieldType }[]) => {
    const cfg = atlasConfig ?? emptyAtlasSchema()
    const start = cfg.fields.length
    const created: AtlasFieldDefinition[] = items.map((it, i) => ({
      id: newFieldId(),
      label: it.label.slice(0, 20),
      type: it.type,
      description: '',
      options: [],
      appliesTo: '*',
      groupId: 'extra',
      order: (start + i) * 10,
      tableVisible: true,
      detailVisible: true,
      searchable: true,
      aiReadable: true,
      aiWritable: false,
      archived: false,
    }))
    await saveAtlasConfig({ ...cfg, fields: [...cfg.fields, ...created] })
  }, [atlasConfig, saveAtlasConfig])

  const atlasImageUsage = useMemo(
    () => atlasImageUsageOf(rows).used + otherAtlasImageBytes,
    [rows, otherAtlasImageBytes],
  )

  /**
   * 项目图片总上限按**运行形态**取（2026-10-18 主人拍板）：
   *   · 网页版云端账号（`WEB_CLOUD`）—— 数据进服务器配额，32MiB 硬上限 + 80% 预警；
   *   · 桌面 / 便携 / 游客网页版 —— 数据在自己机器上，**不限**（`Infinity`）。
   * 🔴 不要在这里给本地也塞一个"宽松上限"：任何数字都会在几年后变成用户的新墙，
   *    而本地存储的真实边界是磁盘，不是我们能拍的数字。
   */
  const atlasImageLimit = WEB_CLOUD ? ATLAS_TOTAL_LIMIT : Number.POSITIVE_INFINITY

  return {
    atlasConfig, atlasNewerFormat, atlasConfigError,
    saveAtlasConfig, syncAtlasConfig, createAtlasFields,
    atlasImageUsage, atlasImageLimit,
  }
}
