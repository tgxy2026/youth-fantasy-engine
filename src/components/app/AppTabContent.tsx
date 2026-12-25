import { lazyPage } from '@/components/common/LazyPage'
import ChangelogHealthNote from '@/components/app/ChangelogHealthNote'
import { getTab, tabVisible, type VisCtx } from '@/lib/schema'
import { isWorldSetTab, isParallelSetTab } from '@/lib/world/worldSets'
import type { ReferenceJump } from '@/lib/app/navigation'
import type { EditorPosition } from '@/lib/app/referenceIntent'

const GuidePage = lazyPage(() => import('@/components/app/GuidePage'), '使用指南')
const Dashboard = lazyPage(() => import('@/components/app/Dashboard'), '写作面板')
const NovelEditor = lazyPage(() => import('@/components/editor/NovelEditor'), '正文编辑')
const FormSheet = lazyPage(() => import('@/components/sheets/FormSheet'), '表单')
const WorldSetSheet = lazyPage(() => import('@/components/sheets/WorldSetSheet'), '世界设定')
const ParallelSetSheet = lazyPage(() => import('@/components/sheets/ParallelSetSheet'), '平行设定')
const TableSheet = lazyPage(() => import('@/components/sheets/TableSheet'), '表格')
const CharacterSheet = lazyPage(() => import('@/components/world/CharacterSheet'), '角色卡')
const CharacterBioPage = lazyPage(() => import('@/components/world/CharacterBioPage'), '角色小传')
const OutlineSheet = lazyPage(() => import('@/components/outline/OutlineSheet'), '大纲')
const AboutPage = lazyPage(() => import('@/components/app/AboutPage'), '关于打赏')
const GeoMapEditor = lazyPage(() => import('@/components/world/GeoMapEditor'), '地图编辑')
const PlotCanvas = lazyPage(() => import('@/components/outline/PlotCanvas'), '情节推演')
const InspireTools = lazyPage(() => import('@/components/creative/InspireTools'), '灵感启发')
const ModelSettingsPanel = lazyPage(() => import('@/components/settings/ModelSettingsPanel'), '模型设置')
const CheckTools = lazyPage(() => import('@/components/audit/CheckTools'), '检查工具')
const MaterialLibrary = lazyPage(() => import('@/components/library/MaterialLibrary'), '素材资料')
const BookBreakPanel = lazyPage(() => import('@/components/bookbreak/BookBreakPanel'), '一键拆书')
const CreativeWritingPanel = lazyPage(() => import('@/components/creative/CreativeWritingPanel'), '创意写作')
const TavernPlot = lazyPage(() => import('@/components/tavern/TavernPlot'), '剧情推演')
const TavernReport = lazyPage(() => import('@/components/tavern/TavernReport'), '推演报告')
const TavernCard = lazyPage(() => import('@/components/tavern/TavernCard'), '角色卡片')
const TavernFree = lazyPage(() => import('@/components/tavern/TavernFree'), '自由对话')
const RunPanel = lazyPage(() => import('@/components/tavern/RunPanel'), '跑团互动')
const TavernControl = lazyPage(() => import('@/components/tavern/TavernControl'), '控制面板')
const TavernScript = lazyPage(() => import('@/components/tavern/TavernScript'), '故事剧本')
const TavernWorld = lazyPage(() => import('@/components/tavern/TavernWorld'), '背景设定')
const TrajectoryPanel = lazyPage(() => import('@/components/audit/TrajectoryPanel'), '创作轨迹')
const WorldLibraryPanel = lazyPage(() => import('@/components/world/WorldLibraryPanel'), '世界引擎')
export const CommunitySquare = lazyPage(() => import('@/components/community/CommunitySquare'), '投稿广场')

interface Props {
  activeTab: string
  projectId: string
  projectName: string
  visCtx: VisCtx
  refreshKey: number
  editorTarget: string | null
  editorRequestId: number
  editorOffset: EditorPosition | null
  focusRowId: string | null
  clearFocusRow: () => void
  onStatsChange: () => void
  navigate: (id: string, chapterId?: string, rowId?: string, position?: EditorPosition) => void
  navigateToReference: (jump: ReferenceJump) => void
  onOpenSearch: () => void
  onExport: () => Promise<void>
  onModulesEnabled?: () => void
}

/** 工作台主内容区按 activeTab 路由到各功能面板 */
export function AppTabContent({
  activeTab, projectId, projectName, visCtx, refreshKey,
  editorTarget, editorRequestId, editorOffset, focusRowId, clearFocusRow,
  onStatsChange, navigate, navigateToReference, onOpenSearch, onExport, onModulesEnabled,
}: Props) {
  if (activeTab === 'dashboard') {
    return <Dashboard key={projectId} onNavigate={navigate} projectId={projectId} projectName={projectName} onExport={onExport} refreshKey={refreshKey} ctx={visCtx} onModulesEnabled={onModulesEnabled} />
  }
  const guardTab = getTab(activeTab)
  if (guardTab && !tabVisible(guardTab.id, visCtx)) {
    return <Dashboard key={projectId} onNavigate={navigate} projectId={projectId} projectName={projectName} onExport={onExport} refreshKey={refreshKey} ctx={visCtx} onModulesEnabled={onModulesEnabled} />
  }
  if (activeTab === 'editor') {
    return <NovelEditor onStatsChange={onStatsChange} onNavigate={navigate} onOpenSearch={onOpenSearch} projectName={projectName} openChapterId={editorTarget} openRequestId={editorRequestId} openOffset={editorOffset} ctx={visCtx} />
  }
  if (activeTab === 'community') return <CommunitySquare mode="page" />
  if (activeTab === 'model-settings') return <ModelSettingsPanel />
  if (activeTab === 'inspire-tools') return <InspireTools />
  if (activeTab === 'check-tools') return <CheckTools />
  if (activeTab === 'material-library') return <MaterialLibrary />
  if (activeTab === 'bookbreak') return <BookBreakPanel />
  if (activeTab === 'creative-writing') return <CreativeWritingPanel />
  if (activeTab === 'trajectory') return <TrajectoryPanel />
  if (activeTab === 'worlds') return <WorldLibraryPanel />
  if (activeTab === 'tavern-world') return <TavernWorld />
  if (activeTab === 'tavern-plot') return <TavernPlot />
  if (activeTab === 'tavern-report') return <TavernReport />
  if (activeTab === 'tavern-card') return <TavernCard />
  if (activeTab === 'tavern-script') return <TavernScript />
  if (activeTab === 'tavern-free') return <TavernFree />
  if (activeTab === 'tavern-run') return <RunPanel />
  if (activeTab === 'tavern-control') return <TavernControl />
  if (activeTab === 'guide') return <GuidePage onNavigate={navigate} ctx={visCtx} />

  const tab = getTab(activeTab)
  if (!tab) return <div className="p-8">页签不存在</div>
  switch (tab.type) {
    case 'form':
      return isWorldSetTab(tab.id)
        ? <WorldSetSheet key={tab.id} tab={tab} />
        : isParallelSetTab(tab.id)
          ? <ParallelSetSheet key={tab.id} tab={tab} />
          : <FormSheet key={tab.id} tab={tab} />
    case 'table':
      return tab.id === 'changelog'
        ? <ChangelogHealthNote key={tab.id}>
            <TableSheet tab={tab} onNavigate={navigate} ctx={visCtx} focusRowId={focusRowId} onFocusConsumed={clearFocusRow} />
          </ChangelogHealthNote>
        : <TableSheet key={tab.id} tab={tab} onNavigate={navigate} ctx={visCtx} focusRowId={focusRowId} onFocusConsumed={clearFocusRow} />
    case 'card':
      return tab.group === '大纲规划'
        ? <OutlineSheet key={tab.id} tab={tab} focusRowId={focusRowId} focusRequestId={editorRequestId} onFocusConsumed={clearFocusRow} ctx={visCtx} />
        : <CharacterSheet key={tab.id} tab={tab} focusRowId={focusRowId} onFocusConsumed={clearFocusRow} onNavigate={navigate} onNavigateReference={navigateToReference} ctx={visCtx} />
    case 'about':
      return <AboutPage />
    case 'map':
      return <GeoMapEditor tab={tab} />
    case 'canvas':
      return <PlotCanvas tab={tab} />
    case 'char-bio':
      return <CharacterBioPage key={`${projectId}-bio`} focusRowId={focusRowId} onFocusConsumed={clearFocusRow} onNavigate={navigate} onNavigateReference={navigateToReference} />
    default:
      return <div className="p-8">未知页签类型</div>
  }
}
