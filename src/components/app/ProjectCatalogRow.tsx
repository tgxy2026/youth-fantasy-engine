/**
 * 项目中心 · 左栏目录行（3.8.4 · C1/F5 从 ProjectHub 拆出）。
 *
 * 纯展示：选中态、双击直接打开、封面（作者封面 / 自动生成封面）与统计摘要。
 * 交互状态由 ProjectHub 持有，这里只把点击/双击回调转出去。
 */
import SafeImage from '@/components/common/SafeImage'
import SelectRow from '@/components/common/SelectRow'
import ProjectAutoCover from '@/components/app/ProjectAutoCover'
import { formatRelativeDay, type ProjectHubRow } from '@/components/app/ProjectHubDetail'
import { collectionShortLabelOf } from '@/lib/app/projectPresets'

export default function ProjectCatalogRow({
  project,
  active,
  onSelect,
  onOpen,
}: {
  project: ProjectHubRow
  active: boolean
  onSelect: () => void
  onOpen: () => void
}) {
  const collectionLabel = collectionShortLabelOf(project.collection?.kind)
  return (
    <SelectRow
      selected={active}
      variant="outline"
      onClick={onSelect}
      onDoubleClick={onOpen}
      title={`${project.name}（双击直接打开）`}
      className="relative items-center gap-3 rounded-xl px-2.5 py-2 overflow-hidden"
    >
      <span
        aria-hidden
        className={`w-[3px] h-7 rounded-full shrink-0 transition-colors ${active ? 'bg-amber' : 'bg-transparent'}`}
      />
      {project.cover ? (
        <SafeImage
          src={project.cover}
          alt={project.name}
          retry={false}
          className="w-9 h-[52px] object-cover rounded-r-md rounded-l-[3px] border border-ink-700/80 shrink-0 shadow-sm"
        />
      ) : (
        <ProjectAutoCover
          name={project.name}
          genre={project.genre}
          size="xs"
          className="w-9 h-[52px] shadow-sm"
        />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 min-w-0">
          <div className={`text-13 font-semibold truncate ${active ? 'text-ink-50' : 'text-ink-100'}`}>
            {project.name}
          </div>
          {collectionLabel && (
            <span className="shrink-0 rounded px-1 py-px text-11 leading-tight text-amber bg-amber/12 border border-amber/25">
              {collectionLabel}
            </span>
          )}
        </div>
        <div className="mt-0.5 text-11 text-ink-500 ws-num truncate">
          {project.stats?.chapters ?? 0} 章 · {((project.stats?.words ?? 0) / 10000).toFixed(1)} 万字 · {formatRelativeDay(project.updatedAt)}
        </div>
      </div>
    </SelectRow>
  )
}
