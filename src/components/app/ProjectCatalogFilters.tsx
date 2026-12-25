/**
 * 项目中心 · 左栏搜索 / 排序 / 形态筛选（3.8.4 · C1/F5 从 ProjectHub 拆出）。
 *
 * 只负责把筛选控件画出来并把值回传；筛选与排序逻辑仍在 ProjectHub。
 * 4.1.0：形态筛选四档：全部 / 完整 / 自定义 / 合集（短篇合集与散文·诗歌合集归「合集」，不再混进自定义）。
 */
import { Search, X, Sparkles } from 'lucide-react'
import { Button } from '@/components/common/Button'
import HelpPopover from '@/components/common/HelpPopover'

export type ProjectFilterType = 'all' | 'full' | 'custom' | 'collection'
export type ProjectSortKey = 'recent' | 'words' | 'created' | 'name'

const FILTER_OPTIONS: { k: ProjectFilterType; label: string; title: string }[] = [
  { k: 'all', label: '全部', title: '显示全部项目' },
  { k: 'full', label: '完整', title: '完整项目（功能最全，适合中长篇）' },
  { k: 'custom', label: '自定义', title: '自定义项目（按勾选启用功能；不含合集）' },
  { k: 'collection', label: '合集', title: '合集项目（短篇小说合集 / 散文·诗歌合集）' },
]

export default function ProjectCatalogFilters({
  query,
  onQuery,
  filterType,
  onFilterType,
  sortBy,
  onSortBy,
  projectCount,
}: {
  query: string
  onQuery: (value: string) => void
  filterType: ProjectFilterType
  onFilterType: (value: ProjectFilterType) => void
  sortBy: ProjectSortKey
  onSortBy: (value: ProjectSortKey) => void
  projectCount: number
}) {
  return (
    <div className="px-3.5 pt-3.5 pb-2.5 space-y-2.5 shrink-0 border-b border-ink-700/40">
      <div className="flex items-center gap-2">
        <label className="flex-1 min-w-0 flex items-center gap-2 rounded-lg border border-ink-700/80 bg-ink-900/85 px-2.5 h-[34px] focus-within:border-amber/60 transition-colors ws-control">
          <Search size={13} className="text-ink-500 shrink-0" />
          <input
            value={query}
            onChange={e => onQuery(e.target.value)}
            placeholder="搜索书名或简介…"
            aria-label="搜索作品"
            className="w-full min-w-0 !bg-transparent !border-0 !p-0 !ring-0 text-12 text-ink-100 placeholder:text-ink-500 focus:outline-none"
          />
          {query && (
            <Button variant="icon-muted" size="xs" iconOnly onClick={() => onQuery('')} title="清空搜索" aria-label="清空搜索">
              <X size={12} />
            </Button>
          )}
        </label>
        <select
          value={sortBy}
          onChange={e => onSortBy(e.target.value as ProjectSortKey)}
          aria-label="排序方式"
          className="h-[34px] rounded-lg border border-ink-700/80 bg-ink-900/85 px-2.5 text-12 text-ink-200 shrink-0 ws-control"
        >
          <option value="recent">最近活动</option>
          <option value="words">字数</option>
          <option value="created">创建时间</option>
          <option value="name">书名</option>
        </select>
      </div>

      <div
        className="grid grid-cols-4 gap-0.5 p-[3px] rounded-[9px] border border-ink-700/70 bg-ink-900/85"
        role="group"
        aria-label="按项目形态筛选"
      >
        {FILTER_OPTIONS.map(opt => (
          <Button
            key={opt.k}
            variant="toggle"
            size="xs"
            selected={filterType === opt.k}
            title={opt.title}
            onClick={() => onFilterType(opt.k)}
            className="w-full !px-1 !justify-center"
          >
            {opt.label}
          </Button>
        ))}
      </div>

      <h2 className="text-11 font-medium text-ink-400 flex items-center gap-1 min-w-0">
        <Sparkles size={12} className="text-amber shrink-0" />
        <span className="truncate">我的作品 (<span className="ws-num">{projectCount}</span>)</span>
        <HelpPopover title="项目中心怎么用" width="22rem" size={12}>
          {'一本书 = 一个独立项目，设定 / 大纲 / 正文 / 统计互不干扰；合集项目是一个项目里装多个篇目。\n\n'
            + '· 形态筛选：全部 / 完整 / 自定义 / 合集 —— 合集包含短篇小说合集与散文·诗歌合集；\n'
            + '· 新建小说项目：只需书名即可开工，封面与其他信息随时可补；\n'
            + '· 创建示范项目：一键写入完整范例数据（卷章正文、设定表单、角色卡、伏笔、时间脉络、码字统计），用来快速摸清各功能怎么用，体验完可直接删除；\n'
            + '· 导入项目包：选择之前导出的 .json 项目包即可还原或自动识别更新合并（支持加密包）；\n'
            + '· 导出项目包：把某本书导出成 .json 文件，换设备或重装前务必先导一份；\n'
            + '· 导出设定集：一键导出汇总全书世界观 / 人物 / 设定表的 Markdown 文档；\n'
            + '· 备份与恢复：查看打开项目时自动生成的备份（定时滚动与每日首次打开各一类），可一键恢复历史版本或导出加密项目包；\n'
            + '· 打开项目：进入该书的完整创作面板。'}
        </HelpPopover>
      </h2>
    </div>
  )
}
