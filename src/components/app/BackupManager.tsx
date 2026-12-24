import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import * as db from '@/lib/db'
import { encryptJSON, decryptJSON, isEncrypted } from '@/lib/storage/crypto'
import { Trash2, RotateCcw, Clock, CalendarDays, ShieldCheck, Upload, FileDown, Lock, AlertTriangle, ChevronDown, BookMarked } from 'lucide-react'
import PromptModal from '@/components/dialogs/PromptModal'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { WEB, WEB_CLOUD } from '@/lib/app/platform'
import { downloadBlob } from '@/lib/storage/zip'
import { markExported } from '@/lib/sync/backupReminder'
import HelpPopover from '@/components/common/HelpPopover'
import { Modal } from '@/components/dialogs/Modal'
import { Button } from '@/components/common/Button'
import { rebuildKbIndexAfterRestore } from '@/lib/search/kbRestoreIndex'
import { invalidateTemplateCache } from '@/lib/templates/cache'
import { importProjectBundleWithMatch, formatImportFlowToast } from '@/components/app/importProjectFlow'
import { drillSummary, runBackupDrill, type DrillResult } from '@/lib/db/backupDrill'
import { describeQuota } from '@/lib/app/quotaNotice'
import type { QuotaLevel } from '@/lib/app/storageQuota'

interface Props {
  projectId: string
  projectName: string
  onClose: () => void
  onRestored: () => void
  /** 导入项目包成功后，打开项目（由 ProjectHub 的 onOpen 承接） */
  onImported?: (projectId: string) => void
}

/**
 * 备份与恢复（v1.3 备份策略加固；#012 备份体积治理）
 * - 列出该项目的全部备份：定稿版本 / 手动 / 每日自动 / 5 分钟自动。
 * - 一键恢复历史版本（覆盖回写，保留项目 id）。
 * - 5 分钟自动滚动保留最多 30 份；每日自动保留最多 30 份；**手动备份不设上限**
 *   （用户主动留档不该被系统删掉），份数过多时给出体验提示。
 */
export default function BackupManager({ projectId, projectName, onClose, onRestored, onImported }: Props) {
  const [backups, setBackups] = useState<db.BackupRecord[]>([])
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)

  // 恢复 / 导入成功后都要重新拉列表，故用 useCallback 钉住引用供 effect 依赖
  const load = useCallback(async () => {
    try {
      const list = await db.listBackups(projectId)
      setBackups(list)
    } catch (e) {
      showToast('读取备份列表失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally {
      setLoaded(true)
    }
  }, [projectId])
  useEffect(() => { void load() }, [load])

  // v1.6.1：孤儿备份（项目已删除但备份按约定保留）统计与清理
  const [orphans, setOrphans] = useState<db.BackupRecord[]>([])
  useEffect(() => {
    void db.listOrphanBackups().then(setOrphans).catch(() => {})
  }, [])

  /**
   * 备份可恢复性演练（3.6.2 · W3）：**只读**，不改数据、不试跑恢复。
   * 结果只活在本次界面里（不落盘）—— 体检结论的价值是"现在能不能恢复"，
   * 存一份历史结论反而会让人拿旧结论当新事实。
   */
  const [drill, setDrill] = useState<DrillResult | null>(null)
  const [drillBusy, setDrillBusy] = useState(false)
  const runDrill = async () => {
    setDrillBusy(true)
    try {
      setDrill(await runBackupDrill(projectId))
    } catch (e) {
      showToast('检查失败：' + (e as Error).message, 'error')
    } finally {
      setDrillBusy(false)
    }
  }
  const orphansMB = useMemo(() => orphans.reduce((s, b) => s + b.bytes, 0) / 1024 / 1024, [orphans])
  /** 3.8.2：孤儿备份（项目已删）恢复成**新项目**，不覆盖任何现有作品 */
  const restoreOrphan = async (meta: db.BackupRecord) => {
    if (!await confirmDialog({
      title: '恢复为副本',
      message: '将这份「已删除项目」的备份恢复成一个「新项目」（不会覆盖任何现有作品）。\n\n恢复后会立刻打开它。确定继续？',
      confirmText: '恢复为副本',
    })) return
    setBusy(true)
    try {
      const bundle = await db.getBackupPayload(meta.id)
      if (!bundle) {
        showToast('这份备份的数据载荷已丢失，无法恢复', 'error', 7000)
        return
      }
      const newId = await db.importProject(bundle)
      showToast('已恢复为副本，正在打开…', 'success')
      setOrphans(await db.listOrphanBackups())
      onImported?.(newId)
    } catch (e) {
      showToast('恢复失败：' + (e instanceof Error ? e.message : String(e)), 'error', 7000)
    } finally {
      setBusy(false)
    }
  }

  const cleanOrphans = async () => {
    if (busy || orphans.length === 0) return
    if (!await confirmDialog({
      title: '清理孤儿备份',
      message: `将删除 ${orphans.length} 份「项目已删除」的备份（约 ${orphansMB.toFixed(1)} MB）。\n\n这些备份对应的项目已不存在，删除后不可恢复。确定清理？`,
      confirmText: '清理',
      danger: true,
    })) return
    setBusy(true)
    try {
      const n = await db.deleteOrphanBackups()
      setOrphans(await db.listOrphanBackups())
      showToast(`已清理 ${n} 份孤儿备份`, 'success')
    } catch (e) {
      showToast('清理失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally {
      setBusy(false)
    }
  }

  // 🔴 2026-10-12 全量审计（能力缺口接线）：**外置载荷孤儿** —— 载荷还在、备份记录已丢。
  //    与上面「孤儿备份」互为镜像：那个是「记录在、项目没了」，这个是「载荷在、记录没了」。
  //    成因：删除备份时元数据删掉而载荷没删成 / 恢复中途失败。它们**不出现在任何列表里**，
  //    作者既看不到也恢复不了，只白占存储 —— 所以此前只能靠人记得去翻数据文件。
  //    ⚠️ 只在**桌面版接了外置通道**时才有意义：纯浏览器 / 未接入时 listOrphanPayloadIds 返回 []。
  const [payloadOrphans, setPayloadOrphans] = useState<string[]>([])
  useEffect(() => {
    void db.listOrphanPayloadIds().then(setPayloadOrphans).catch(() => {})
  }, [])
  const cleanPayloadOrphans = async () => {
    if (busy || payloadOrphans.length === 0) return
    if (!await confirmDialog({
      title: '清理孤儿载荷',
      message: `将删除 ${payloadOrphans.length} 份「没有对应备份记录」的数据载荷。\n\n这些载荷的备份记录已经不存在 —— 界面上看不到、也无法恢复，只持续占用存储。确定清理？`,
      confirmText: '清理',
      danger: true,
    })) return
    setBusy(true)
    try {
      const n = await db.deleteOrphanPayloads()
      setPayloadOrphans(await db.listOrphanPayloadIds())
      showToast(`已清理 ${n} 份孤儿载荷`, 'success')
    } catch (e) {
      showToast('清理失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally {
      setBusy(false)
    }
  }

  const restore = async (b: db.BackupRecord) => {
    if (busy) return
    if (!await confirmDialog({
      title: '恢复历史版本',
      message: `确定将「${projectName}」恢复到该备份版本？\n时间：${new Date(b.createdAt).toLocaleString()}\n\n恢复会用备份内容覆盖当前全部数据（卷/章/设定表/角色卡）。系统会在恢复前自动创建当前作品的安全备份，确保随时可找回。`,
      confirmText: '恢复', danger: true,
    })) return
    setBusy(true)
    try {
      const outcome = await db.restoreBackup(b.id)
      // #017 收尾：包里带回来的「已启用」资料是没索引的，不重建＝静默降级（详见 kbRestoreIndex）
      void rebuildKbIndexAfterRestore(projectId)
      // WT0-2：恢复是**整份覆盖项目数据** —— 页签配置的 revision 可能「降」回旧值，
      // 恰好与模板缓存里某条旧条目一致（pid 也比得上），不清就会读到恢复前/恢复中的旧结构。
      invalidateTemplateCache()
      onRestored()
      if (outcome.knowledgeBase?.attempted && !outcome.knowledgeBase.ok) {
        showToast(`已恢复 ${outcome.restoredVolumes} 卷 ${outcome.restoredChapters} 章（参考资料未完全随包恢复：${outcome.knowledgeBase.error}）。已建还原前安全备份。`, 'info')
      } else {
        showToast(`已成功恢复历史版本（包含 ${outcome.restoredVolumes} 卷 ${outcome.restoredChapters} 章），已自动创建还原前安全备份。`, 'success')
      }
    } catch (e) {
      showToast('恢复失败：' + (e as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: string) => {
    if (busy) return
    if (!await confirmDialog({ title: '删除备份', message: '确定删除这份备份？', danger: true })) return
    setBusy(true)
    try {
      await db.deleteBackup(id)
      await load()
    } catch (e) {
      showToast('删除备份失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally {
      setBusy(false)
    }
  }

  const backupNow = async () => {
    if (busy) return
    setBusy(true)
    try {
      // #012：手动备份用独立类型，不参与自动滚动淘汰（用户主动留档不该被系统删掉）
      await db.createAutoBackup(projectId, 'manual', `手动备份 ${new Date().toLocaleString()}`)
      await load()
    } catch (e) {
      /**
       * 🔴 3.2.2（审计 C1）：载荷写失败现在会**抛出来**（以前只打告警、然后照样登记元数据）。
       * 这里必须如实告诉作者「这份备份没成」—— 否则列表一刷新看不到新的，
       * 作者只会以为按钮没反应，而真正的情况是磁盘上没写成。
       */
      showToast('备份没有写成：' + (e instanceof Error ? e.message : String(e)) + '（现有备份未受影响）', 'error')
    } finally {
      setBusy(false)
    }
  }

  /**
   * C2：把某一份备份导出成**磁盘上的独立文件**。
   * 自动备份只活在软件自己的数据文件里（本机、单点），导成文件才能丢进云盘 / 移动硬盘。
   */
  const exportFile = async (b: db.BackupMeta) => {
    if (busy) return
    setBusy(true)
    try {
      const f = await db.buildBackupFile(b.id)
      if (!f) { showToast('这份备份的数据已缺失，无法导出', 'error'); return }
      downloadBlob(f.filename, new Blob([f.content], { type: 'application/json' }))
      markExported()
      showToast(`已导出 ${f.filename}`)
    } catch (e) {
      showToast('导出备份文件失败：' + (e as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }

  /** 演练结果里点「导出」：按 id 找回元数据，复用同一个导出实现（不另写一条路径） */
  const exportById = async (id: string) => {
    const meta = backups.find(b => b.id === id)
    if (!meta) { showToast('这份备份已不在列表里，请关闭重开后再试', 'error'); return }
    await exportFile(meta)
  }

  /**
   * 当前存储用量（3.6.2 · W4）。**只展示、不判定** —— 档位与阈值都在 `storageQuota` 里，
   * 免得"界面说 80% 该提示、lib 说 85% 才提示"这种两套口径。
   * 拿不到（隐私模式 / WebView 返回 0）时整行不出现，不显示 0%。
   */
  const [quota, setQuota] = useState<{ level: QuotaLevel; percent: number | null } | null>(null)
  useEffect(() => {
    void describeQuota().then(setQuota).catch(() => {})
  }, [])

  // ============ v1.3 迁移 / 换机：导出加密或明文项目包，导入到另一台设备 ============
  // v1.6：密码输入改走应用内 PromptModal（浏览器 prompt 在 Electron 桌面端无实现）
  const [pwdPrompt, setPwdPrompt] = useState<null | { kind: 'export' | 'import'; exportBundle?: db.ProjectBundle; importText?: string }>(null)

  const exportMigration = async () => {
    if (busy) return
    setBusy(true)
    try {
      const bundle = await db.exportProject(projectId)
      setPwdPrompt({ kind: 'export', exportBundle: bundle })
    } catch (e) {
      showToast('导出项目包失败：' + (e as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }

  const submitExportPwd = async (pwd: string) => {
    const p = pwdPrompt
    setPwdPrompt(null)
    if (!p?.exportBundle) return
    setBusy(true)
    try {
      let content: string
      let tag = ''
      if (pwd.length > 0) {
        content = await encryptJSON(p.exportBundle, pwd)
        tag = '-加密'
      } else {
        content = JSON.stringify(p.exportBundle, null, 2)
      }
      downloadBlob(
        `青春幻想引擎-项目包-${projectName}-${new Date().toISOString().slice(0, 10)}${tag}.json`,
        new Blob([content], { type: 'application/json' }),
      )
      markExported() // #031：项目包也是导出到外部文件，同样算一次备份
    } catch (e) {
      showToast('导出项目包失败：' + (e as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }

  const finishImport = async (bundle: db.ProjectBundle) => {
    try {
      const result = await importProjectBundleWithMatch(bundle)
      if (result.mode === 'cancelled') return
      void rebuildKbIndexAfterRestore(result.projectId)
      if (result.mode === 'updated') invalidateTemplateCache()
      const notice = formatImportFlowToast(result)
      showToast(notice.message, notice.type, notice.duration)
      onImported?.(result.projectId)
      onClose()
    } catch (err) {
      // 兜底文案：底层异常可能没有 message（WebCrypto 就是空串），不能让冒号后面空着
      showToast('导入失败：' + ((err as Error)?.message || '未知原因（原数据未改动）'), 'error')
    } finally {
      setBusy(false)
    }
  }

  const submitImportPwd = async (pwd: string) => {
    const p = pwdPrompt
    setPwdPrompt(null)
    if (!p?.importText) return
    setBusy(true)
    try {
      const bundle = await decryptJSON<db.ProjectBundle>(p.importText, pwd)
      await finishImport(bundle)
    } catch (err) {
      // 兜底文案：底层异常可能没有 message（WebCrypto 就是空串），不能让冒号后面空着
      showToast('导入失败：' + ((err as Error)?.message || '未知原因（原数据未改动）'), 'error')
      setBusy(false)
    }
  }

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (busy) return
    setBusy(true)
    try {
      const text = await file.text()
      if (isEncrypted(text)) {
        // 加密包：先要密码（busy 先复位；取消弹窗即放弃导入）
        setBusy(false)
        setPwdPrompt({ kind: 'import', importText: text })
        return
      }
      await finishImport(JSON.parse(text) as db.ProjectBundle)
    } catch (err) {
      // 兜底文案：底层异常可能没有 message（WebCrypto 就是空串），不能让冒号后面空着
      showToast('导入失败：' + ((err as Error)?.message || '未知原因（原数据未改动）'), 'error')
      setBusy(false)
    }
  }

  /**
   * C2：从**外置备份文件**恢复**当前项目**。
   * 与「导入项目包」的区别：项目包用于「跨设备搬运 / 同源更新或另存副本」，这里是把单份历史备份覆盖回本项目。
   */
  const backupFileInput = useRef<HTMLInputElement>(null)
  const onBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || busy) return
    setBusy(true)
    try {
      const parsed = db.parseBackupFile(await file.text())
      const when = new Date(parsed.meta.createdAt).toLocaleString()
      if (!await confirmDialog({
        title: '从备份文件恢复',
        message: `将用文件里的备份（${parsed.meta.label} · ${when}）覆盖当前项目「${projectName}」的全部数据。\n\n`
          + '系统会在覆盖前自动生成当前作品的安全快照，无需担心覆盖后无法找回。确定恢复？',
        confirmText: '恢复', danger: true,
      })) { setBusy(false); return }
      const outcome = await db.restoreBundleToProject(projectId, parsed.bundle)
      void rebuildKbIndexAfterRestore(projectId)
      onRestored()
      if (outcome.knowledgeBase?.attempted && !outcome.knowledgeBase.ok) {
        showToast(`已从备份文件恢复 ${outcome.restoredVolumes} 卷 ${outcome.restoredChapters} 章（参考资料未完全随包恢复：${outcome.knowledgeBase.error}）。已建还原前安全备份。`, 'info')
      } else {
        showToast(`已从备份文件恢复 ${outcome.restoredVolumes} 卷 ${outcome.restoredChapters} 章，已自动创建还原前安全备份。`, 'success')
      }
    } catch (err) {
      showToast('恢复失败：' + (err as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }

  const daily = backups.filter(b => b.kind === 'daily')
  const auto = backups.filter(b => b.kind === 'auto5min')
  const manual = backups.filter(b => b.kind === 'manual')
  // 3.0 · W3-1：定稿版本也住 backups 表（kind='frozen'）—— 在此一并列出，免得记录隐身、计数失真
  const frozen = backups.filter(b => b.kind === 'frozen')

  // C2：体积直接读元数据里的 bytes（写入备份时算好并存下来）——
  //     不再对每份备份做一次 JSON.stringify 算体积（那是列表页最重的一步）。
  const sizeOf = (b: db.BackupMeta) => {
    const kb = (b.bytes ?? 0) / 1024
    return kb > 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb.toFixed(0)} KB`
  }
  /**
   * 3.1.3 分片：把「文字 / 图片」拆开显示。
   * 自动备份的图片是**按内容复用**的（同一图集只存一份），所以这里显示的是
   * 「恢复这份备份需要的量」，不是它实际新占的空间 —— 文案据实写成「含图片」。
   */
  const splitOf = (b: db.BackupMeta): string | null => {
    const s = b.shards
    if (!s || s.textChars === undefined) return null
    const kb = (n: number) => (n / 1024 > 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${(n / 1024).toFixed(0)} KB`)
    const media = s.mediaChars ?? 0
    return media > 0
      ? `文字 ${kb(s.textChars)} · 含图片 ${kb(media)}（${s.mediaCount ?? 0} 张，多份备份共用）`
      : `文字 ${kb(s.textChars)} · 无图片`
  }
  // #012：份数过多会让数据文件变大、开关与保存变慢
  const totalMB = backups.reduce((s, b) => s + (b.bytes ?? 0), 0) / 1024 / 1024
  // 折叠状态（只对 collapsible 的分组有意义；默认全收起 = 两组自动备份默认折叠）
  const [openGroup, setOpenGroup] = useState<Record<string, boolean>>({})
  const MANY_BACKUPS = 40
  const tooMany = backups.length > MANY_BACKUPS

  /**
   * 分组列表 —— `collapsible` 的两组（每日 / 5 分钟自动）**默认收起**（老大 2026-09-15）：
   * 自动备份会随着使用一直涨，展开着会把弹窗撑得很长。
   * 收起时头部照旧显示「份数 · 上限」，信息不丢；手动备份保持展开 —— 那通常才是要找来恢复的那一批。
   */
  const Group = ({ id, title, icon, items, hint, collapsible = false }: {
    id: string; title: string; icon: ReactNode; items: db.BackupRecord[]; hint: string; collapsible?: boolean
  }) => {
    const expanded = !collapsible || !!openGroup[id]
    // 头部：只有**能折**的分组才是按钮（不可折的渲染成普通 div —— 别做点了没反应的假按钮）
    const head = (
      <>
        {icon}
        <span className="text-13 font-semibold text-ink-100">{title}</span>
        <span className="text-11 text-ink-500">{items.length} 份 · {hint}</span>
        {collapsible && (
          <ChevronDown size={13} className={`ml-auto text-ink-500 transition-transform duration-200 ${expanded ? '' : '-rotate-90'}`} />
        )}
      </>
    )
    return (
    <div className="rounded-lg border border-ink-700 bg-ink-850/40">
      {collapsible ? (
        <Button variant="bare"
          onClick={() => setOpenGroup(m => ({ ...m, [id]: !m[id] }))}
          className="w-full flex items-center gap-2 px-3 py-2"
          title={expanded ? '收起这一组' : '展开这一组'}
        >
          {head}
        </Button>
      ) : (
        <div className="flex items-center gap-2 px-3 py-2">{head}</div>
      )}
      {expanded && <div className="px-3 pb-3">
      {items.length === 0 ? (
        <div className="text-11 text-ink-600 px-1 py-2">暂无备份</div>
      ) : (
        <div className="space-y-1.5">
          {items.map(b => (
            <div key={b.id} className="flex items-center gap-3 bg-ink-850 border border-ink-700 rounded-lg px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="text-12 text-ink-100">{b.label}</div>
                <div className="text-10 text-ink-500">{new Date(b.createdAt).toLocaleString()} · {sizeOf(b)}</div>
                {splitOf(b) && (
                  <div className="text-10 text-ink-600">{splitOf(b)}</div>
                )}
              </div>
              <Button variant="bare"
                onClick={() => restore(b)}
                disabled={busy}
                className="flex items-center gap-1 px-2.5 py-1.5 text-11 text-success border border-success/30 rounded-md hover:bg-success/10 disabled:opacity-50"
                title="用此版本覆盖当前项目"
              >
                <RotateCcw size={11} /> 恢复
              </Button>
              {/* C2：把这一份导成磁盘文件 —— 自动备份只在本机数据文件里，导出来才有一份独立退路 */}
              <Button variant="icon-muted"
                onClick={() => void exportFile(b)}
                disabled={busy}
                className="p-1.5"
                title="把这份备份导出成文件（可放进云盘 / 移动硬盘）"
              >
                <Upload size={12} />
              </Button>
              <Button variant="icon-danger" onClick={() => remove(b.id)} disabled={busy} className="p-1.5" title="删除备份">
                <Trash2 size={12} />
              </Button>
            </div>
          ))}
        </div>
      )}
      </div>}
    </div>
  )
  }

  return (
    <>
      <Modal
        open
        onClose={onClose}
        title={`备份与恢复 · ${projectName}`}
        icon={<ShieldCheck size={16} />}
        width={672}
        headerExtra={
          <Button variant="bare"
            onClick={backupNow}
            disabled={busy}
            className="flex items-center gap-1 px-2.5 py-1.5 text-11 text-amber border border-amber/30 rounded-lg hover:bg-amber/10 disabled:opacity-50"
            title="立即生成一份手动备份（不参与自动淘汰，不会被系统删除）"
          >
            <Clock size={11} /> 立即备份
          </Button>
        }
      >
        <div className="space-y-5">
          <div className="text-11 text-ink-400 leading-relaxed bg-ink-850 border border-ink-700 rounded-lg px-3 py-2">
            {WEB_CLOUD ? (
              <>
                {/* WEB-12：网页版的备份在云端，**计入账号配额** —— 原文案说「只存在这台电脑」
                    在网页版是错的，且用户往往因此不知道配额是被备份吃掉的。 */}
                备份存放在你的<b className="text-ink-200">云端账号</b>里，<b className="text-ink-200">占用账号配额</b>
                （当前备份合计约 <span className="text-ink-200">{totalMB.toFixed(1)} MB</span>）。
                打开项目时每 {WEB ? 15 : 5} 分钟自动滚动备份（最多 {db.maxAutoBackups()} 份）；每天首次打开额外生成 1 份每日备份（最多 {db.maxDailyBackups()} 份）；
                <span className="text-ink-200">手动「立即备份」不设上限，不会被自动删除</span>。删除项目不会删除这些备份。
                <br />
                配额被备份占满时，新的保存会被拒绝 —— 可删除不需要的备份，或用每行的 <span className="text-ink-200">↑ 导出</span>
                把某一份存成独立文件（放云盘 / 移动硬盘）后再删云端备份。导出的文件与桌面版通用。
              </>
            ) : (
              <>
                打开项目时每 {WEB ? 15 : 5} 分钟自动滚动备份（最多 {db.maxAutoBackups()} 份）；每天首次打开额外生成 1 份每日备份（最多 {db.maxDailyBackups()} 份）；
                <span className="text-ink-200">手动「立即备份」不设上限，不会被自动删除</span>。删除项目不会删除这些备份。
                <br />
                {WEB ? '备份保存在当前浏览器的作品存储区。' : '备份保存在当前设备的软件数据中。'} 可用每行的 <span className="text-ink-200">↑ 导出</span> 将所选版本存为独立文件。
              </>
            )}
          </div>

          {/**
            * 备份可恢复性（3.6.2 · W3）。
            * 🔴 为什么值得占这么一块位置：备份列表只显示"创建时间 + 体积"，
            *    体积正常、载荷却已经读不出来的情况确实存在（外置文件被清理、迁移中断、坏块）。
            *    等真去恢复才发现，往往已经晚了 —— 这里让他在恢复**之前**就能看见。
            */}
          <div className="rounded-lg border border-ink-700 bg-ink-850 px-3 py-2.5 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <ShieldCheck size={13} className="text-amber" />
              <span className="text-12 text-ink-200">备份可恢复性</span>
              {quota?.percent !== null && quota !== null && (
                <span
                  className={
                    'text-10 ' + (quota.level === 'critical' ? 'text-danger'
                      : quota.level === 'warn' ? 'text-amber' : 'text-ink-500')
                  }
                  title="整个存储空间的用量（含同源其它数据），不只是备份"
                >
                  存储已用 {quota.percent}%
                </span>
              )}
              <Button
                variant="secondary"
                size="xs"
                disabled={drillBusy}
                onClick={() => void runDrill()}
                className="ml-auto"
                title="只读检查：看最近 7 天的备份还能不能读出来，不改任何数据"
              >
                {drillBusy ? '检查中…' : '检查最近 7 天'}
              </Button>
            </div>
            {drill ? (
              <>
                <p className="text-11 text-ink-300 leading-relaxed">
                  {drillSummary(drill)}
                  <span className="text-ink-500">
                    {' '}（检查于 {new Date(drill.checkedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}）
                  </span>
                </p>
                {drill.brokenCount > 0 && (
                  <ul className="space-y-1">
                    {drill.points.filter(pt => !pt.restorable).map(pt => (
                      <li key={pt.id} className="flex flex-wrap items-start gap-2 text-11">
                        <AlertTriangle size={12} className="text-danger shrink-0 mt-0.5" />
                        <span className="text-ink-300">
                          {new Date(pt.createdAt).toLocaleString('zh-CN')} · {pt.label}
                          <span className="text-danger"> —— {pt.reason ?? '无法读取'}</span>
                        </span>
                        <Button
                          variant="bare"
                          size="xs"
                          className="ml-auto text-amber"
                          onClick={() => void exportById(pt.id)}
                          title="导出这份备份，看看能不能用别的方式救回来"
                        >
                          导出
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="text-10 text-ink-500 leading-relaxed">
                  检查只看数据在不在、结构完不完整，<b className="text-ink-400">不会试跑恢复</b>（试跑会覆盖当前项目）。
                  没列出来的备份是「没检查」，不等于「没问题」。
                </p>
              </>
            ) : (
              <p className="text-10 text-ink-500 leading-relaxed">
                检查最近 7 天的备份还能不能读出来 —— 只读，不改任何数据，也不会试跑恢复。
              </p>
            )}
          </div>

          {/* #012：份数过多时的体验提示 —— 便携版是单 JSON 全量写盘，膨胀会直接拖慢保存 */}
          {tooMany && (
            <div className="flex items-start gap-2 text-11 leading-relaxed bg-amber/10 border border-amber/30 rounded-lg px-3 py-2">
              <AlertTriangle size={13} className="text-amber shrink-0 mt-px" />
              <span className="text-amber">
                当前共 <span className="font-semibold">{backups.length} 份</span>备份，约 {totalMB.toFixed(1)} MB。
                <span className="font-semibold">备份过多可能影响使用体验</span>——数据文件会持续变大，打开项目、自动保存都会变慢。
                建议保留真正需要的节点，删除其余旧备份。
              </span>
            </div>
          )}

          <Group id="frozen" title="定稿版本" icon={<BookMarked size={13} className="text-amber" />} items={frozen} hint="定稿冻结留档，不设上限、不会自动删除" />
          <Group id="manual" title="手动备份" icon={<ShieldCheck size={13} className="text-amber" />} items={manual} hint="不设上限，不会自动删除" />
          <Group id="daily" collapsible title="每日自动备份" icon={<CalendarDays size={13} className="text-amber" />} items={daily} hint={`最多 ${db.maxDailyBackups()} 份`} />
          <Group id="auto" collapsible title={WEB ? '15 分钟自动备份' : '5 分钟自动备份'} icon={<Clock size={13} className="text-amber" />} items={auto} hint={`滚动保留最多 ${db.maxAutoBackups()} 份`} />

          {/* v1.3 迁移 / 换机：加密迁移包导出导入 */}
          <div className="rounded-lg border border-ink-700 bg-ink-850 px-3 py-3">
            <div className="flex items-center gap-2 mb-1.5">
              <Lock size={13} className="text-amber" />
              <span className="text-13 font-semibold text-ink-100">迁移 / 换机</span>
              <span className="text-11 text-ink-500">把整个项目打包带走，换设备完整恢复</span>
            </div>
            <div className="text-11 text-ink-400 leading-relaxed mb-2.5">
              导出为「项目包」文件（含全部卷 / 章 / 设定 / 角色卡与同源标识，格式与项目中心「导出项目包」一致）。可设密码加密（AES-GCM，密码不出本机）；
              在另一台设备的同款软件里通过「导入项目包」即可还原或自动合并更新。自动备份（上方）仅在本机滚动保留，项目包用于跨设备搬运。
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <Button variant="bare"
                onClick={exportMigration}
                disabled={busy}
                className="flex items-center gap-1 px-3 py-1.5 text-12 text-amber border border-amber/30 rounded-lg hover:bg-amber/10 disabled:opacity-50"
                title="导出整个项目为项目包（可设密码加密）"
              >
                <Upload size={12} /> 导出项目包（可加密）
              </Button>
              <Button variant="bare"
                onClick={() => fileInput.current?.click()}
                disabled={busy}
                className="flex items-center gap-1 px-3 py-1.5 text-12 text-ink-100 border border-ink-600 rounded-lg hover:bg-ink-800 disabled:opacity-50"
                title="从项目包文件导入项目（支持加密包；同源项目可更新合并，也可另存为新副本）"
              >
                <FileDown size={12} /> 导入项目包
              </Button>
              {/* C2：备份外置 —— 恢复回**当前项目**（与上面「导入项目包」不同） */}
              <Button variant="bare"
                onClick={() => backupFileInput.current?.click()}
                disabled={busy}
                className="flex items-center gap-1 px-3 py-1.5 text-12 text-ink-100 border border-ink-600 rounded-lg hover:bg-ink-800 disabled:opacity-50"
                title="从「导出」出来的单份备份文件恢复当前项目（覆盖式）"
              >
                <FileDown size={12} /> 恢复当前项目
              </Button>
            </div>
          </div>

          {/* v1.6.1：孤儿备份清理（删除项目时按约定保留备份，项目没了备份仍在，需定期清理） */}
          <div className="rounded-lg border border-ink-700 bg-ink-850 px-3 py-3">
            <div className="flex items-center gap-2 mb-1.5">
              <Trash2 size={13} className="text-danger" />
              <span className="text-13 font-semibold text-ink-100">孤儿备份清理</span>
              <HelpPopover title="什么是孤儿备份？" width="21rem" size={12}>
                {'删除项目时，其自动备份按约定会保留（防止误删后无法找回）。项目删除后，这些备份不在普通列表里，但可以在这里**恢复为副本**（新建一个项目，不覆盖现有作品）。确认不需要后再清理，建议定期清理。\n\n位置：桌面/便携版位于本地数据文件所在目录的备份文件夹；网页版位于浏览器本地存储或云端账号存储。'}
              </HelpPopover>
            </div>
            <div className="text-11 text-ink-400 leading-relaxed mb-2.5">
              {orphans.length > 0
                ? <>检测到 <span className="text-danger font-semibold">{orphans.length} 份</span> 属于已删除项目的备份（约 {orphansMB.toFixed(1)} MB）。可先「恢复为副本」找回内容，确认无用后再清理。</>
                : '没有孤儿备份——当前全部备份都属于现存项目，无需清理。'}
            </div>
            {orphans.length > 0 && (
              <div className="mb-2.5 space-y-1.5">
                {orphans.slice(0, 6).map(o => (
                  <div key={o.id} className="flex items-center gap-2 text-11">
                    <span className="text-ink-300 truncate flex-1" title={o.label}>
                      {o.label} · {new Date(o.createdAt).toLocaleString('zh-CN')} · {(o.bytes / 1048576).toFixed(1)} MB
                    </span>
                    <Button variant="bare" size="md" disabled={busy}
                      onClick={() => void restoreOrphan(o)}
                      title="把这份备份恢复成一个新项目（不覆盖现有作品）"
                      className="flex items-center gap-1 text-accent shrink-0">
                      <RotateCcw size={11} /> 恢复为副本
                    </Button>
                  </div>
                ))}
                {orphans.length > 6 && (
                  <p className="text-11 text-ink-500">还有 {orphans.length - 6} 份较早的备份，可先恢复较新的副本。</p>
                )}
              </div>
            )}
            <Button onClick={cleanOrphans}
              disabled={busy || orphans.length === 0}
              
              title="删除所有属于已删除项目的备份" variant="danger" size="md" className="flex items-center text-danger">
              <Trash2 size={12} /> 清理孤儿备份
            </Button>
          </div>

          {/* 🔴 2026-10-12 全量审计（能力缺口接线）：「孤儿载荷清理」与上面「孤儿备份清理」互为镜像。
              常驻显示（不按数量隐藏）—— 与相邻那块保持同一观感，也让作者知道「备份残留有两种」。 */}
          <div className="rounded-lg border border-ink-700 bg-ink-850 px-3 py-3">
            <div className="flex items-center gap-2 mb-1.5">
              <Trash2 size={13} className="text-danger" />
              <span className="text-13 font-semibold text-ink-100">孤儿载荷清理</span>
              <HelpPopover title="什么是孤儿载荷？" width="21rem" size={12}>
                {'每份备份由两部分组成：「备份记录」（下方列表里那一行）与「数据载荷」（具体快照内容）。\n\n若某次删除或恢复中途出错，可能留下「载荷还在、记录已经没了」的残留 —— 它不会出现在任何列表里，你既看不到、也无法恢复，只会持续占用存储空间。\n\n位置：桌面/便携版位于本地数据文件所在目录的备份文件夹；网页版位于对应存储区中。'}
              </HelpPopover>
            </div>
            <div className="text-11 text-ink-400 leading-relaxed mb-2.5">
              {payloadOrphans.length > 0
                ? <>检测到 <span className="text-danger font-semibold">{payloadOrphans.length} 份</span> 没有对应备份记录的残留载荷，点击下方按钮一键清理。</>
                : '没有孤儿载荷——当前全部数据载荷都有对应的备份记录，无需清理。'}
            </div>
            <Button onClick={cleanPayloadOrphans}
              disabled={busy || payloadOrphans.length === 0}
              title="删除所有没有对应备份记录的残留载荷" variant="danger" size="md" className="flex items-center text-danger">
              <Trash2 size={12} /> 清理孤儿载荷
            </Button>
          </div>

          {!loaded && <div className="text-center text-ink-500 text-12">加载中…</div>}
          {loaded && backups.length === 0 && (
            <div className="text-center text-ink-500 text-12 py-8">还没有任何自动备份——打开项目写作一段时间后会自动生成。</div>
          )}
        </div>
        <input ref={fileInput} type="file" accept=".json,application/json" className="hidden" onChange={onFile} />
        <input ref={backupFileInput} type="file" accept=".json,application/json" className="hidden" onChange={onBackupFile} />
      </Modal>

      {/* v1.6：应用内输入弹窗（替代浏览器 prompt，桌面端可用） */}
      <PromptModal
        open={!!pwdPrompt}
        title={pwdPrompt?.kind === 'export' ? '设置项目包密码' : '输入项目包密码'}
        label={pwdPrompt?.kind === 'export'
          ? '留空 = 不加密，直接导出明文项目包；加密后对方需输入同一密码才能导入。'
          : '该项目包已加密，请输入导出时设置的密码。'}
        password
        allowEmpty={pwdPrompt?.kind === 'export'}
        confirmText={pwdPrompt?.kind === 'export' ? '导出' : '导入'}
        onSubmit={pwdPrompt?.kind === 'export' ? submitExportPwd : submitImportPwd}
        onCancel={() => setPwdPrompt(null)}
      />
    </>
  )
}
