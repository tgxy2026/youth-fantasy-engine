import { useEffect, useState, useCallback, useMemo, useRef } from 'react'
import * as db from '@/lib/db'
import type { ProjectBundle } from '@/lib/db'
import { listBackups, type BackupMeta } from '@/lib/db/backups'
import type { Project } from '@/lib/types'
import { isDemoProjectName } from '@/lib/constants'
import {
  BookPlus, FileDown, Loader2, ImageIcon, Compass,
  BookOpen, MessagesSquare, ChevronDown, Plus,
} from 'lucide-react'
import { lazyPage } from '@/components/common/LazyPage'
import { Modal } from '@/components/dialogs/Modal'
import { Z } from '@/lib/app/zLayer'
// 3.5.0 · 投稿广场：项目中心入口（没有打开任何书时也能进广场）
import { openCommunity } from '@/lib/community/entry'
// 3.9.1 · 新稿未读角标（模块级快照，只读）
import NavBadge from '@/components/common/NavBadge'
import { useCommunityBadge } from '@/components/community/useCommunityBadge'
import BackupReminder from '@/components/app/BackupReminder'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import BrandMark from '@/components/common/BrandMark'
import { downloadBlob } from '@/lib/storage/zip'
import { markExported } from '@/lib/sync/backupReminder'
import { rebuildKbIndexAfterRestore } from '@/lib/search/kbRestoreIndex'
import { invalidateTemplateCache } from '@/lib/templates/cache'
import { importProjectBundleWithMatch, formatImportFlowToast } from '@/components/app/importProjectFlow'
import { decryptJSON, isEncrypted } from '@/lib/storage/crypto'
import PromptModal from '@/components/dialogs/PromptModal'
import { APP_VERSION_LABEL } from '@/lib/app/env'
import { usePersistedBool } from '@/lib/settings/uiPrefs'
import { DEFAULT_PACK, normalizeGenrePack, setActivePack } from '@/lib/schemaTemplates/index'
import { getGenreToAIFor, setGenreToAIFor } from '@/lib/ai/aiGenreHint'
import workbenchBg from '@/assets/workbench-bg.png'
import { Button } from '@/components/common/Button'
import CloudSyncPanel from '@/components/app/CloudSyncPanel'
import { useImageDrop } from '@/components/common/ImageDropZone'
import { appIconSupported } from '@/lib/app/desktop'
import { loadProjectIntroTexts } from '@/lib/app/projectIntroForm'
import ProjectHubDetail, { type ProjectHubRow } from '@/components/app/ProjectHubDetail'
import ProjectCatalogRow from '@/components/app/ProjectCatalogRow'
import ProjectCatalogFilters, { type ProjectFilterType, type ProjectSortKey } from '@/components/app/ProjectCatalogFilters'
import ProjectCreateForm, { type CreateFormValue } from '@/components/app/ProjectCreateForm'
import {
  collectionProjectSpec, matchesProjectCatalogFilter, projectShapeKeyOf, PROJECT_SHAPE_LABELS,
} from '@/lib/app/projectPresets'
import {
  collectHubGroups, matchesHubGroupFilter, readHubGroupNames, writeHubGroupNames,
} from '@/lib/app/projectHubGroups'
import ProjectEditDialog, { type EditFormValue } from '@/components/app/ProjectEditDialog'
import { ProjectHubNoProjects, ProjectHubNoSelection } from '@/components/app/ProjectHubEmptyStates'

const HelpCenter = lazyPage(() => import('@/components/help/HelpCenter'), '帮助中心')
const BackupManager = lazyPage(() => import('@/components/app/BackupManager'), '备份管理')
const FeatureSelectModal = lazyPage(() => import('@/components/dialogs/FeatureSelectModal'), '功能选择')
const AppIconDialog = lazyPage(() => import('@/components/settings/AppIconDialog'), '应用图标')
const SeriesCodexDialog = lazyPage(() => import('@/components/series/SeriesCodexDialog'), '系列母库')

interface Props {
  onOpen: (projectId: string) => void
  /**
   * 重新观看新手引导（A1 遗留补全）。
   * 向导本来只弹一次（写过 `welcomeDone` 就不再出现），这里给一条**重看的路子**；
   * 只切显示、不删任何数据 —— 重看时点「跳过，直接进入项目管理」即回到本页。
   */
  onReplayWelcome?: () => void
}

type Row = ProjectHubRow

type FilterType = ProjectFilterType
type SortKey = ProjectSortKey

export default function ProjectHub({ onOpen, onReplayWelcome }: Props) {
  const [projects, setProjects] = useState<Row[]>([])
  // 3.9.1 · 广场新稿角标（数字形态：这是唯一放得下 `99+` 的入口）
  const communityBadge = useCommunityBadge()
  const [loaded, setLoaded] = useState(false)
  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState<CreateFormValue>({ name: '', cover: '', projectType: 'full', features: [], genre: DEFAULT_PACK, shape: 'novel' })
  const [busy, setBusy] = useState(false)
  /** 3.3.1 · P4：未打开项目也能读手册（规划 §4.3「项目管理页也提供手册入口」） */
  const [helpOpen, setHelpOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  // 方案 D（目录 + 详情工作台）：左栏筛选 / 排序 / 当前选中作品
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [filterType, setFilterType] = useState<FilterType>('all')
  const [sortBy, setSortBy] = useState<SortKey>('recent')
  // 4.1.6 (M9)：项目中心书架自定义分组（工作区全局列表，不占用项目级 settingsKV）
  const [savedHubGroups, setSavedHubGroups] = useState<string[]>(() => readHubGroupNames())
  const [hubGroupFilter, setHubGroupFilter] = useState<string>('all')
  const [hubGroupPrompt, setHubGroupPrompt] = useState<{ mode: 'create' | 'rename'; project?: Row; oldName?: string } | null>(null)
  const hubGroups = useMemo(() => collectHubGroups(savedHubGroups, projects), [savedHubGroups, projects])
  const [recentBackups, setRecentBackups] = useState<BackupMeta[]>([])
  // 🔴 2.7.2：`genre` 加进编辑表单 —— 题材改到「新建项目 / 编辑项目」两处选了，
  //    页签里不再提供切换 ⇒ 这里成了老项目改题材的**唯一入口**，不能缺。
  // 3.0：题材「要不要告诉 AI」—— 与题材同处一地（编辑项目是老项目改题材的唯一入口）。
  // 默认关（见 aiGenreHint）；读的是**被编辑的那个项目**，不是当前打开的项目。
  const [editForm, setEditForm] = useState<EditFormValue>({ name: '', cover: '', genre: '东方修真', projectType: 'full', features: [], genreToAI: false })
  // 功能勾选弹窗：createFeatures / editFeatures 为初始勾选集合（不含锁定项），分别服务于"新建自定义"与"编辑自定义"
  const [featureModal, setFeatureModal] = useState<{ mode: 'create' | 'edit'; initial: string[] } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const coverRef = useRef<HTMLInputElement>(null)
  const editCoverRef = useRef<HTMLInputElement>(null)
  /**
   * 此刻正在编辑的项目 id（3.0）。
   *
   * 🔴 为什么不用 `editingId` 或书名做判据：读「把作品题材告诉 AI」是**异步**的，
   *    回来时要确认"还是那张卡片"。用 state 比会拿到闭包里的旧值；
   *    用书名比更糟 —— 作者点开编辑顺手改掉书名，回调就会被守卫拦下，
   *    开关停在"未勾选"而库里其实是开的（假象：设置丢了）。
   */
  const editPidRef = useRef<string | null>(null)
  const [backupPid, setBackupPid] = useState<string | null>(null)
  /** 顶栏「帮助」下拉菜单展开态（含「新手引导」「使用指南」） */
  const [helpMenuOpen, setHelpMenuOpen] = useState(false)
  // 3.1.2 · 应用图标（桌面快捷方式）切换：入口只在**支持**的形态下出现
  //   （桌面安装版 + Windows 才有 .lnk；便携版 / 浏览器恒 false ⇒ 不显示按钮，而不是点了才报错）
  const [appIconOpen, setAppIconOpen] = useState(false)
  const [seriesProject, setSeriesProject] = useState<Row | null>(null)
  const [appIconOk, setAppIconOk] = useState(false)
  useEffect(() => { void appIconSupported().then(setAppIconOk) }, [])
  // 内置背景开关（2.6.1）：与侧栏弹窗同键，跨实例同步
  const [bgHidden] = usePersistedBool('workbench-bg-hidden', false)
  const [backupName, setBackupName] = useState('')
  const [importPwdText, setImportPwdText] = useState<string | null>(null)

  const load = useCallback(async () => {
    const list = await db.getAllProjects()
    // 🔴 2026-09-22 六维审计 P2：改走批量版 —— 原先逐个 `getProjectStats` 是 N 项目 × 2 次全表读。
    const statsMap = await db.getProjectsStats(list.map(p => p.id))
    // 3.7.5：简介改读《作品信息》的「正式简介 / 一句话简介」，没填才回退旧 `intro`
    const introTexts = await loadProjectIntroTexts(list)
    const withStats = list.map(p => ({ ...p, stats: statsMap[p.id], introText: introTexts[p.id] ?? '' }))
    setProjects(withStats)
    setLoaded(true)
  }, [])

  useEffect(() => { load() }, [load])

  const filteredProjects = useMemo(() => {
    const kw = query.trim().toLowerCase()
    const base = projects.filter(p => {
      if (!matchesProjectCatalogFilter(p, filterType)) return false
      if (!matchesHubGroupFilter(p, hubGroupFilter)) return false
      if (!kw) return true
      // 3.7.5：搜索也认《作品信息》里的简介（卡片显示的是它，搜不到就成了两套）
      return p.name.toLowerCase().includes(kw)
        || (p.introText ?? p.intro ?? '').toLowerCase().includes(kw)
    })
    return [...base].sort((a, b) => {
      if (sortBy === 'words') return (b.stats?.words ?? 0) - (a.stats?.words ?? 0)
      if (sortBy === 'created') return b.createdAt - a.createdAt
      if (sortBy === 'name') return a.name.localeCompare(b.name, 'zh')
      return b.updatedAt - a.updatedAt
    })
  }, [projects, query, filterType, hubGroupFilter, sortBy])

  const setProjectHubGroup = useCallback(async (project: Row, group: string | null) => {
    const nextGroup = group?.trim() || undefined
    await db.updateProject({ id: project.id, hubGroup: nextGroup })
    setProjects(prev => prev.map(p => (p.id === project.id ? { ...p, hubGroup: nextGroup } : p)))
    showToast(nextGroup ? `已移入分组「${nextGroup}」` : '已移出分组', 'success')
  }, [])

  const submitHubGroupPrompt = async (raw: string) => {
    const p = hubGroupPrompt
    setHubGroupPrompt(null)
    const name = raw.trim()
    if (!p || !name) return
    if (p.mode === 'create') {
      const next = collectHubGroups([...savedHubGroups, name], projects)
      writeHubGroupNames(next)
      setSavedHubGroups(next)
      if (p.project) await setProjectHubGroup(p.project, name)
      else showToast(`已新建分组「${name}」`, 'success')
    } else if (p.oldName && name !== p.oldName) {
      const old = p.oldName
      const next = collectHubGroups(savedHubGroups.map(g => (g === old ? name : g)), projects.map(x => (x.hubGroup === old ? { ...x, hubGroup: name } : x)))
      writeHubGroupNames(next)
      setSavedHubGroups(next)
      const affected = projects.filter(x => x.hubGroup === old)
      await Promise.all(affected.map(x => db.updateProject({ id: x.id, hubGroup: name })))
      setProjects(prev => prev.map(x => (x.hubGroup === old ? { ...x, hubGroup: name } : x)))
      if (hubGroupFilter === old) setHubGroupFilter(name)
      showToast(`分组已改名为「${name}」`, 'success')
    }
  }

  const removeHubGroup = async (name: string) => {
    const affected = projects.filter(x => x.hubGroup === name)
    if (!await confirmDialog({
      title: '移除分组',
      message: affected.length > 0
        ? `移除分组「${name}」？其中的 ${affected.length} 本作品将回到「未分组」，不会删除任何作品。`
        : `移除空分组「${name}」？`,
    })) return
    const next = savedHubGroups.filter(g => g !== name)
    writeHubGroupNames(next)
    setSavedHubGroups(next)
    await Promise.all(affected.map(x => db.updateProject({ id: x.id, hubGroup: undefined })))
    setProjects(prev => prev.map(x => (x.hubGroup === name ? { ...x, hubGroup: undefined } : x)))
    if (hubGroupFilter === name) setHubGroupFilter('all')
    showToast(`已移除分组「${name}」`, 'success')
  }

  const selected = useMemo(
    () => filteredProjects.find(p => p.id === selectedId) ?? filteredProjects[0] ?? null,
    [filteredProjects, selectedId],
  )

  useEffect(() => {
    if (filteredProjects.length === 0) {
      if (selectedId !== null) setSelectedId(null)
      return
    }
    if (!selectedId || !filteredProjects.some(p => p.id === selectedId)) {
      setSelectedId(filteredProjects[0].id)
    }
  }, [filteredProjects, selectedId])

  useEffect(() => {
    const pid = selected?.id
    if (!pid) {
      setRecentBackups([])
      return
    }
    let cancelled = false
    void listBackups(pid)
      .then(list => { if (!cancelled) setRecentBackups(list) })
      .catch(() => { if (!cancelled) setRecentBackups([]) })
    return () => { cancelled = true }
  }, [selected?.id, backupPid])

  const selectProject = (id: string) => {
    setSelectedId(id)
    if (creating) setCreating(false)
    if (editingId && editingId !== id) {
      editPidRef.current = null
      setEditingId(null)
    }
  }

  const pickCover = (file: File) => {
    if (file.size > 2 * 1024 * 1024) { showToast('封面图片请控制在 2MB 以内', 'error'); return }
    const reader = new FileReader()
    reader.onload = () => setForm(f => ({ ...f, cover: String(reader.result) }))
    reader.readAsDataURL(file)
  }

  const pickEditCover = (file: File) => {
    if (file.size > 2 * 1024 * 1024) { showToast('封面图片请控制在 2MB 以内', 'error'); return }
    const reader = new FileReader()
    reader.onload = () => setEditForm(f => ({ ...f, cover: String(reader.result) }))
    reader.readAsDataURL(file)
  }

  // 3.2.0：封面支持拖拽（新建弹窗 / 编辑弹窗各一处，落点就是那张 88×123 的封面位）。
  // 🔴 顺带补上一个老洞：`pickCover` 原先**只查体积不查类型**，选中一个 .txt 也会被 base64 进封面，
  //    现在非图片在 `planImageDrop` 就被挡下并说明原因。
  const dropCreateCover = useImageDrop({ accept: 'image/*', onFile: pickCover })
  const dropEditCover = useImageDrop({ accept: 'image/*', onFile: pickEditCover })

  const startEdit = (p: Row) => {
    const isCustom = (p.projectType ?? 'full') === 'custom'
    setEditForm({
      name: p.name, cover: p.cover ?? '',
      genre: normalizeGenrePack(p.genre),
      projectType: isCustom ? 'custom' : 'full', features: p.features ?? [],
      // 先按默认（关）渲染，读到真值再补 —— 读设置是异步的，不该把弹开卡片卡住
      genreToAI: false,
    })
    setSelectedId(p.id)
    setCreating(false)
    setEditingId(p.id)
    editPidRef.current = p.id
    // 🔴 用 pid 版：这里编辑的**不一定是当前打开的项目**（`db.getSetting` 会读错那本）
    void getGenreToAIFor(p.id).then(v => {
      // 期间可能已经切到别的卡片 / 关掉编辑态 ⇒ 丢弃这次结果（按 pid 认，不看书名）
      if (editPidRef.current !== p.id) return
      setEditForm(f => ({ ...f, genreToAI: v }))
    })
  }

  const saveEdit = async () => {
    if (!editingId) return
    if (!editForm.name.trim()) { showToast('请输入书名', 'error'); return }
    setBusy(true)
    try {
      const patch: Partial<Project> & { id: string } = { id: editingId, name: editForm.name.trim(), cover: editForm.cover }
      // 🔴 题材变更要落库（下次打开才知道用哪套示例）；顺带刷模块级状态，当前窗口立刻生效
      if (editForm.genre) {
        patch.genre = editForm.genre
        setActivePack(editForm.genre)
      }
      if (editForm.projectType === 'custom') patch.features = editForm.features
      await db.updateProject(patch)
      // 3.0：题材「告诉 AI」开关（项目级）。先落项目记录，再写设置 —— 顺序无关，
      // 但两处都失败要给出同一句话，故放在同一个 try 里。
      await setGenreToAIFor(editingId, editForm.genreToAI)
      editPidRef.current = null
      setEditingId(null)
      await load()
    } catch (e) {
      showToast('保存失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally {
      setBusy(false)
    }
  }

  const create = async () => {
    if (!form.name.trim()) { showToast(form.shape === 'novel' ? '请输入书名' : '请输入合集名称', 'error'); return }
    const isCollection = form.shape !== 'novel'
    if (!isCollection && form.projectType === 'custom' && form.features.length === 0) { showToast('请先选择要启用的功能模块', 'error'); return }
    setBusy(true)
    try {
      // 题材（2.7.1）：写进 Project.genre ⇒ 决定「世界设定 / 力量体系 / 制度页签」用哪套模板。
      // 值就是四字包名（见 lib/schemaTemplates），故 AI 注入「类型：东方修真」天然可读。
      // 4.1.0：合集形态走 collectionProjectSpec（projectType=custom + 合集 features + collection 标记）
      const spec = isCollection ? collectionProjectSpec(form.shape as 'short-story' | 'essay') : null
      const p = await db.createProject(
        form.name.trim(), form.genre, '', form.cover,
        spec?.projectType ?? form.projectType,
        spec?.features ?? (form.projectType === 'custom' ? form.features : undefined),
        spec?.collection,
      )
      setCreating(false)
      setForm({ name: '', cover: '', projectType: 'full', features: [], genre: DEFAULT_PACK, shape: 'novel' })
      onOpen(p.id)
    } catch (e) {
      showToast('创建失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally {
      setBusy(false)
    }
  }

  const createDemo = async () => {
    if (!await confirmDialog({
      title: '创建示范项目',
      message: '创建示范项目「吞天神脉」？\n将写入示例宇宙（陈渊·苍澜大陆）的全部范例数据：三卷三十章正文（约十二万字）、设定表单、角色卡、伏笔、时间脉络、码字统计，以及酒馆模式的背景设定与一个可直接开演的剧情推演场景。可用于体验和测试各项功能。',
    })) return
    setBusy(true)
    try {
      const { createDemoProject } = await import('@/lib/app/seedData')
      const id = await createDemoProject()
      setBusy(false)
      onOpen(id)
    } catch (e) {
      setBusy(false)
      showToast(`创建失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    }
  }

  const removeProject = async (p: Row) => {
    if (!await confirmDialog({
      title: '删除项目',
      message: `确定删除项目「${p.name}」？\n其全部设定、大纲与正文将一并删除，界面上不可恢复！\n\n删除前会自动做一份备份，之后可在「备份与恢复 → 孤儿备份清理」里恢复为副本（示范项目不参与备份）。`,
      danger: true,
    })) return
    setBusy(true)
    try {
      // 🔴 3.8.2 深查：删除项目是硬删（界面无回收站），先强制预备份；
      //    备份失败就不删 —— 与「恢复备份 / 用云端覆盖」同一条红线。
      let meta: Awaited<ReturnType<typeof db.createAutoBackup>> = null
      try {
        meta = await db.createAutoBackup(p.id, 'manual', '删除项目前自动备份')
      } catch (e) {
        showToast('删除前自动备份失败，已取消删除：' + (e instanceof Error ? e.message : String(e)), 'error', 7000)
        return
      }
      const demo = isDemoProjectName(p.name)
      if (!meta && !demo) {
        showToast('删除前自动备份没有建成（未知原因），为免无法找回，已取消删除', 'error', 7000)
        return
      }
      await db.deleteProject(p.id)
      showToast(meta
        ? '项目已删除；需要时可到「备份与恢复 → 孤儿备份清理」恢复为副本'
        : '示范项目已删除（示范项目不参与备份，可随时重新创建）', 'success', 6000)
      await load()
    } catch (e) {
      showToast('删除失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally {
      setBusy(false)
    }
  }

  const exportProject = async (p: Row) => {
    const bundle = await db.exportProject(p.id)
    downloadBlob(
      `青春幻想引擎-项目包-${p.name}-${new Date().toISOString().slice(0, 10)}.json`,
      new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }),
    )
    // OPT-011：这是**单本书**项目包（不是整库）—— 说清去哪导入，避免用户拿去
    // 数据坞的「导入数据文件」被拒后卡住（2026-10-19 社区反馈复现结论）
    showToast(`已导出《${p.name}》项目包（单本书，含同源标识；如需加密请到「备份与恢复 → 导出项目包（可加密）」）。\n换设备还原或合并更新请用「项目中心」顶栏的「导入项目包」；整体搬迁请用左下角数据坞的「导出全部数据」。`, 'success', 7000)
    markExported() // #031：记录「已导出到外部文件」，提醒据此重新计时
  }

  const finishImportBundle = async (bundle: ProjectBundle) => {
    const result = await importProjectBundleWithMatch(bundle)
    if (result.mode === 'cancelled') return
    void rebuildKbIndexAfterRestore(result.projectId)
    if (result.mode === 'updated') invalidateTemplateCache()
    const notice = formatImportFlowToast(result)
    showToast(notice.message, notice.type, notice.duration)
    onOpen(result.projectId)
  }

  const importProject = async (file: File) => {
    try {
      const text = await file.text()
      if (isEncrypted(text)) {
        setImportPwdText(text)
        return
      }
      await finishImportBundle(JSON.parse(text) as ProjectBundle)
    } catch (e) {
      showToast(`导入失败：${(e instanceof Error ? e.message : String(e)) || '未知原因（原数据未改动）'}`, 'error')
    }
  }

  const submitImportPwd = async (pwd: string) => {
    const text = importPwdText
    setImportPwdText(null)
    if (!text) return
    try {
      const bundle = await decryptJSON<ProjectBundle>(text, pwd)
      await finishImportBundle(bundle)
    } catch (e) {
      showToast(`导入失败：${(e instanceof Error ? e.message : String(e)) || '密码错误或文件损坏'}`, 'error')
    }
  }

  if (!loaded) {
    return <div className="h-screen flex items-center justify-center text-ink-400 text-sm gap-2"><Loader2 size={14} className="animate-spin" /> 加载中…</div>
  }

  const editingProject = editingId ? projects.find(p => p.id === editingId) ?? null : null
  const closeEdit = () => { editPidRef.current = null; setEditingId(null) }

  const listGroups = sortBy === 'recent'
    ? [{ key: 'recent', label: '最近活动', items: filteredProjects }]
    : (['full', 'custom', 'short-story', 'essay'] as const).map(key => ({
        key,
        label: PROJECT_SHAPE_LABELS[key],
        items: filteredProjects.filter(p => projectShapeKeyOf(p) === key),
      })).filter(g => g.items.length > 0)

  return (
    <div data-project-hub className="min-h-screen lg:h-[calc(100vh/var(--ui-zoom,1))] bg-transparent overflow-x-hidden overflow-y-auto lg:overflow-hidden relative flex flex-col">
      {/* 与项目内页一致：金色线稿背景，透明底、置于最底层从半透明面板后透出（2.6.1 起受侧栏「背景」开关控制） */}
      {!bgHidden && (
        <div
          className="absolute inset-0 pointer-events-none bg-cover bg-center bg-no-repeat opacity-100"
          style={{ backgroundImage: `url(${workbenchBg})`, zIndex: Z.pageBackdrop }}
          aria-hidden
        />
      )}

      {/* 工坊顶栏（对齐方案 D：极简 5 控件） */}
      <header
        className="relative shrink-0 border-b border-ink-700/65 yfe-surface-1 shadow-sm px-5 lg:px-7 py-3 flex flex-wrap items-center justify-between gap-3"
        style={{ zIndex: Z.pagePanel }}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="inline-flex items-center justify-center w-9 h-9 rounded-[11px] bg-gradient-to-br from-amber/22 via-amber/10 to-transparent border border-amber/40 shadow-sm shadow-amber/15 shrink-0">
            <BrandMark size={22} className="text-amber" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base font-bold text-ink-50 tracking-tight flex items-center gap-2">
              <span>青春幻想引擎</span>
              <span className="px-1.5 py-0.5 rounded-md border border-ink-700/70 bg-ink-900/75 text-11 font-normal text-ink-400 ws-num">
                {APP_VERSION_LABEL}
              </span>
            </h1>
          </div>
        </div>

        <div className="flex flex-wrap gap-2 items-center justify-end">
          <Button variant="secondary" size="md" onClick={createDemo} disabled={busy} title="一键创建含完整示例数据的测试项目">
            <BookPlus size={14} /> 创建示范项目
          </Button>
          <Button variant="secondary" size="md" onClick={() => fileRef.current?.click()} title="从 .json 项目包导入（支持加密包；同源项目可更新合并，也可另存为新副本）">
            <FileDown size={14} /> 导入项目包
          </Button>
          {/* 3.5.0 · 投稿广场：不依赖打开任何一本书；未登录可浏览，登录后才能投稿 */}
          <Button variant="secondary" size="md" onClick={openCommunity} title="打开投稿广场（可浏览、投稿、评论与排行）">
            <MessagesSquare size={14} /> 投稿广场
            <NavBadge
              count={communityBadge.square}
              dim={communityBadge.stream === 'degraded'}
            />
          </Button>
          <CloudSyncPanel inline block={false} showState={false} size="md" onProjectsChanged={load} />
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={e => {
              const f = e.target.files?.[0]
              if (f) importProject(f)
              e.target.value = ''
            }}
          />
          {appIconOk && (
            <Button
              variant="secondary"
              size="md"
              onClick={() => setAppIconOpen(true)}
              title="应用图标：切换桌面快捷方式的图标（桌面 / 开始菜单同时生效）"
            >
              <ImageIcon size={14} /> <span>应用图标</span>
            </Button>
          )}

          <div className="relative">
            <Button
              variant="secondary"
              size="md"
              onClick={() => setHelpMenuOpen(o => !o)}
              title="帮助：新手引导、使用指南"
              aria-haspopup="menu"
              aria-expanded={helpMenuOpen}
              className="flex items-center gap-1.5"
            >
              <Compass size={14} /> 帮助
              <ChevronDown size={11} className="opacity-70" />
            </Button>
            {helpMenuOpen && (
              <>
                <div className="fixed inset-0" style={{ zIndex: Z.pagePanel }} onClick={() => setHelpMenuOpen(false)} aria-hidden />
                <div
                  className="absolute right-0 top-full mt-1.5 min-w-[196px] bg-ink-850 border border-ink-700 rounded-[10px] shadow-2xl p-1.5 ws-surface"
                  style={{ zIndex: Z.pagePanelTop }}
                  role="menu"
                >
                  {onReplayWelcome && (
                    <Button variant="bare" role="menuitem"
                      onClick={() => { setHelpMenuOpen(false); onReplayWelcome() }}
                      className="w-full !justify-start px-2.5 py-1.5 rounded-md text-12 text-ink-100 hover:bg-ink-700 flex items-center gap-2"
                      title="重新看一遍新手引导（三选一 + 顺手指引）—— 不会改动任何已有数据"
                    >
                      <Compass size={12} className="text-amber shrink-0" />
                      <span className="flex-1 min-w-0 text-left whitespace-nowrap">新手引导</span>
                    </Button>
                  )}
                  <Button variant="bare" role="menuitem"
                    onClick={() => { setHelpMenuOpen(false); setHelpOpen(true) }}
                    className="w-full !justify-start px-2.5 py-1.5 rounded-md text-12 text-ink-100 hover:bg-ink-700 flex items-center gap-2"
                    title="不用打开项目也能查使用手册、问功能用法"
                  >
                    <BookOpen size={12} className="text-amber shrink-0" />
                    <span className="flex-1 min-w-0 text-left whitespace-nowrap">使用指南</span>
                  </Button>
                </div>
              </>
            )}
          </div>

          <span className="hidden sm:block h-5 w-px bg-ink-700/60 mx-0.5" aria-hidden />

          <Button
            variant="primary"
            solid
            size="md"
            onClick={() => { editPidRef.current = null; setEditingId(null); setCreating(true) }}
            className="font-medium"
          >
            <Plus size={14} /> 新建小说项目
          </Button>
        </div>
      </header>

      {/* 方案 D 主分栏：左侧 340px 目录 + 右侧工作台详情 */}
      <div className="relative flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[340px_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]" style={{ zIndex: Z.pageHandle }}>
        {/* 左栏：作品目录（搜索 / 排序 / 胶囊筛选 + 独立滚动） */}
        <aside className="border-b lg:border-b-0 lg:border-r border-ink-700/65 yfe-surface-1 flex flex-col min-h-0 max-h-[340px] lg:max-h-none">
          <ProjectCatalogFilters
            query={query}
            onQuery={setQuery}
            filterType={filterType}
            onFilterType={setFilterType}
            sortBy={sortBy}
            onSortBy={setSortBy}
            projectCount={projects.length}
          />
          {hubGroups.length > 0 && (
            <div className="px-3 pb-2 flex flex-wrap items-center gap-1 border-b border-ink-700/40">
              {[{ key: 'all', label: '全部分组' }, ...hubGroups.map(g => ({ key: g, label: g })), { key: '__ungrouped__', label: '未分组' }].map(it => (
                <button
                  key={it.key}
                  type="button"
                  onClick={() => setHubGroupFilter(it.key)}
                  className={`px-2 py-0.5 rounded-full text-10 border transition-colors ${hubGroupFilter === it.key ? 'border-amber/40 bg-amber/15 text-amber' : 'border-ink-700/70 text-ink-400 hover:text-ink-200'}`}
                >
                  {it.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setHubGroupPrompt({ mode: 'create' })}
                className="px-1.5 py-0.5 rounded-full text-10 text-ink-500 hover:text-amber"
                title="新建书架分组"
              >
                + 分组
              </button>
              {hubGroupFilter !== 'all' && hubGroupFilter !== '__ungrouped__' && (
                <>
                  <button type="button" onClick={() => setHubGroupPrompt({ mode: 'rename', oldName: hubGroupFilter })} className="px-1 py-0.5 text-10 text-ink-500 hover:text-amber">改名</button>
                  <button type="button" onClick={() => void removeHubGroup(hubGroupFilter)} className="px-1 py-0.5 text-10 text-ink-500 hover:text-danger">移除</button>
                </>
              )}
            </div>
          )}

          <div
            className="flex-1 min-h-0 overflow-y-auto px-2.5 pb-2 space-y-1"
            style={{ paddingBottom: 'min(calc(var(--dock-height, 0px) + 2.5rem), 340px)' }}
          >
            {projects.length === 0 ? (
              <div className="mx-1 my-3 rounded-xl border border-dashed border-ink-700/80 px-4 py-8 text-center text-12 text-ink-500">
                暂无作品
              </div>
            ) : filteredProjects.length === 0 ? (
              <div className="mx-1 my-3 rounded-xl border border-dashed border-ink-700/80 px-4 py-8 text-center text-12 text-ink-500">
                没有匹配的作品
              </div>
            ) : (
              listGroups.map(group => (
                <div key={group.key} className="mb-1.5">
                  <div className="px-2 pt-2.5 pb-1.5 text-11 tracking-wider text-ink-500 flex items-center gap-1.5">
                    <span>{group.label}</span>
                    <span className="px-1.5 py-px rounded bg-ink-800/90 text-ink-400 border border-ink-700/70 ws-num">{group.items.length}</span>
                  </div>
                  <div className="space-y-1">
                    {group.items.map(p => (
                      <ProjectCatalogRow
                        key={p.id}
                        project={p}
                        active={!creating && selected?.id === p.id}
                        onSelect={() => selectProject(p.id)}
                        onOpen={() => onOpen(p.id)}
                      />
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        </aside>

        {/* 右栏：工作台详情区（自适应视口铺满，正文章节在内部框体滚动，不产生多余整页滚动条） */}
        <main className="min-w-0 min-h-0 flex flex-col lg:overflow-y-auto px-5 lg:px-8 pt-5 pb-5 page-enter">
          <div className="w-full flex-1 min-h-0 flex flex-col">
            <BackupReminder variant="hub" hasProject={false} />

            {/* 新建表单 */}
            {creating ? (
              <ProjectCreateForm
                form={form}
                setForm={setForm}
                busy={busy}
                onCreate={create}
                onClose={() => setCreating(false)}
                onRequestFeatures={initial => setFeatureModal({ mode: 'create', initial })}
                dropCover={dropCreateCover}
                coverInputRef={coverRef}
                onPickCover={pickCover}
              />
            ) : projects.length === 0 ? (
              <ProjectHubNoProjects
                busy={busy}
                onCreate={() => setCreating(true)}
                onCreateDemo={createDemo}
                onImport={() => fileRef.current?.click()}
              />
            ) : !selected ? (
              <ProjectHubNoSelection onReset={() => { setQuery(''); setFilterType('all'); setHubGroupFilter('all') }} />
            ) : (
              <ProjectHubDetail
                selected={selected}
                recentBackups={recentBackups}
                hubGroups={hubGroups}
                onSetHubGroup={(p, g) => void setProjectHubGroup(p, g)}
                onCreateHubGroupFor={p => setHubGroupPrompt({ mode: 'create', project: p })}
                onOpen={onOpen}
                onEdit={startEdit}
                onExport={exportProject}
                onExportCompendium={async p => {
                  try {
                    db.setCurrentProject(p.id)
                    const { exportSettingCompendium } = await import('@/lib/storage/exporter')
                    await exportSettingCompendium(p.name)
                  } catch (e) {
                    showToast('导出设定集失败：' + (e instanceof Error ? e.message : String(e)), 'error')
                  }
                }}
                onExportHtmlBible={async p => {
                  try {
                    db.setCurrentProject(p.id)
                    const { exportSettingBibleHtml } = await import('@/lib/storage/htmlBibleExporter')
                    await exportSettingBibleHtml(p.name)
                  } catch (e) {
                    showToast('导出 HTML 设定百科失败：' + (e instanceof Error ? e.message : String(e)), 'error')
                  }
                }}
                onOpenSeriesCodex={p => setSeriesProject(p)}
                onOpenBackup={p => { setBackupName(p.name); setBackupPid(p.id) }}
                onDelete={removeProject}
              />
            )}
          </div>
        </main>
      </div>

      <PromptModal
        open={!!hubGroupPrompt}
        title={hubGroupPrompt?.mode === 'rename' ? '重命名书架分组' : '新建书架分组'}
        label="分组名称"
        defaultValue={hubGroupPrompt?.oldName ?? ''}
        placeholder="例如：连载中、完结归档、废稿脑洞"
        onSubmit={v => void submitHubGroupPrompt(v)}
        onCancel={() => setHubGroupPrompt(null)}
      />
      {backupPid && (
        <BackupManager
          projectId={backupPid}
          projectName={backupName}
          onClose={() => setBackupPid(null)}
          onRestored={() => { setBackupPid(null); showToast('已恢复到所选历史版本，重新打开项目即可看到') }}
          onImported={onOpen}
        />
      )}

      {editingId && (
        <ProjectEditDialog
          form={editForm}
          setForm={setEditForm}
          collectionKind={editingProject?.collection?.kind ?? null}
          projectName={editingProject?.name ?? null}
          busy={busy}
          onCancel={closeEdit}
          onSave={saveEdit}
          onRequestFeatures={initial => setFeatureModal({ mode: 'edit', initial })}
          dropCover={dropEditCover}
          coverInputRef={editCoverRef}
          onPickCover={pickEditCover}
        />
      )}

      {featureModal && (
        <FeatureSelectModal
          title={featureModal.mode === 'create' ? '选择自定义项目功能' : '编辑项目功能'}
          initialSelected={featureModal.initial}
          onConfirm={features => {
            if (featureModal.mode === 'create') setForm(f => ({ ...f, features }))
            else setEditForm(f => ({ ...f, features }))
            setFeatureModal(null)
          }}
          onClose={() => setFeatureModal(null)}
        />
      )}

      {appIconOpen && <AppIconDialog onClose={() => setAppIconOpen(false)} />}
      {seriesProject && (
        <SeriesCodexDialog
          project={seriesProject}
          allProjects={projects}
          onClose={() => setSeriesProject(null)}
          onChanged={load}
        />
      )}
      <PromptModal
        open={importPwdText !== null}
        title="输入项目包密码"
        label="该项目包已加密，请输入导出时设置的密码。"
        password
        confirmText="导入"
        onSubmit={submitImportPwd}
        onCancel={() => setImportPwdText(null)}
      />
      {helpOpen && (
        <Modal open onClose={() => setHelpOpen(false)} title="使用答疑助手" width="2xl" maxHeight="86vh" className="help-modal">
          {/* projectOpen={false}：这里没有打开项目，所有「前往功能」禁用并说明要先开项目 */}
          <HelpCenter
            onNavigate={() => showToast('先打开一个项目，才能跳到这个功能页', 'info')}
            ctx={{ type: 'full', features: [] }}
            projectOpen={false}
            receiveArticleRequests={false}
          />
        </Modal>
      )}
    </div>
  )
}
