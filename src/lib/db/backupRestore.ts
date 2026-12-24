// ============ 备份 · 数据包覆盖写回（恢复的核心写入段）============
//
// 3.8.4 · 第 14 批 F1/F5：自 `db/backups.ts` 抽出。
// 🔴 本模块**不 import backups.ts 的运行时值**（只借类型），创建预备份 / 删除 / 读载荷
//    由调用方通过 `deps` 注入 —— 否则 backups → restore → backups 会成环（importCycles 会报红）。
import type { Project, FormData } from '@/lib/types'
import { uid } from '@/lib/app/id'
import type { StoreOps } from '@/lib/storage/storeOps'
import { remapSettingValue, remapChapterContextSetting, type ProjectBundle } from '@/lib/db/projects'
import { restoreDocsFromBundle } from '@/lib/search/knowledgeBase'
import { flushCreativeCheckpoint } from '@/lib/creative/serialPersist'
import { isDemoProjectName } from '@/lib/constants'
import type { Snapshot } from '@/lib/db/chapters'
import { VOL_LEDGER_PREFIX } from '@/lib/db/volumes'
import { ARTEFACT_SETTING_KEY, remapArtefactsForImport } from '@/lib/artefacts/remap'
import type { BackupKind, BackupMeta, RestoreOptions, RestoreOutcome } from '@/lib/db/backups'

interface BackupRestoreDeps {
  createAutoBackup(
    projectId: string,
    kind: BackupKind,
    label?: string,
    opts?: { protectKnowledgeBase?: boolean; store?: StoreOps },
  ): Promise<BackupMeta | null>
  deleteBackup(id: string, store?: StoreOps): Promise<void>
  getBackupPayload(id: string, store?: StoreOps): Promise<ProjectBundle | undefined>
}

export async function applyBundleToProject(
  targetPid: string,
  bundle: ProjectBundle,
  opts: RestoreOptions | undefined,
  store: StoreOps,
  deps: BackupRestoreDeps,
): Promise<RestoreOutcome> {
  // 0. 强制自动预备份（3.3.5 · D2 破坏性操作前强制执行预备份）
  // 🔴 无论通过什么入口恢复（备份列表恢复 / 外置文件导入覆盖），在动目标数据前必须先建好当前项目的快照，
  //    并且必须能够成功读回。若预备份失败，坚决拒绝覆盖。
  let preBackupMeta: BackupMeta | null = null
  let expectedKnowledgeBase = opts?.expectedKnowledgeBase
  if (!opts?.skipPreBackup) {
    const proj = await store.get<Project>('projects', targetPid)
    if (!proj) throw new Error('无法确认目标项目，已停止恢复。')
    if (isDemoProjectName(proj.name)) throw new Error('示范项目不支持备份，请先复制为普通项目再恢复。')
    {
      const stamp = new Date().toLocaleString('zh-CN')
      const label = opts?.preBackupLabel ?? `还原前安全备份 · ${stamp}`
      preBackupMeta = await deps.createAutoBackup(targetPid, 'manual', label, { protectKnowledgeBase: bundle.knowledgeBase !== undefined, store })
      if (!preBackupMeta) {
        throw new Error('还原前安全预备份创建失败，为防止数据覆盖丢失，已终止还原操作。')
      }
      const verified = await deps.getBackupPayload(preBackupMeta.id, store)
      if (!verified || !verified.project) {
        await deps.deleteBackup(preBackupMeta.id, store).catch(() => {})
        throw new Error('还原前安全预备份校验失败（载荷无法读取），为保护当前数据未执行覆盖。')
      }
      if (bundle.knowledgeBase !== undefined && !Array.isArray(verified.knowledgeBase)) {
        throw new Error('还原前安全备份缺少参考资料，已停止恢复。')
      }
      if (bundle.knowledgeBase !== undefined) expectedKnowledgeBase = verified.knowledgeBase
      if (!await flushCreativeCheckpoint(targetPid)) throw new Error('还原前安全备份未确认持久化，已停止恢复。')
    }
  }

  // 1. 收集该项目现有的键 —— ⚠️ 只收集，**先不删**。
  //    🔴 旧实现是「先清空、再写回」：写到一半失败（配额满、断网、用户关窗），
  //    项目就变半空且无从恢复。改成「先写后删」之后，任一步失败最多留下些
  //    可以再清理的多余记录 —— **原数据自始至终完好**。
  const delKeys: Record<string, string[]> = {}
  /**
   * 🔴 只收集**备份确实覆盖到**的存储（2026-10-17 全量审计 P2）：
   *   · `trash`（回收站）导出时**从不带上**（`exportProject` 不含它），旧实现却把它列进 delKeys
   *     ⇒ 恢复一次备份 = 把回收站里所有可恢复章节**永久删除**；
   *   · `tavernReports` / `aiRuns` 是**可选字段**（老备份没有），备份没带时应保留现有记录，
   *     否则用 2.x 备份恢复会连带删掉 3.x 的 AI 账本。
   *   口径与下方「不删快照」完全一致：**恢复备份 = 还原备份里的内容，不是把备份没覆盖的也清掉**。
   */
  const covered = ['volumes', 'chapters', 'tableRows', 'cardRecords'] as const
  for (const name of covered) {
    const all = await store.getAll<{ id: string; projectId?: string }>(name)
    const keys = all.filter(r => r.projectId === targetPid).map(r => r.id)
    if (keys.length) delKeys[name] = keys
  }
  if (bundle.tavernReports) {
    const all = await store.getAll<{ id: string; projectId?: string }>('tavernReports')
    const keys = all.filter(r => r.projectId === targetPid).map(r => r.id)
    if (keys.length) delKeys.tavernReports = keys
  }
  if (bundle.aiRuns) {
    const all = await store.getAll<{ id: string; projectId?: string }>('aiRuns')
    const keys = all.filter(r => r.projectId === targetPid).map(r => r.id)
    if (keys.length) delKeys.aiRuns = keys
  }
  const prefix = `${targetPid}::`
  const forms = await store.getAll<FormData>('formData')
  const formKeys = forms.filter(f => f.tabId.startsWith(prefix)).map(f => f.tabId)
  // 快照**不参与**恢复流程（见下方「不删快照」的说明）—— 此处刻意不收集 snapKeys
  const statKeys: string[] = []
  const setKeys: string[] = []
  const daily = await store.getAll<{ key: string }>('dailyStats')
  for (const r of daily) if (r.key.startsWith(prefix)) statKeys.push(r.key)
  const settings = await store.getAll<{ key: string }>('settingsKV')
  for (const r of settings) {
    if (r.key.startsWith(prefix)) setKeys.push(r.key)
    // 自定义下拉选项 key 形如 customOption::<pid>::…，需用专属前缀清理，否则恢复会残留旧项目选项
    else if (r.key.startsWith(`customOption::${targetPid}::`)) setKeys.push(r.key)
  }
  // 2. 写入备份包数据（内部 id 全部重生成，避免与残留/冲突）
  await opts?.beforeApply?.({ preBackupId: preBackupMeta?.id })
  const volMap = new Map<string, string>()
  for (const v of bundle.volumes) {
    const nid = uid()
    volMap.set(v.id, nid)
    await store.put('volumes', { ...v, id: nid, projectId: targetPid })
  }
  const chMap = new Map<string, string>()
  for (const c of bundle.chapters) {
    const nid = uid()
    chMap.set(c.id, nid)
    await store.put('chapters', { ...c, id: nid, projectId: targetPid, volumeId: volMap.get(c.volumeId) ?? c.volumeId })
  }
  /**
   * 🔴 3.2.2 · 审计 D3（P2）：**把既有章节快照重新指到新章 id 上**。
   *
   * 病根：上面给每章都换了新 id，而快照是**刻意不删的**（见下方「不删快照」那段 —— 它们是
   * 历史版本，不是本次备份的产物）。不重映射的直接后果：旧快照全指向已经不存在的 chapterId，
   * 作者点「时光机」看到"暂无历史版本"，而数据其实完好躺在库里。
   * 审计原话：「记录没删除」不等于「旧稿还能恢复」。
   *
   * 口径：
   *   · 能在本次备份里找到对应章的 ⇒ 就地改指（`chMap` 只含"备份里有的章"，天然安全）；
   *   · 对应不上的（那章在备份里已被删掉）⇒ **保持原样**，不删也不猜。
   *     ⚠️ 绝不按章节标题去猜：同名章会串档，那是比"查不到"更糟的错。
   */
  // 记录既有快照去重签名：避免跨设备 A→B→A 多次导出/更新导入时重复堆叠同一批快照，
  // 并在命中既有快照时原地改指到新 chapterId（否则时光机按新章 id 查不到）。
  const existingSnapBySig = new Map<string, Snapshot>()
  const snapSigOf = (s: Snapshot) =>
    `${s.createdAt}\u0000${s.source ?? 'auto'}\u0000${s.label ?? ''}\u0000${s.chapterTitle}\u0000${s.content}`
  {
    const snaps = await store.getAllByIndex<Snapshot>('snapshots', 'projectId', targetPid)
    for (const s of snaps) {
      const nid = chMap.get(s.chapterId)
      const updated = nid && nid !== s.chapterId ? { ...s, chapterId: nid } : s
      if (updated !== s) await store.put('snapshots', updated)
      existingSnapBySig.set(snapSigOf(updated), updated)
    }
  }
  /**
   * 🔴 3.3.2 · B3-2：**包里带了快照就写进去**（云端覆盖会带 AI 快照）。
   *
   * 此前这里只改指旧快照、从不写入包里的快照 —— 因为自动备份恒定不带快照，
   * 唯一会带快照的「手动导出包」走 `importProject`。但云端项目的快照清单包含
   * `snapshots` 分片，若不写，覆盖后「时光机」里云端那几年的记录会凭空消失。
   *
   * 口径与 `importProject` 完全一致：chapterId 必须映射到新章；映射不到就跳过
   * （绝不按标题猜，同名章会串档）。4.0.5 起按内容签名去重并重指向新章 id，防多次往返膨胀与悬空。
   */
  if (bundle.snapshots?.length) {
    for (const s of bundle.snapshots) {
      const ncid = chMap.get(s.chapterId)
      if (!ncid) continue
      const sig = snapSigOf(s)
      const existing = existingSnapBySig.get(sig)
      if (existing) {
        if (existing.chapterId !== ncid) {
          const repointed = { ...existing, chapterId: ncid }
          await store.put('snapshots', repointed)
          existingSnapBySig.set(sig, repointed)
        }
        continue
      }
      const added = { ...s, id: uid(), projectId: targetPid, chapterId: ncid }
      await store.put('snapshots', added)
      existingSnapBySig.set(sig, added)
    }
  }
  for (const f of bundle.formData) {
    await store.put('formData', { tabId: `${targetPid}::${f.tabId}`, data: f.data })
  }
  const rowIdMap = new Map<string, string>()
  for (const r of bundle.tableRows) {
    const m = r.id.match(/^ch-(.+)$/)
    const nid = m && chMap.has(m[1]) ? `ch-${chMap.get(m[1])}` : uid()
    rowIdMap.set(r.id, nid)
    // 卷台账行的 tabId 内嵌卷 id（chapter-vol-<volumeId>），须随新卷 id 重映射，
    // 否则恢复后台账行指向不存在的卷，卷台账数据全部丢失（与 importProject 的写法一致）
    const rawTab = String(r.tabId)
    const tabId = rawTab.startsWith(VOL_LEDGER_PREFIX)
      ? `${VOL_LEDGER_PREFIX}${volMap.get(rawTab.slice(VOL_LEDGER_PREFIX.length)) ?? rawTab.slice(VOL_LEDGER_PREFIX.length)}`
      : r.tabId
    await store.put('tableRows', { ...r, id: nid, tabId, projectId: targetPid })
  }
  // 🔴 与 importProject 同：cardRecords 换 id 后，settingsKV 里的子项活跃态数组必须跟着重映射，
  //    否则恢复备份后所有多套条目集体退化为「已完结」、AI 一条都读不到（2026-10-02 六维审计 P0）。
  const cardIdMap = new Map<string, string>()
  for (const r of bundle.cardRecords) {
    const nid = uid()
    cardIdMap.set(r.id, nid)
    await store.put('cardRecords', { ...r, id: nid, projectId: targetPid })
  }
  if (bundle.dailyStats) {
    for (const s of bundle.dailyStats) {
      await store.put('dailyStats', { ...s, key: `${targetPid}::${s.date}`, projectId: targetPid })
    }
  }
  if (bundle.settings) {
    const now = Date.now()
    for (const s of bundle.settings) {
      if (s.key === ARTEFACT_SETTING_KEY) {
        await store.put('settingsKV', {
          key: `${targetPid}::${ARTEFACT_SETTING_KEY}`,
          value: remapArtefactsForImport(s.value, {
            chapters: chMap, rows: rowIdMap, cards: cardIdMap, volumes: volMap,
            makeId: uid, projectId: targetPid, now,
          }),
        })
        continue
      }
      const sourceChapterId = s.key.startsWith('chapterContext32:') ? s.key.slice('chapterContext32:'.length) : ''
      const sourceOwner = bundle.chapters.find(c => c.id === sourceChapterId)?.projectId || bundle.project.id
      const context = remapChapterContextSetting(s.key, s.value, targetPid, sourceOwner, chMap, cardIdMap, rowIdMap, volMap)
      await store.put('settingsKV', { key: `${targetPid}::${context.key}`, value: remapSettingValue(context.key, context.value, cardIdMap, chMap) })
    }
  }
  if (bundle.customOptions) {
    for (const s of bundle.customOptions) {
      await store.put('settingsKV', { key: `customOption::${targetPid}::${s.key}`, value: s.value })
    }
  }
  // 酒馆模式报告：随备份一并恢复（换新 id；sessionId 不需重映射，理由同 importProject）
  if (bundle.tavernReports) {
    for (const r of bundle.tavernReports) {
      await store.put('tavernReports', { ...r, id: uid(), projectId: targetPid })
    }
  }
  // AI 运行账本：随备份一并恢复（换新 id；理由同 importProject）
  if (bundle.aiRuns) {
    for (const r of bundle.aiRuns) {
      await store.put('aiRuns', { ...r, id: uid(), projectId: targetPid })
    }
  }

  // 3. 写入已全部成功 —— 这才删除旧记录。
  //    ⚠️ 以 key 为标识的存储（formData / settingsKV / dailyStats）新旧键**可能同名**：
  //       同名时上面的 put 已就地覆盖，无需再删；若不过滤掉它们，会把刚写好的新数据一起删掉。
  const newFormKeys = new Set(bundle.formData.map(f => `${targetPid}::${f.tabId}`))
  const newStatKeys = new Set((bundle.dailyStats ?? []).map(s => `${targetPid}::${s.date}`))
  const newSetKeys = new Set<string>([
    ...(bundle.settings ?? []).map(s => `${targetPid}::${s.key}`),
    ...(bundle.customOptions ?? []).map(s => `customOption::${targetPid}::${s.key}`),
  ])
  for (const [name, keys] of Object.entries(delKeys)) await store.bulkDel(name, keys)
  const staleForms = formKeys.filter(k => !newFormKeys.has(k))
  if (staleForms.length) await store.bulkDel('formData', staleForms)
  // 🔴🔴 2026-09-22 六维审计 P1：**不删快照**（原来这里是 `if (snapKeys.length) bulkDel('snapshots', snapKeys)`）。
  //    三条事实叠起来就是"恢复一次备份 = 时光机被清空且永不复原"：
  //      ① 本函数上面的写入段只恢复 volumes/chapters/formData/tableRows/cardRecords，**没有任何快照写入**；
  //      ② 自动备份恒定 `includeSnapshots:false`（A3 的决策：自动备份不带快照），故 bundle 里本来就没有快照；
  //      ③ 这行是**无条件全删** —— 对比相邻的 dailyStats / settingsKV 都用 `stale* = 差集`，
  //         只有快照这一行是"全删"，明显不对称。
  //    「恢复备份」的语义是"把备份里的内容还原"，不是"把备份没覆盖的也一并清掉"。
  //    （手动导出包带快照时走 `importProject`，那条路会按新 chapterId 重映射写入，不受此处影响。）
  const staleStats = statKeys.filter(k => !newStatKeys.has(k))
  if (staleStats.length) await store.bulkDel('dailyStats', staleStats)
  const staleSets = setKeys.filter(k => !newSetKeys.has(k))
  if (staleSets.length) await store.bulkDel('settingsKV', staleSets)

  // 3.5 参考资料（2.8.0 · #017，可选字段）。
  // 🔴 **只在 bundle 真的带了资料时才动**：没开开关的备份里根本没有这个字段，
  //    若无条件清空，会把作者现有资料清干净 ——「恢复备份」的语义是"把备份里的内容还原"，
  //    不是"把备份没覆盖的也一并清掉"（与上面「不删快照」那条同口径）。
  // ⚠️ 成功/失败都不影响本次恢复的成败判定：它在独立库里，写不进去也只是资料没跟着回来。
  // 3.3.5 · D2：将参考资料的真实还原成败明确记录在 RestoreOutcome 中。
  let kbOutcome: RestoreOutcome['knowledgeBase'] = undefined
  if (bundle.knowledgeBase) {
    try {
      const count = await restoreDocsFromBundle(targetPid, bundle.knowledgeBase, expectedKnowledgeBase, opts?.assertDuringApply)
      kbOutcome = { attempted: true, ok: true, count }
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : String(e)
      console.warn('[db] 恢复备份时写回参考资料失败（主数据已恢复，仅资料未随包回来）：', e)
      kbOutcome = { attempted: true, ok: false, error: errMsg }
    }
  }

  // 4. 同步项目元数据（成为该历史版本）
  const old = await store.get<Project>('projects', targetPid)
  if (old) {
    const incomingType = bundle.project.projectType === 'full' || bundle.project.projectType === 'custom'
      ? bundle.project.projectType
      : undefined
    const nextLineageId = opts?.lineageIdOverride ?? old.lineageId
    const next: Project = {
      ...old,
      name: bundle.project.name,
      genre: bundle.project.genre ?? '',
      intro: bundle.project.intro ?? '',
      ...(bundle.project.cover !== undefined ? { cover: bundle.project.cover } : {}),
      ...(incomingType ? { projectType: incomingType } : {}),
      ...(incomingType === 'custom'
        ? { features: Array.isArray(bundle.project.features) ? bundle.project.features : (old.features ?? []) }
        : incomingType === 'full'
          ? { features: undefined }
          : {}),
      ...(nextLineageId ? { lineageId: nextLineageId } : {}),
      // 3.3.5 · D3 语义准确：保留备份中真实的历史修改时间（若缺失则保留现有作品时间或当前时间）
      updatedAt: bundle.project.updatedAt || old.updatedAt || Date.now(),
    }
    if (incomingType === 'full') delete next.features
    await store.put('projects', next)
  }

  return {
    ok: true,
    targetProjectId: targetPid,
    ...(preBackupMeta ? { preBackupId: preBackupMeta.id, preBackupLabel: preBackupMeta.label } : {}),
    restoredVolumes: bundle.volumes.length,
    restoredChapters: bundle.chapters.length,
    ...(kbOutcome ? { knowledgeBase: kbOutcome } : {}),
  }
}
