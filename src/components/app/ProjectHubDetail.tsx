import {
  BookText, ChevronRight, Clock, FileText, FileUp, FolderOpen, History, Layers, Pencil, Shield, Trash2,
} from 'lucide-react'
import type * as db from '@/lib/db'
import type { BackupKind, BackupMeta } from '@/lib/db/backups'
import type { Project } from '@/lib/types'
import { normalizeGenrePack } from '@/lib/schemaTemplates/index'
import { projectShapeKeyOf, PROJECT_SHAPE_LABELS } from '@/lib/app/projectPresets'
import { Button } from '@/components/common/Button'
import SafeImage from '@/components/common/SafeImage'
import Tooltip from '@/components/common/Tooltip'
import ProjectAutoCover from '@/components/app/ProjectAutoCover'
import ReaderLaunchButton from '@/components/reader/ReaderLaunchButton'

export interface ProjectHubRow extends Project {
  stats?: db.ProjectStats
  /** 3.7.5：卡片简介位与搜索读的文案（《作品信息》正式简介 → 一句话简介 → 旧 `intro`） */
  introText?: string
}

const BACKUP_KIND_LABEL: Record<BackupKind, string> = {
  auto5min: '定时滚动备份',
  daily: '每日首次打开',
  manual: '手动备份',
  frozen: '定稿版本',
}

export function formatRelativeDay(ts: number): string {
  const days = Math.floor((Date.now() - ts) / 86_400_000)
  if (days <= 0) return '今天'
  if (days === 1) return '昨天'
  if (days < 30) return `${days} 天前`
  return new Date(ts).toLocaleDateString()
}

function formatBackupTime(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

interface Props {
  selected: ProjectHubRow
  recentBackups: BackupMeta[]
  hubGroups?: string[]
  onSetHubGroup?: (project: ProjectHubRow, group: string | null) => void
  onCreateHubGroupFor?: (project: ProjectHubRow) => void
  onOpen: (projectId: string) => void
  onEdit: (project: ProjectHubRow) => void
  onExport: (project: ProjectHubRow) => void
  onExportCompendium: (project: ProjectHubRow) => void
  onExportHtmlBible: (project: ProjectHubRow) => void
  onOpenSeriesCodex?: (project: ProjectHubRow) => void
  onOpenBackup: (project: ProjectHubRow) => void
  onDelete: (project: ProjectHubRow) => void
}

/**
 * 项目管理首页右侧详情工作台（从 ProjectHub 拆分）。
 * 保持「顶部 Bento 双列 + 底部最后编辑章节」框架不变，统一卡片材质、书封质感与排版层次。
 */
export default function ProjectHubDetail({
  selected,
  recentBackups,
  hubGroups = [],
  onSetHubGroup,
  onCreateHubGroupFor,
  onOpen,
  onEdit,
  onExport,
  onExportCompendium,
  onExportHtmlBible,
  onOpenSeriesCodex,
  onOpenBackup,
  onDelete,
}: Props) {
  const auto5minBackups = recentBackups.filter(bk => bk.kind === 'auto5min')
  const dailyBackups = recentBackups.filter(bk => bk.kind === 'daily')
  const genreName = normalizeGenrePack(selected.genre)
  const shapeKey = projectShapeKeyOf(selected)
  const shapeLabel = PROJECT_SHAPE_LABELS[shapeKey]
  const isCollection = shapeKey === 'short-story' || shapeKey === 'essay'
  const shapeHighlighted = shapeKey !== 'full'

  const titleSizeCls = selected.name.length <= 10
    ? 'text-[24px] 2xl:text-[28px] leading-snug'
    : selected.name.length <= 20
      ? 'text-[20px] 2xl:text-[23px] leading-snug'
      : 'text-[17px] 2xl:text-[19px] leading-snug'

  const renderBackupColumn = (
    title: string,
    items: BackupMeta[],
    emptyText: string,
  ) => (
    <div className="rounded-xl border border-ink-700/50 yfe-surface-3 px-3 py-2.5 flex flex-col min-h-0">
      <div className="flex items-center justify-between text-11 text-ink-400 mb-2 shrink-0">
        <span className="font-medium text-ink-200 flex items-center gap-1.5">
          <span className={`w-1.5 h-1.5 rounded-full ${items.length > 0 ? 'bg-amber/80' : 'bg-ink-600'}`} />
          {title}
        </span>
        <span className="ws-num text-ink-500">{items.length} 条</span>
      </div>
      {items.length === 0 ? (
        <p className="text-11 text-ink-500 my-auto leading-relaxed">{emptyText}</p>
      ) : (
        <ul className="flex-1 min-h-0 max-h-[120px] overflow-y-auto overflow-x-hidden divide-y divide-ink-700/45 px-1.5 -mx-1.5">
          {items.map(bk => (
            <li
              key={bk.id}
              className="flex items-center gap-2 py-1.5 first:pt-0 last:pb-0 text-11 text-ink-300 ws-num hover:bg-ink-800/55 rounded-md transition-colors"
            >
              <Clock size={11} className="text-ink-500 shrink-0" />
              <span
                className="min-w-0 flex-1 truncate"
                title={`${formatBackupTime(bk.createdAt)} · ${bk.label || BACKUP_KIND_LABEL[bk.kind]}`}
              >
                {formatBackupTime(bk.createdAt)}
              </span>
              <Button
                variant="secondary"
                size="xs"
                onClick={() => onOpenBackup(selected)}
              >
                恢复
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )

  return (
    <div key={selected.id} data-project-card={selected.id} className="flex-1 min-h-0 flex flex-col">
      {/* ① 顶部 Bento 双列：1280px–1440px 下上下排布防右侧三卡挤压；≥1536px(2xl) 才并排 */}
      <section className="shrink-0 grid grid-cols-1 2xl:grid-cols-[minmax(520px,580px)_minmax(0,1fr)] gap-4 mb-4 items-stretch">
        {/* 左侧：Hero 展示卡（实体书封 + 作品名/元信息/简介引文框/主操作） */}
        <div className="rounded-2xl border border-ink-700/75 yfe-surface-2 p-5 ws-surface relative overflow-hidden flex flex-col sm:flex-row items-stretch gap-5 min-w-0">
          <div
            aria-hidden
            className="absolute inset-0 pointer-events-none"
            style={{ background: 'radial-gradient(110% 80% at 95% 0%, rgb(var(--amber) / 0.08), transparent 60%)' }}
          />

          {/* 实体书封容器 */}
          {selected.cover ? (
            <div className="relative w-[200px] h-[300px] 2xl:w-[228px] 2xl:h-[342px] mx-auto sm:mx-0 rounded-r-xl rounded-l-[5px] border border-ink-700/80 shrink-0 shadow-lg overflow-hidden transition-transform duration-300 hover:-translate-y-0.5">
              <SafeImage
                src={selected.cover}
                alt={selected.name}
                retry={false}
                className="w-full h-full object-cover"
              />
              <div
                aria-hidden
                className="absolute inset-y-0 left-0 w-3 bg-gradient-to-r from-ink-950/35 via-ink-50/10 to-transparent pointer-events-none"
              />
              <div
                aria-hidden
                className="absolute inset-y-0 left-3 w-px bg-ink-700/40 pointer-events-none"
              />
            </div>
          ) : (
            <ProjectAutoCover
              name={selected.name}
              genre={selected.genre}
              size="lg"
              className="w-[200px] h-[300px] 2xl:w-[228px] 2xl:h-[342px] mx-auto sm:mx-0 shadow-lg transition-transform duration-300 hover:-translate-y-0.5"
            />
          )}

          {/* 作品信息列 */}
          <div className="relative min-w-0 flex-1 flex flex-col py-0.5">
            <h2 className={`${titleSizeCls} font-serif font-bold text-ink-50 tracking-wide break-words [overflow-wrap:anywhere]`}>
              {selected.name}
            </h2>

            <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-11 text-ink-400 ws-num">
              <span className={`px-2 py-0.5 text-11 rounded-md border font-medium ${
                shapeHighlighted
                  ? 'border-amber/35 bg-amber/12 text-amber'
                  : 'border-ink-700 bg-ink-900/70 text-ink-200'
              }`}>
                {shapeLabel}
              </span>
              <span className="px-2 py-0.5 text-11 rounded-md border border-ink-700/75 bg-ink-900/55 text-ink-300">
                {genreName}
              </span>
              {selected.series?.role === 'member' && (
                <span
                  className="px-2 py-0.5 text-11 rounded-md border border-amber/35 bg-amber/12 text-amber font-medium"
                  title={`继承自系列母库「${selected.series.seriesName}」；在本书修改将自动转为本书覆写，不影响母库。`}
                >
                  系列母库 · {selected.series.seriesName}
                </span>
              )}
              {onSetHubGroup && (
                <select
                  aria-label="书架分组"
                  value={selected.hubGroup ?? ''}
                  onChange={e => {
                    const v = e.target.value
                    if (v === '__new__') {
                      onCreateHubGroupFor?.(selected)
                      return
                    }
                    onSetHubGroup(selected, v || null)
                  }}
                  className="!h-auto !py-0.5 !px-2 !leading-normal rounded-md border border-ink-700/75 bg-ink-900/55 text-11 text-ink-300 outline-none focus:border-amber/50"
                  title="书架自定义分组（仅用于项目中心分类整理，不影响作品数据）"
                >
                  <option value="">未分组</option>
                  {hubGroups.map(g => <option key={g} value={g}>{g}</option>)}
                  {onCreateHubGroupFor && <option value="__new__">+ 新建分组…</option>}
                </select>
              )}
              <span className="text-ink-400">创建于 {new Date(selected.createdAt).toLocaleDateString()}</span>
              <span className="text-ink-600">·</span>
              <span className="text-ink-400">最近活动 {formatRelativeDay(selected.updatedAt)}</span>
            </div>

            {/* 3.7.5：读《作品信息》的「正式简介 / 一句话简介」（正式优先），
                没填才回退项目记录上的旧 intro；两处都空才显示兜底提示。
                去掉实体边框窗口，自然排版占满按钮上方空间，过长时以省略号截断。 */}
            <div className="mt-3 flex-1 min-h-0 overflow-hidden">
              <p className="text-13 text-ink-200 leading-relaxed break-words whitespace-pre-line line-clamp-6 xl:line-clamp-7 2xl:line-clamp-8">
                {selected.introText
                  ? selected.introText
                  : <span className="text-ink-500">暂无简介，可在《作品信息》页的「一句话简介」或「正式简介」里填写。</span>}
              </p>
            </div>

            <div className="mt-3 grid grid-cols-3 gap-2">
              <Button
                variant="primary"
                solid
                size="md"
                className="w-full justify-center whitespace-nowrap !px-1.5 !text-13"
                onClick={() => onOpen(selected.id)}
                title="打开项目"
                aria-label="打开项目"
              >
                <FolderOpen size={14} className="shrink-0" /> 打开项目
              </Button>
              <Button
                variant="secondary"
                size="md"
                className="w-full justify-center whitespace-nowrap !px-1.5 !text-13"
                onClick={() => onEdit(selected)}
                title="编辑项目"
                aria-label="编辑项目"
              >
                <Pencil size={13} className="shrink-0" /> 编辑项目
              </Button>
              {/* 3.7.5（Q-03）：第三个按钮进阅读模式 —— 三枚等宽铺满简介栏宽度 */}
              <ReaderLaunchButton
                projectId={selected.id}
                projectName={selected.name}
                mode="text"
                label="阅读模式"
                size="md"
                className="w-full justify-center !px-1.5 !text-13"
              />
            </div>
          </div>
        </div>

        {/* 右侧：双栏（作品概览 / 导出与备份）+ 最近自动备份 */}
        <div className="flex flex-col gap-3 min-w-0">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-stretch">
            {/* 1) 作品概览（去套娃：单层容器 + 细线分割） */}
            <div className="rounded-2xl border border-ink-700/75 yfe-surface-2 p-3.5 ws-surface flex flex-col">
              <h3 className="text-12 font-semibold text-ink-200 flex items-center gap-2 mb-2.5">
                <span className="w-6 h-6 rounded-lg bg-amber/12 text-amber flex items-center justify-center shrink-0">
                  <Layers size={13} />
                </span>
                <span>作品概览</span>
              </h3>
              <div className="grid grid-cols-2 flex-1 rounded-xl border border-ink-700/50 bg-ink-900/25 overflow-hidden">
                <div className="px-3 py-2.5 flex flex-col justify-center min-w-0 border-r border-b border-ink-700/50">
                  <div className="text-[20px] leading-tight font-bold text-ink-50 ws-num whitespace-nowrap">{selected.stats?.volumes ?? 0}</div>
                  <div className="mt-0.5 text-11 text-ink-400">{isCollection ? '篇目' : '卷'}</div>
                </div>
                <div className="px-3 py-2.5 flex flex-col justify-center min-w-0 border-b border-ink-700/50">
                  <div className="text-[20px] leading-tight font-bold text-ink-50 ws-num whitespace-nowrap">{selected.stats?.chapters ?? 0}</div>
                  <div className="mt-0.5 text-11 text-ink-400">{isCollection ? '小节' : '章'}</div>
                </div>
                <div className="px-3 py-2.5 flex flex-col justify-center min-w-0 border-r border-ink-700/50">
                  <div className="text-[20px] leading-tight font-bold text-amber ws-num whitespace-nowrap">{((selected.stats?.words ?? 0) / 10000).toFixed(1)}</div>
                  <div className="mt-0.5 text-11 text-ink-400">万字</div>
                </div>
                <div className="px-3 py-2.5 flex flex-col justify-center min-w-0">
                  <div className="text-14 leading-tight font-bold text-ink-100 truncate" title={genreName}>{genreName}</div>
                  <div className="mt-0.5 text-11 text-ink-400">作品题材</div>
                </div>
              </div>
            </div>

            {/* 2) 导出与备份 */}
            <div className="rounded-2xl border border-ink-700/75 yfe-surface-2 p-3.5 ws-surface flex flex-col">
              <h3 className="text-12 font-semibold text-ink-200 flex items-center gap-2 mb-2.5">
                <span className="w-6 h-6 rounded-lg bg-amber/12 text-amber flex items-center justify-center shrink-0">
                  <FileUp size={13} />
                </span>
                <span>导出与备份</span>
              </h3>
              <div className="flex flex-col gap-1.5 flex-1 justify-center">
                <Tooltip label="导出单本书完整项目包（.json 明文，导回可自动识别合并；如需加密请到「备份与恢复」导出）" className="w-full">
                  <Button
                    variant="secondary"
                    size="sm"
                    className="w-full !justify-between group"
                    onClick={() => onExport(selected)}
                    title="导出项目包"
                    aria-label="导出项目包"
                  >
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <FileUp size={13} className="text-amber shrink-0" />
                      <span className="truncate">导出项目包</span>
                    </span>
                    <ChevronRight size={12} className="text-ink-500 group-hover:text-amber group-hover:translate-x-0.5 transition-[color,transform] duration-150 shrink-0" />
                  </Button>
                </Tooltip>
                <Tooltip label="汇总全部世界观 / 人物 / 设定表" className="w-full">
                  <Button
                    variant="secondary"
                    size="sm"
                    className="w-full !justify-between group"
                    onClick={() => onExportCompendium(selected)}
                    title="导出设定集（汇总全部世界观 / 人物 / 设定表）"
                    aria-label="导出设定集"
                  >
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <BookText size={13} className="text-amber shrink-0" />
                      <span className="truncate">导出设定集</span>
                    </span>
                    <ChevronRight size={12} className="text-ink-500 group-hover:text-amber group-hover:translate-x-0.5 transition-[color,transform] duration-150 shrink-0" />
                  </Button>
                </Tooltip>
                <Tooltip label="导出单文件 HTML 设定百科（可离线分享 / 打印）" className="w-full">
                  <Button
                    variant="secondary"
                    size="sm"
                    className="w-full !justify-between group"
                    onClick={() => onExportHtmlBible(selected)}
                    title="导出 HTML 设定百科"
                    aria-label="导出 HTML 设定百科"
                  >
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <BookText size={13} className="text-amber shrink-0" />
                      <span className="truncate">导出 HTML 设定百科</span>
                    </span>
                    <ChevronRight size={12} className="text-ink-500 group-hover:text-amber group-hover:translate-x-0.5 transition-[color,transform] duration-150 shrink-0" />
                  </Button>
                </Tooltip>
                {onOpenSeriesCodex && (
                  <Tooltip label="绑定或导出系列共享设定，供续作、外传或同世界观合集复用。" className="w-full">
                    <Button
                      variant="secondary"
                      size="sm"
                      className="w-full !justify-between group"
                      onClick={() => onOpenSeriesCodex(selected)}
                      title="绑定或导出系列共享设定，供续作、外传或同世界观合集复用。"
                      aria-label="系列母库"
                    >
                      <span className="inline-flex items-center gap-1.5 min-w-0">
                        <Layers size={13} className="text-amber shrink-0" />
                        <span className="truncate">系列母库</span>
                      </span>
                      <ChevronRight size={12} className="text-ink-500 group-hover:text-amber group-hover:translate-x-0.5 transition-[color,transform] duration-150 shrink-0" />
                    </Button>
                  </Tooltip>
                )}
                <Tooltip label="查看 / 一键恢复历史自动备份" className="w-full">
                  <Button
                    variant="secondary"
                    size="sm"
                    className="w-full !justify-between group"
                    onClick={() => onOpenBackup(selected)}
                    title="备份与恢复：查看 / 一键恢复历史版本"
                    aria-label="备份与恢复"
                  >
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <History size={13} className="text-amber shrink-0" />
                      <span className="truncate">备份与恢复</span>
                    </span>
                    <ChevronRight size={12} className="text-ink-500 group-hover:text-amber group-hover:translate-x-0.5 transition-[color,transform] duration-150 shrink-0" />
                  </Button>
                </Tooltip>
              </div>
            </div>

          </div>

          {/* 3) 最近自动备份（占满右上整宽，双列展示 5 分钟定时与每日备份） */}
          <div className="rounded-2xl border border-ink-700/75 yfe-surface-2 p-3.5 ws-surface flex-1 min-h-[140px] flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-2.5 shrink-0">
              <h3 className="text-12 font-semibold text-ink-200 flex items-center gap-2">
                <span className="w-6 h-6 rounded-lg bg-amber/12 text-amber flex items-center justify-center shrink-0">
                  <Shield size={13} />
                </span>
                <span>最近自动备份</span>
              </h3>
              <span className="px-2 py-0.5 rounded-full border border-ink-700/70 bg-ink-900/60 text-11 text-ink-400 ws-num">
                共 {auto5minBackups.length + dailyBackups.length} 份自动留存
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 flex-1 min-h-0">
              {renderBackupColumn(
                '定时备份（每 5 分钟）',
                auto5minBackups,
                '暂无定时备份；编辑项目时每 5 分钟自动留存。',
              )}
              {renderBackupColumn(
                '每日备份',
                dailyBackups,
                '暂无每日备份；每日首次打开项目自动留存。',
              )}
            </div>
          </div>
        </div>
      </section>

      {/* ② 下半部分：最后编辑的章节（拉高填满剩余可视高度，仅内部框滚动） */}
      <section className="flex-1 min-h-[240px] flex flex-col rounded-2xl border border-ink-700/75 yfe-surface-2 p-4 ws-surface">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5 shrink-0">
          <h3 className="text-12 font-semibold text-ink-200 flex items-center gap-2">
            <span className="w-6 h-6 rounded-lg bg-amber/12 text-amber flex items-center justify-center shrink-0">
              <FileText size={13} />
            </span>
            <span>最后编辑的章节</span>
          </h3>
          {selected.stats?.lastChapter && (
            <div className="flex flex-wrap items-center gap-2 text-11 text-ink-500 ws-num">
              {selected.stats.lastChapter.status && (
                <span className="px-2 py-0.5 rounded-md border border-ink-700 bg-ink-900/70 text-ink-300">
                  {selected.stats.lastChapter.status}
                </span>
              )}
              <span className="text-ink-300">{selected.stats.lastChapter.wordCount} 字</span>
              {selected.stats.lastChapter.updatedAt > 0 && (
                <>
                  <span>·</span>
                  <span>更新于 {formatBackupTime(selected.stats.lastChapter.updatedAt)}</span>
                </>
              )}
              <Button
                variant="primary"
                size="xs"
                onClick={() => onOpen(selected.id)}
                title="进入项目继续写作"
              >
                继续写作
              </Button>
            </div>
          )}
        </div>
        {!selected.stats?.lastChapter ? (
          <div className="flex-1 min-h-0 flex items-center justify-center rounded-xl border border-dashed border-ink-700/60 yfe-surface-3 px-4 py-6">
            <p className="text-12 text-ink-500">这本书还没有创建章节，打开项目后即可开始创作。</p>
          </div>
        ) : (
          <div className="flex-1 min-h-0 flex flex-col">
            <div className="flex items-center gap-2 mb-2.5 shrink-0">
              <span className="w-[3px] h-4 rounded-full bg-amber/75 shrink-0" />
              <div className="font-serif text-15 font-bold text-ink-50 truncate">
                {selected.stats.lastChapter.title}
              </div>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto rounded-xl border border-ink-700/55 yfe-surface-3 px-6 py-4 font-serif text-14 text-ink-200 leading-[1.95] tracking-[0.015em] whitespace-pre-wrap break-words">
              {selected.stats.lastChapter.excerpt || '（本章暂未填写正文内容）'}
            </div>
          </div>
        )}
      </section>

      {/* ③ 危险操作下沉至底部克制分隔行（保留完整风险提示与删除入口，避免占满主视线） */}
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-ink-700/60 pt-3 px-1 shrink-0">
        <p className="min-w-0 flex-1 text-11 text-ink-400 leading-relaxed">
          危险操作：删除后《{selected.name}》的设定、大纲、正文与统计将一并移除且不可撤销，建议先导出项目包。
        </p>
        <Button
          variant="danger"
          size="xs"
          className="shrink-0 whitespace-nowrap"
          onClick={() => onDelete(selected)}
          title="删除项目"
          aria-label="删除项目"
        >
          <Trash2 size={12} /> 删除项目
        </Button>
      </footer>
    </div>
  )
}
