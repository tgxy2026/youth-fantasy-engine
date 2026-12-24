// ============ 导入项目 · 同源标识与目标匹配（纯函数叶子模块）============
// 4.0.5：解决「A 导出 → U 盘 → B 导入编辑 → 再导出 → 导回 A 出现两个项目」问题。
// 判据全部为纯函数（不碰存储、不碰 DOM），便于单测与多入口（项目中心 / 备份管理 / 首启向导）复用。
import type { Project } from '@/lib/types'
import { isDemoProjectName } from '@/lib/constants'

/** 与 ProjectBundle 结构兼容的最小输入形状（避免反向 import projects.ts 成环） */
export interface ImportBundleLike {
  lineageId?: string
  exportedAt?: number
  project?: Partial<Project>
  volumes?: unknown[]
  chapters?: { wordCount?: number }[]
}

export type ImportMatchKind = 'lineage' | 'name' | 'none'
export type ImportFreshness = 'newer' | 'older' | 'same'

export interface ImportTargetMatch {
  /** 'lineage' 同源标识精准匹配 / 'name' 同名匹配（旧版包无同源标识）/ 'none' 无匹配 */
  kind: ImportMatchKind
  /** 命中的本地项目（仅 kind !== 'none' 时存在） */
  target?: Project
  /** 导入包携带的同源标识（供落库或后续关联） */
  incomingLineageId: string
  /** 导入包相对本地项目的时间新旧 */
  freshness: ImportFreshness
  /** 目标是否为示范项目（示范项目不支持自动预备份与直接覆盖） */
  targetIsDemo: boolean
}

export interface BundleStatsSummary {
  name: string
  volumes: number
  chapters: number
  words: number
  updatedAt: number
}

/** 读取本地项目的同源标识（未显式写入的老项目回退为自身 id） */
export function resolveProjectLineageId(project: Pick<Project, 'id' | 'lineageId'> | null | undefined): string {
  return String(project?.lineageId || project?.id || '').trim()
}

/** 读取导出包的同源标识（优先顶层，其次 project.lineageId，最后兼容旧版包回退 project.id） */
export function resolveBundleLineageId(bundle: Pick<ImportBundleLike, 'lineageId' | 'project'> | null | undefined): string {
  return String(bundle?.lineageId || bundle?.project?.lineageId || bundle?.project?.id || '').trim()
}

/** 汇总导出包的规模与时间戳（用于更新确认弹窗对比展示） */
export function summarizeBundleStats(bundle: ImportBundleLike | null | undefined): BundleStatsSummary {
  const chapters = Array.isArray(bundle?.chapters) ? bundle!.chapters : []
  const words = chapters.reduce((sum, c) => sum + (Number(c?.wordCount) || 0), 0)
  const updatedAt = Number(bundle?.project?.updatedAt || bundle?.exportedAt || 0) || 0
  return {
    name: String(bundle?.project?.name || '').trim() || '未命名项目',
    volumes: Array.isArray(bundle?.volumes) ? bundle!.volumes.length : 0,
    chapters: chapters.length,
    words,
    updatedAt,
  }
}

function compareFreshness(bundleTime: number, localTime: number): ImportFreshness {
  if (bundleTime > 0 && localTime > 0) {
    if (bundleTime > localTime) return 'newer'
    if (bundleTime < localTime) return 'older'
  }
  return 'same'
}

/**
 * 为导入包查找可更新的现有本地项目。
 * 优先级：
 *   1. 同源标识精准匹配（`lineageId` 或老项目自身 `id`）；
 *   2. 若无同源匹配，兼容 4.0.4 及更早版本已分裂的历史项目：仅按非示范项目的精确同名提示，绝不静默覆盖。
 */
export function findImportTargetMatch(bundle: ImportBundleLike, projects: readonly Project[]): ImportTargetMatch {
  const incomingLineageId = resolveBundleLineageId(bundle)
  const bundleTime = Number(bundle?.project?.updatedAt || bundle?.exportedAt || 0) || 0

  if (incomingLineageId) {
    const lineageHits = projects
      .filter(p => resolveProjectLineageId(p) === incomingLineageId)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    if (lineageHits.length > 0) {
      const target = lineageHits[0]
      return {
        kind: 'lineage',
        target,
        incomingLineageId,
        freshness: compareFreshness(bundleTime, Number(target.updatedAt || 0) || 0),
        targetIsDemo: isDemoProjectName(target.name),
      }
    }
  }

  const bundleName = String(bundle?.project?.name || '').trim()
  if (bundleName && !isDemoProjectName(bundleName)) {
    const nameHits = projects
      .filter(p => !isDemoProjectName(p.name) && p.name.trim() === bundleName)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    if (nameHits.length > 0) {
      const target = nameHits[0]
      return {
        kind: 'name',
        target,
        incomingLineageId,
        freshness: compareFreshness(bundleTime, Number(target.updatedAt || 0) || 0),
        targetIsDemo: false,
      }
    }
  }

  return {
    kind: 'none',
    incomingLineageId,
    freshness: 'same',
    targetIsDemo: false,
  }
}
