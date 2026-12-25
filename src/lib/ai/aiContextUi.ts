/**
 * 界面触发场景的 AI 上下文入口（4.1.0）。
 *
 * 短篇小说合集里，没有焦点章的 AI 入口必须在**发起时**把当前篇目作为显式 `pieceId`
 * 传给 `buildProjectContext` —— 本模块只负责替界面组件读取「当前篇目」并注入该参数。
 * 🔴 AI 装配层（buildProjectContext）自身仍然只认 opts.pieceId / focusChapterId，
 *    不读界面态；后台任务请继续直接调 buildProjectContext 并显式传范围。
 */
import { readUiCollectionScope } from '@/lib/collection/currentScope'
import { buildProjectContext, type ProjectContextOptions, type ProjectContextResult } from '@/lib/ai/aiContext'

export async function buildUiProjectContext(opts: ProjectContextOptions = {}): Promise<ProjectContextResult> {
  if (opts.pieceId !== undefined || opts.focusChapterId) return buildProjectContext(opts)
  const scope = await readUiCollectionScope()
  if (!scope.pieceScoped) return buildProjectContext(opts)
  return buildProjectContext({ ...opts, pieceId: scope.pieceId })
}
