/**
 * 项目中心 · 右栏空态（3.8.4 · C1/F5 从 ProjectHub 拆出）。
 *
 * 两种分栏空态：一个项目都没有（引导新建 / 示范 / 导入），
 * 以及有项目但当前筛选无结果（引导重置筛选）。
 */
import { BookPlus, FileDown, Search, Plus } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { foldVh } from '@/lib/settings/theme'

export function ProjectHubNoProjects({
  busy,
  onCreate,
  onCreateDemo,
  onImport,
}: {
  busy: boolean
  onCreate: () => void
  onCreateDemo: () => void
  onImport: () => void
}) {
  return (
    <div className="flex items-center justify-center" style={{ minHeight: foldVh('55vh') }}>
      <div className="text-center max-w-md rounded-2xl border border-ink-700/75 yfe-surface-2 backdrop-blur-md p-8 ws-surface">
        <div className="w-14 h-14 mx-auto mb-4 rounded-2xl bg-amber/12 border border-amber/30 flex items-center justify-center text-amber">
          <BookPlus size={26} />
        </div>
        <h2 className="text-xl font-bold text-ink-50">还没有作品，开启第一本书</h2>
        <p className="mt-2 text-12 text-ink-400 leading-relaxed">
          只需要书名即可开工。想先摸清各功能？创建一个带完整范例数据的示范项目，体验完可直接删除。
        </p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
          <Button variant="primary" solid size="md" onClick={onCreate}>
            <Plus size={14} /> 新建小说项目
          </Button>
          <Button variant="secondary" size="md" onClick={onCreateDemo} disabled={busy}>
            <BookPlus size={14} /> 创建示范项目
          </Button>
          <Button variant="secondary" size="md" onClick={onImport}>
            <FileDown size={14} /> 导入已有项目
          </Button>
        </div>
      </div>
    </div>
  )
}

export function ProjectHubNoSelection({ onReset }: { onReset: () => void }) {
  return (
    <div className="flex items-center justify-center" style={{ minHeight: foldVh('45vh') }}>
      <div className="text-center rounded-2xl border border-ink-700/75 yfe-surface-2 backdrop-blur-md px-8 py-7 ws-surface">
        <div className="w-11 h-11 mx-auto mb-3 rounded-xl bg-ink-900/70 border border-ink-700/70 flex items-center justify-center text-ink-500">
          <Search size={20} />
        </div>
        <div className="text-14 font-semibold text-ink-200">没有符合条件的作品</div>
        <div className="mt-1.5 text-12 text-ink-500">调整左侧搜索关键词或形态筛选后再看</div>
        <Button variant="secondary" size="sm" className="mt-4" onClick={onReset}>
          重置筛选
        </Button>
      </div>
    </div>
  )
}
