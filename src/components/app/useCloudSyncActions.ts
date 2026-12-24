/**
 * 云端同步面板的**动作层**（从 `CloudSyncPanel.tsx` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 【为什么拆】`CloudSyncPanel.tsx` 在 3.8.0 收官后仍有 1090 行：其中 ~430 行是
 *   「首次上传 / 立即同步 / 自动同步开关 / 解除绑定 / 另存 / 导出 / 恢复 / 删除 / 覆盖本机」
 *   这些动作，与 JSX 混在一起。拆开后面板只负责「读状态 + 长相 + 把按钮接过来」。
 *
 * 🔴 搬动时逐条保住的红线：
 *   · 手动动作前必须先过保存屏障（`runSaveBarrier`），屏障失败就**不做**；
 *   · `requestPush` 不抛异常，必须看 `lastOutcome` 的真实结局再提示，不能无条件报成功；
 *   · 基线的唯一真源是提交成功回调，这里**只读回最新值**刷新界面，绝不自己算；
 *   · 「另存 / 下载为新书」后必须把副本的基线钉在刚下载的那一版；
 *   · 删除一律先确认：放进回收站用普通确认，真正不可逆的「彻底删除」才用 danger；
 *   · `opId` 每次都要新（服务端按 opId 幂等，复用会被当重放）。
 */
import { useState } from 'react'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { getCurrentProjectId } from '@/lib/db/core'
import type { Project } from '@/lib/types'
import type { BindingStore, SyncBinding, SyncDecision } from '@/lib/sync/projectBinding'
import { bindingAfterAttach, planConflict } from '@/lib/sync/projectBinding'
import { bootSync, startAutoSync, stopAutoSync, getSyncAccountId } from '@/lib/app/syncBoot'
import { runSaveBarrier } from '@/lib/app/bossSave'
import {
  createCloudProject, restoreCloudProject, deleteCloudProject,
  purgeCloudProject, listCloudRevisions,
} from '@/lib/cloud/syncApi'
import type { CloudProjectRow, CloudRevisionRow } from '@/lib/cloud/syncApi'
import { uid } from '@/lib/app/id'
import { saveCloudCopyAsNewProject } from '@/lib/sync/projectPullWrite'
import type { PullOperation } from '@/lib/sync/pullOperation'
import {
  acceptCloudPullCurrent, restoreCloudPullBackup, runCloudPull,
} from '@/components/app/cloudPullApply'
import { cloudCopyFileName, loadCloudCopy } from '@/lib/sync/projectPullBundle'
import { downloadBlob } from '@/lib/storage/zip'
import { syncPrompt } from '@/lib/sync/syncPrompt'
import type { UploadOutcome } from '@/lib/sync/projectUploader'

type Args = {
  project: Project | null
  binding: SyncBinding | null
  setBinding: (b: SyncBinding | null) => void
  cloudRevision: number | null
  decision: SyncDecision | null
  /** 本机未走完的覆盖操作（有它时自动同步被挡） */
  pullOp: PullOperation | null
  store: BindingStore
  load: () => Promise<void>
  setBusy: (v: boolean) => void
  setError: (v: string) => void
  setPullOp: (op: PullOperation | null) => void
  setApplied: (a: { revision: number; backupId?: string } | null) => void
  /** 订阅回调写、动作读：异步 handler 里要拿到最新推送结局 */
  lastOutcome: { current: UploadOutcome | null }
  /** 从项目中心触发时，外层列表要跟着刷新 */
  onProjectsChanged?: () => void
}

export function useCloudSyncActions({
  project, binding, setBinding, cloudRevision, decision, pullOp, store, load,
  setBusy, setError, setPullOp, setApplied, lastOutcome, onProjectsChanged,
}: Args) {
  /** 展开历史版本的作品 id 与缓存（只读，不改任何数据） */
  const [historyOpen, setHistoryOpen] = useState<string | null>(null)
  const [historyData, setHistoryData] = useState<Record<string, CloudRevisionRow[]>>({})

  /**
   * 手动动作前的保存屏障（规划 §13.1：点「立即同步」先完成本地保存）。
   * 🔴 立即同步 / 另存 / 导出 / 覆盖都以**本机当前内容**为准，而 `exportProject()` 读的是 store；
   *    正文草稿还在 2 秒防抖里时，上传出去的版本会少最后几句。
   * 🔴 屏障失败就**不做**：保留现场让作者先处理（不拿半截内容去上传或覆盖）。
   */
  const ensureSaved = async (): Promise<boolean> => {
    const r = await runSaveBarrier()
    if (!r.ok) {
      showToast(r.message, 'error', 6000)
      return false
    }
    return true
  }

  /** 第一次上云：建云端项目 → 存绑定 → 立刻推一次 */
  const bindAndUpload = async () => {
    const pid = getCurrentProjectId()
    if (!pid || !project) { showToast('先打开一本要同步的作品', 'error'); return }
    if (!await ensureSaved()) return
    setBusy(true)
    setError('')
    try {
      const created = await createCloudProject({ name: project.name || '未命名' })
      if (!created.ok) { showToast(created.error, 'error'); return }
      const next: SyncBinding = {
        cloudProjectId: created.cloudProjectId,
        baseRevision: 0,
        lastSyncedAt: 0,     // 0 = 从没同步过，第一次一定会推
        enabled: true,
        // 🔴 必须记账号：这本以后被导入到别的账号时，绑定要立刻作废，
        //    否则会拿着别人的云端 id 一路 403（用户只看到"同步失败"）
        accountId: getSyncAccountId(),
      }
      await store.set(pid, next)
      setBinding(next)
      const ctl = await bootSync()
      await ctl.requestPush({ projectId: pid, cloudProjectId: created.cloudProjectId, baseRevision: 0 })
      await startAutoSync()
      // 🔴 不能无条件报"已上传"：requestPush 失败时不抛异常（结局落进队列），
      //    必须看真实结局，否则数据异常/账号忙/断网都会被伪装成成功（P0-4）。
      const o = lastOutcome.current
      if (o && !o.ok) showToast(syncPrompt(o), 'error', 6000)
      else showToast('已上传到云端，之后每次保存会自动同步', 'success')
      await load()
    } catch (e) {
      showToast(e instanceof Error ? e.message : '上传失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  /** 立即同步一次 */
  const syncNow = async () => {
    const pid = getCurrentProjectId()
    if (!pid || !binding) return
    if (!await ensureSaved()) return
    setBusy(true)
    try {
      const ctl = await bootSync()
      // 冲突时先按"以本机为准"换基线，否则会反复撞 409（用户点了像没反应）
      const base = decision?.action === 'conflict'
        ? planConflict('keep-local', decision.remoteRevision).type === 'push'
          ? decision.remoteRevision
          : binding.baseRevision
        : (cloudRevision ?? binding.baseRevision)
      await ctl.requestPush({ projectId: pid, cloudProjectId: binding.cloudProjectId, baseRevision: base })
      // 失败要露出可区分的文案（数据异常/账号忙/世代/断网/旧服务器），不能点了像没反应
      const o = lastOutcome.current
      if (o && !o.ok) showToast(syncPrompt(o), 'error', 6000)
      /**
       * 🔴 基线的**唯一真源是提交成功回调**（`onCommitted` → `nextBindingAfterCommit`，写的是
       *    服务端确认的新 revision）。原先这里还手工写了一次 `baseRevision: base`，
       *    而 `base` 是**推送时用的旧基线** —— 于是每次「立即同步 / 保留本机并上传」成功后，
       *    刚被回调写好的正确基线又被旧值盖回去，下一轮 tick 立刻判"云端比本机新"，
       *    再弹一次冲突/再提示一次，用户会以为根本没同步成功（2026-10-31 自检第 16 步踩到）。
       *    这里只把最新值读回来刷新界面，不自己算。
       */
      const latest = await store.get(pid)
      if (latest) setBinding(latest)
      await load()
    } catch (e) {
      showToast(e instanceof Error ? e.message : '同步失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  const toggleAuto = async () => {
    const pid = getCurrentProjectId()
    if (!pid || !binding) return
    const next = { ...binding, enabled: !binding.enabled }
    await store.set(pid, next)
    setBinding(next)
    if (next.enabled) { await startAutoSync(); showToast('已开启自动同步', 'success') }
    else { stopAutoSync(); showToast('已关闭自动同步（内容仍留在本机）', 'success') }
  }

  const unbind = async () => {
    const pid = getCurrentProjectId()
    if (!pid || !binding) return
    const ok = await confirmDialog({
      title: '解除云端绑定',
      message: '解除后这本不再自动同步。\n\n'
        + '云端已经上传的版本不会被删除；本机内容也不受影响。',
    })
    if (!ok) return
    await store.clear(pid)
    setBinding(null)
    stopAutoSync()
    showToast('已解除绑定', 'success')
    await load()
  }

  /**
   * 冲突时「两份都留」：把云端这一版另存为一本新作品。
   * 🔴 不碰本机当前这本 —— 写入目标是 `importProject` 生成的全新项目 id，
   *    所以这里不需要先备份、也不需要"覆盖前再确认版本"。
   */
  const saveCloudCopy = async () => {
    if (!binding) return
    const ok = await confirmDialog({
      title: '两份都留',
      message: '会把云端这一版另存为一本新作品，本机当前这本保持原样。\n\n'
        + '云端内容需要先下载，可能要等一会儿。',
    })
    if (!ok) return
    if (!await ensureSaved()) return
    setBusy(true)
    setError('')
    try {
      const r = await saveCloudCopyAsNewProject({
        cloudProjectId: binding.cloudProjectId,
        baseProject: project,
      })
      if (!r.ok) { showToast(r.reason, 'error'); return }
      // 同上：另存出来的副本也要把基线钉在"刚下载的那一版"
      await fixBindingAfterDownload(r.projectId, binding.cloudProjectId, cloudRevision ?? 0)
      const notes = r.omitted.length ? `；${r.omitted.join('；')}` : ''
      showToast(`已另存为《${r.name || '云端副本'}》，本机这本保持不变${notes}。回项目中心即可打开`, 'success')
    } catch (e) {
      showToast(e instanceof Error ? e.message : '另存失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  /**
   * 把云端这一版导出成项目备份文件（不写库、不动本机）。
   * 🔴 走与「另存为新书」同一条下载/还原链路，区别只在最后一步：这里不调用 importProject。
   */
  const exportCloudCopy = async () => {
    if (!binding) return
    if (!await ensureSaved()) return
    setBusy(true)
    setError('')
    try {
      const r = await loadCloudCopy({ cloudProjectId: binding.cloudProjectId, baseProject: project })
      if (!r.ok || !r.bundle) { showToast(r.reason, 'error'); return }
      const blob = new Blob([JSON.stringify(r.bundle)], { type: 'application/json' })
      downloadBlob(cloudCopyFileName(r.name, r.revision), blob)
      const notes = r.omitted.length ? `；${r.omitted.join('；')}` : ''
      showToast(`已导出云端第 ${r.revision} 版${notes}。可在项目中心用「导入项目包」打开`, 'success')
    } catch (e) {
      showToast(e instanceof Error ? e.message : '导出失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  /**
   * 从云端回收站恢复这一版。
   * 🔴 恢复只改云端（写一个新 revision），不会把本机内容传上去 —— 避免"删了又活"。
   *    恢复后云端 revision 变大，本机会自然显示"云端有新版本"。
   */
  const restoreCloudCopy = async () => {
    if (!binding) return
    const ok = await confirmDialog({
      title: '恢复云端作品',
      message: '会把云端回收站里的这一版恢复成最新版本。\n\n'
        + '本机内容不会被自动上传；恢复后如需同步，请再点「立即同步」。',
    })
    if (!ok) return
    setBusy(true)
    setError('')
    try {
      const r = await restoreCloudProject(binding.cloudProjectId, uid())
      if (!r.ok) { showToast(r.error, 'error'); return }
      showToast(`云端已恢复到第 ${r.revision} 版（内容来自第 ${r.restoredFrom} 版）`, 'success')
      await load()
    } catch (e) {
      showToast(e instanceof Error ? e.message : '恢复失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  /**
   * 把列表里某一本**回收站作品**恢复回来。
   *
   * 🔴 与 `restoreCloudCopy()` 的区别：那个只恢复「当前绑定的这本」，这里恢复列表里任意一本。
   *    回收站里的作品不能下载（`downloadCloudAsNew` 对它禁用），所以不给这个入口，
   *    用户唯一的出路就是去服务器上跑脚本 —— 界面上写着"要先恢复"，却没有任何地方能点。
   * 🔴 `opId` 每次必须新：服务端按 opId 幂等，复用会当成重放，界面看起来"点了没反应"。
   */
  const restoreFromTrash = async (row: CloudProjectRow) => {
    const ok = await confirmDialog({
      title: '从回收站恢复',
      message: `把《${row.name || '未命名'}》恢复为可用状态？\n\n`
        + '恢复会推进一个云端版本（不会倒退），历史版本仍然保留；本机内容不会被改动。',
    })
    if (!ok) return
    setBusy(true)
    setError('')
    try {
      const r = await restoreCloudProject(row.cloudProjectId, uid())
      if (!r.ok) { showToast(r.error, 'error'); return }
      showToast(`已恢复《${row.name || '未命名'}》到第 ${r.revision} 版`, 'success')
      await load()
    } catch (e) {
      showToast(e instanceof Error ? e.message : '恢复失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  /**
   * 把列表里某一本云端作品**放进回收站**（软删除）。
   *
   * 🔴 3.3.2 之前客户端根本没封装这个动作，界面上只有「彻底删除」且只对已在回收站的作品可用
   *    ⇒ 用户永远无法把任何一本云端作品放进回收站，回收站/恢复/到期清理整条链在界面上是死的
   *    （2026-10-31 真机验收时发现）。
   * 🔴 删除**不动本机**：只给云端写墓碑；本机那本还在，只是绑定会进入「云端已删除」状态。
   * 🔴 删除要进回收站，所以用普通确认（不是 danger）；真正不可逆的只有「彻底删除」。
   */
  const moveCloudToTrash = async (row: CloudProjectRow) => {
    const ok = await confirmDialog({
      title: '删除云端这一本',
      message: `把《${row.name || '未命名'}》放进云端回收站？\n\n`
        + '云端回收站保留 30 天，期间可以随时「恢复」；到期后由服务器自动清理。\n\n'
        + '本机这本不受影响（不会删本机内容）。',
      confirmText: '放进回收站',
    })
    if (!ok) return
    setBusy(true)
    setError('')
    try {
      const r = await deleteCloudProject(row.cloudProjectId, uid())
      if (!r.ok) { showToast(r.error, 'error'); await load(); return }
      showToast(`《${row.name || '未命名'}》已放进云端回收站（30 天内可恢复）`, 'success', 6000)
      await load()
    } catch (e) {
      showToast(e instanceof Error ? e.message : '删除失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  /** 彻底删除列表里某一本（只对**已在回收站**的作品可用；不可恢复） */
  const purgeRow = async (row: CloudProjectRow) => {
    const ok = await confirmDialog({
      title: '彻底删除云端这一本',
      message: `会从云端永久删除《${row.name || '未命名'}》，回收站里也找不回。\n\n`
        + '本机内容不受影响；云端内容文件会在之后的回收任务中释放空间。',
      confirmText: '彻底删除', danger: true,
    })
    if (!ok) return
    setBusy(true)
    setError('')
    try {
      const r = await purgeCloudProject(row.cloudProjectId, uid())
      if (!r.ok) { showToast(r.error, 'error'); await load(); return }
      const mb = (r.removedBytes / 1024 / 1024).toFixed(2)
      showToast(`已彻底删除（释放 ${mb} MB 清单占用；内容文件稍后由回收任务释放）`, 'success', 7000)
      await load()
    } catch (e) {
      showToast(e instanceof Error ? e.message : '删除失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  /**
   * 下载云端某一版之后，把新项目的**同步基线校正到这一版**。
   *
   * 【为什么需要】（2026-10-31 实机推桌面端时发现）
   * 绑定存在项目级 `settingsKV` 里，而 `exportProject` 会把它一起带出去、`importProject`
   * 又按新项目 id 写回。所以「下载为新书」拿到的副本**本来就带着绑定**——
   * 这一点先前的判断是错的（以为不带）。真正的问题是：
   * 带过来的 `baseRevision` 是**源项目当时的**值（实测 9），而下载下来的是云端第 10 版
   * ⇒ 下一次 tick 立刻判成「云端有新版本」，界面弹冲突，用户莫名其妙。
   *
   * 所以下载完必须把它校正成「我刚同步过第 N 版」：`baseRevision=N`、`lastSyncedAt=now`。
   * 校正后：本地无改动 ⇒ up-to-date（不白推）；继续写 ⇒ push（改动传回同一本云端作品），
   * 这正是「换设备接着写」要的语义。
   *
   * 🔴 写失败不能影响下载结果：内容已经落库了，绑定下次还能重建。
   */
  const fixBindingAfterDownload = async (
    projectId: string | undefined, cloudProjectId: string, revision: number,
  ) => {
    if (!projectId) return
    const next = bindingAfterAttach(cloudProjectId, revision, getSyncAccountId(), Date.now())
    if (!next) return
    try { await store.set(projectId, next) } catch { /* 静默：不影响已下载的内容 */ }
  }

  const downloadCloudAsNew = async (row: CloudProjectRow) => {
    if (!await ensureSaved()) return
    setBusy(true)
    setError('')
    try {
      const r = await saveCloudCopyAsNewProject({
        cloudProjectId: row.cloudProjectId,
        name: row.name ? `${row.name}（云端副本）` : undefined,
      })
      if (!r.ok) { showToast(r.reason, 'error'); return }
      // 🔴 副本会带着源项目的旧基线过来，不校正就会立刻被判定「云端有新版本」
      await fixBindingAfterDownload(r.projectId, row.cloudProjectId, row.revision)
      const notes = r.omitted.length ? `；${r.omitted.join('；')}` : ''
      showToast(`已下载为《${r.name}》${notes}。回项目中心即可打开`, 'success', 7000)
      // 从项目中心触发时，外层列表得跟着刷新，否则「下载成功但列表里看不到」
      onProjectsChanged?.()
    } catch (e) {
      showToast(e instanceof Error ? e.message : '下载失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  /** 展开 / 收起某本云端作品的历史版本（只读，不改任何数据） */
  const toggleHistory = async (row: CloudProjectRow) => {
    if (historyOpen === row.cloudProjectId) { setHistoryOpen(null); return }
    setHistoryOpen(row.cloudProjectId)
    if (historyData[row.cloudProjectId]) return
    const rows = await listCloudRevisions(row.cloudProjectId)
    setHistoryData((m) => ({ ...m, [row.cloudProjectId]: rows }))
  }

  /** 导出云端某一版为项目备份文件（不写库、不覆盖本机） */
  const exportCloudVersion = async (row: CloudProjectRow, rev: number) => {
    if (!await ensureSaved()) return
    setBusy(true)
    setError('')
    try {
      const r = await loadCloudCopy({
        cloudProjectId: row.cloudProjectId,
        rev,
        name: row.name ? `${row.name}（第 ${rev} 版）` : undefined,
      })
      if (!r.ok || !r.bundle) { showToast(r.reason, 'error'); return }
      const blob = new Blob([JSON.stringify(r.bundle)], { type: 'application/json' })
      downloadBlob(cloudCopyFileName(r.name, r.revision), blob)
      showToast(`已导出云端第 ${rev} 版。可在项目中心用「导入项目包」打开`, 'success', 6000)
    } catch (e) {
      showToast(e instanceof Error ? e.message : '导出失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  /**
   * 「用云端新版更新本机」：四步顺序与失败语义在 `cloudPullApply.ts`。
   *
   * 🔴 抽出去的原因有两个：① 本文件撞了 1200 行硬上限（structureGates 会红）；
   *    ② 那段顺序本身就是数据安全（钉版本 → 屏障 → 记录 → 备份 → 写前复检 → 写库 → 基线），
   *    埋在几百行 JSX 之间最容易在下一次改界面时被顺手改错。
   */
  const applyCloud = () => runCloudPull({
    project,
    binding,
    cloudRevision,
    localDirty: !!project && !!binding && (project.updatedAt || 0) > (binding.lastSyncedAt || 0),
    store,
    ensureSaved,
    setBusy,
    setPullOp,
    setBinding,
    onApplied: setApplied,
    reload: load,
  })

  /** 上次覆盖没走完 —— 从覆盖前那份备份恢复本机（不改同步基线） */
  const restoreFromPullOp = () => pullOp
    ? restoreCloudPullBackup({ pullOp, binding, setBusy, setPullOp, reload: load })
    : Promise.resolve()

  /** 上次覆盖没走完 —— 作者核对过当前内容，把基线认到确认的版本 */
  const acceptCurrentAfterPullOp = () => pullOp
    ? acceptCloudPullCurrent({ pullOp, binding, store, setBusy, setBinding, setPullOp, reload: load })
    : Promise.resolve()

  /**
   * 彻底删除云端这一本（只对回收站里的作品可用）。
   * 🔴 不可恢复：必须 danger 确认；删除后本机与云端的绑定自动解除（否则会一直报 remote-gone）。
   */
  const purgeCloudCopy = async () => {
    if (!binding || !project) return
    const ok = await confirmDialog({
      title: '彻底删除云端这一本',
      message: '会从云端永久删除这本作品，回收站里也找不回。\n\n'
        + '本机的这本作品不受影响；云端内容文件会在之后的回收任务中释放空间。\n\n'
        + '彻底删除后，本机与云端的绑定会自动解除。',
      confirmText: '彻底删除', danger: true,
    })
    if (!ok) return
    setBusy(true)
    setError('')
    try {
      const r = await purgeCloudProject(binding.cloudProjectId, uid())
      if (!r.ok) { showToast(r.error, 'error'); await load(); return }
      await store.clear(project.id)
      setBinding(null)
      stopAutoSync()
      const mb = (r.removedBytes / 1024 / 1024).toFixed(2)
      showToast(`已彻底删除云端这本（释放 ${mb} MB 清单占用；内容文件稍后由回收任务释放）`, 'success', 8000)
      await load()
    } catch (e) {
      showToast(e instanceof Error ? e.message : '删除失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  return {
    historyOpen, historyData, toggleHistory,
    bindAndUpload, syncNow, toggleAuto, unbind,
    saveCloudCopy, exportCloudCopy, restoreCloudCopy,
    restoreFromTrash, moveCloudToTrash, purgeRow, downloadCloudAsNew,
    exportCloudVersion, applyCloud, restoreFromPullOp, acceptCurrentAfterPullOp, purgeCloudCopy,
  }
}
