// ============ 导入项目包 · 同源识别与更新确认弹窗（4.0.5） ============
//
// 【解决什么问题】
//   A 电脑导出项目 → U 盘带到 B 电脑导入编辑 → B 再导出 → 导回 A 时，
//   旧实现每次都无条件生成新 projectId，导致 A 电脑出现两个重复项目。
//
// 【现在的口径】
//   1. 精准同源匹配（lineageId）：提示推荐「更新并替换原项目」（覆盖前强制自动备份旧版），
//      也可选择「导入为新项目副本」（生成独立 lineageId，今后不再与原项目混淆）。
//   2. 旧版同名匹配（4.0.4 及以前分裂出的无同源标识项目）：仅提示用户决定，绝不静默覆盖；
//      若用户选更新原项目，会自动固化同源标识，后续往返永久精准识别。
//   3. 无匹配：直接按新项目导入并保留 lineageId，零多余弹窗。
import { createRoot } from 'react-dom/client'
import { AlertTriangle, GitMerge, RefreshCw } from 'lucide-react'
import * as db from '@/lib/db'
import type { ProjectBundle, ProjectStats, ImportMatchKind, ImportFreshness, BundleStatsSummary } from '@/lib/db'
import type { Project } from '@/lib/types'
import { Modal, Z } from '@/components/dialogs/Modal'
import { Button } from '@/components/common/Button'

export type ImportDecision = 'update' | 'copy' | 'cancel'

export type ImportProjectFlowResult =
  | { mode: 'cancelled' }
  | { mode: 'created'; projectId: string; name: string }
  | { mode: 'copied'; projectId: string; name: string; matchKind: Exclude<ImportMatchKind, 'none'> }
  | {
      mode: 'updated'
      projectId: string
      name: string
      matchKind: Exclude<ImportMatchKind, 'none'>
      restoredVolumes: number
      restoredChapters: number
      kbWarning?: string
    }

interface ConfirmUpdateProps {
  matchKind: Exclude<ImportMatchKind, 'none'>
  freshness: ImportFreshness
  targetIsDemo: boolean
  localProject: Project
  localStats: ProjectStats
  incoming: BundleStatsSummary
  onResult: (decision: ImportDecision) => void
}

function fmtTime(ts: number): string {
  if (!ts || !Number.isFinite(ts)) return '未知'
  return new Date(ts).toLocaleString('zh-CN')
}

function ConfirmImportUpdateView({
  matchKind,
  freshness,
  targetIsDemo,
  localProject,
  localStats,
  incoming,
  onResult,
}: ConfirmUpdateProps) {
  const isLineage = matchKind === 'lineage'
  const title = isLineage ? '检测到同一项目的更新包' : '检测到同名本地项目'
  return (
    <Modal
      open
      onClose={() => onResult('cancel')}
      title={title}
      icon={<span className="text-amber"><GitMerge size={18} /></span>}
      width={500}
      layer={Z.prompt}
      footer={
        <>
          <Button variant="secondary" size="md" onClick={() => onResult('cancel')}>
            取消
          </Button>
          <Button variant="secondary" size="md" onClick={() => onResult('copy')}>
            导入为新项目副本
          </Button>
          {!targetIsDemo && (
            <Button variant="primary" solid size="md" onClick={() => onResult('update')}>
              <RefreshCw size={13} />
              更新并合并为同一项目
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-3 text-12 text-ink-300 leading-relaxed">
        <p>
          {isLineage
            ? <>该数据包与本机已有项目「<b className="text-ink-100">{localProject.name}</b>」带有相同的同源标识。推荐直接更新原项目，避免列表中出现两个重复项目。</>
            : <>该数据包未携带匹配的同源标识（可能是旧版本导出，或两本恰好同名），但本机已有同名项目「<b className="text-ink-100">{localProject.name}</b>」。请选择更新原项目（更新后自动关联，后续往返不再询问），或另存为新项目副本。</>}
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div className="rounded-lg border border-ink-700 bg-ink-850 px-3 py-2.5 space-y-1">
            <div className="text-11 text-ink-500">本机现有版本</div>
            <div className="text-12 font-medium text-ink-100 truncate">{localProject.name}</div>
            <div className="text-11 text-ink-400 ws-num">
              {localStats.volumes} 卷 · {localStats.chapters} 章 · {localStats.words.toLocaleString()} 字
            </div>
            <div className="text-10 text-ink-500">更新于：{fmtTime(localProject.updatedAt)}</div>
          </div>
          <div className="rounded-lg border border-amber/35 bg-amber/5 px-3 py-2.5 space-y-1">
            <div className="text-11 text-amber">本次导入包</div>
            <div className="text-12 font-medium text-ink-100 truncate">{incoming.name}</div>
            <div className="text-11 text-ink-300 ws-num">
              {incoming.volumes} 卷 · {incoming.chapters} 章 · {incoming.words.toLocaleString()} 字
            </div>
            <div className="text-10 text-ink-400">更新于：{fmtTime(incoming.updatedAt)}</div>
          </div>
        </div>

        {freshness === 'older' && !targetIsDemo && (
          <div className="flex items-start gap-2 rounded-lg border border-amber/35 bg-amber/10 px-3 py-2 text-11 text-amber">
            <AlertTriangle size={13} className="shrink-0 mt-0.5" />
            <span>导入包的修改时间早于本机版本，可能是较旧的导出包，请核对上方章数/字数与时间后再决定是否更新。</span>
          </div>
        )}

        {targetIsDemo ? (
          <div className="flex items-start gap-2 rounded-lg border border-amber/35 bg-amber/10 px-3 py-2 text-11 text-amber">
            <AlertTriangle size={13} className="shrink-0 mt-0.5" />
            <span>示范项目不支持自动预备份与直接覆盖，请点击「导入为新项目副本」。</span>
          </div>
        ) : (
          <p className="text-11 text-ink-500">
            安全保障：更新前会自动为本机现有版本创建一份安全备份，随时可在「备份与恢复」中找回。
            选择「导入为新项目副本」会赋予独立标识，后续导出不会再与原项目混淆。
          </p>
        )}
      </div>
    </Modal>
  )
}

function askImportUpdateDecision(props: Omit<ConfirmUpdateProps, 'onResult'>): Promise<ImportDecision> {
  return new Promise(resolve => {
    const el = document.createElement('div')
    document.body.appendChild(el)
    const root = createRoot(el)
    const close = (decision: ImportDecision) => {
      root.unmount()
      el.remove()
      resolve(decision)
    }
    root.render(<ConfirmImportUpdateView {...props} onResult={close} />)
  })
}

/**
 * 统一的项目包导入流程（项目中心「导入已有项目」/ 备份管理「导入迁移包」共用）。
 * ⚠️ 不负责调用 `rebuildKbIndexAfterRestore` —— 留给调用方按既有静态守卫显式调用。
 */
export async function importProjectBundleWithMatch(bundle: ProjectBundle): Promise<ImportProjectFlowResult> {
  if (!bundle || bundle.app !== 'youth-fantasy-engine' || !bundle.project) {
    throw new Error('不是有效的项目备份文件')
  }
  const name = bundle.project.name ?? ''
  const projects = await db.getAllProjects()
  const match = db.findImportTargetMatch(bundle, projects)

  if (match.kind === 'none' || !match.target) {
    const projectId = await db.importProject(bundle)
    return { mode: 'created', projectId, name }
  }

  const localStats = await db.getProjectStats(match.target.id)
  const incoming = db.summarizeBundleStats(bundle)
  const decision = await askImportUpdateDecision({
    matchKind: match.kind,
    freshness: match.freshness,
    targetIsDemo: match.targetIsDemo,
    localProject: match.target,
    localStats,
    incoming,
  })

  if (decision === 'cancel') return { mode: 'cancelled' }

  if (decision === 'copy' || match.targetIsDemo) {
    const projectId = await db.importProject(bundle, { asCopy: true })
    return { mode: 'copied', projectId, name, matchKind: match.kind }
  }

  const outcome = await db.replaceProjectFromBundle(match.target.id, bundle)
  return {
    mode: 'updated',
    projectId: outcome.targetProjectId,
    name,
    matchKind: match.kind,
    restoredVolumes: outcome.restoredVolumes,
    restoredChapters: outcome.restoredChapters,
    ...(outcome.knowledgeBase?.attempted && !outcome.knowledgeBase.ok && outcome.knowledgeBase.error
      ? { kbWarning: outcome.knowledgeBase.error }
      : {}),
  }
}

/** 根据导入结果生成统一的提示文案 */
export function formatImportFlowToast(result: Exclude<ImportProjectFlowResult, { mode: 'cancelled' }>): {
  message: string
  type: 'success' | 'info'
  duration: number
} {
  if (result.mode === 'updated') {
    if (result.kbWarning) {
      return {
        message: `已更新项目「${result.name}」（${result.restoredVolumes} 卷 ${result.restoredChapters} 章，已自动备份原版本；参考资料未完全随包更新：${result.kbWarning}）`,
        type: 'info',
        duration: 6000,
      }
    }
    return {
      message: `已更新并合并为同一项目「${result.name}」（${result.restoredVolumes} 卷 ${result.restoredChapters} 章，原版本已自动备份）`,
      type: 'success',
      duration: 5000,
    }
  }
  if (result.mode === 'copied') {
    return {
      message: `已作为独立新项目副本导入「${result.name}」`,
      type: 'success',
      duration: 3500,
    }
  }
  return {
    message: `项目「${result.name}」导入成功`,
    type: 'success',
    duration: 2800,
  }
}
