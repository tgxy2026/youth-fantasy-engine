/**
 * 颉文姬 · 诊室面板（C1 · 2.4.2 自 JieWenJi.tsx 拆出）
 *
 * 🔴 纯搬家：JSX 一字未改；状态全部来自 useJieWenJiModel（组件只收 m）。
 */
import { Loader2, CheckCircle2, Sparkles, SpellCheck } from 'lucide-react'
import { AI_DISABLED_HINT } from '@/lib/ai/aiScope'
import { Button } from '@/components/common/Button'
import { CopyProofText, proofIssueKey } from '@/components/editor/CopyProofText'
import { requestProofLocate } from '@/components/editor/proofLocateChannel'
import { showToast } from '@/components/dialogs/dialogs'
import { locateFailureText, locateProofIssue } from '@/lib/editor/proofLocate'
import { dropNotFoundIssues } from '@/lib/editor/proofApply'
import { isReplaceable } from '@/lib/ai/aiTasks'
import { PROOF_ORDER, PROOF_META, renderReport } from '@/components/jiewenji/jieWenJiParts'
import type { JieWenJiModel } from '@/components/jiewenji/useJieWenJiModel'

export default function JieWenJiClinic({ m }: { m: JieWenJiModel }) {
  const { writingReady, acpWriting, diagMode, setDiagMode, diag, runDiag, proofs, propsRunning, runProofread, stopProofread, replaceOne, aiBtnCls } = m
  /** 3.3.1 · P7：诊室里的结果也要能跳回正文（面板不收起 —— 结果就地还在，见下方注释） */
  const chapterId = m.focusChapterId ?? ''
  const bodyText = m.content
  return (
          <>
            {/* 校对只走完整正文：摘要定位不到原文 quote，简略模式会误替换（已移除） */}
            <div className="flex items-center gap-1.5 text-10 text-ink-500">
              <span>校对范围</span>
              <div className="flex rounded-md overflow-hidden border border-ink-700">
                <Button title="校对结果需在正文中精确定位替换，故恒校对全文" variant="bare" className="px-2 py-0.5 transition-colors bg-amber/20 text-amber cursor-default">完整（正文）</Button>
              </div>
            </div>
            {/* 两块校对：文字层（不读设定资料，更快）与逻辑层（读设定资料）。
                同一时刻只跑一块 —— 本面板所有 AI 请求共用同一个取消器（见 runProofread 的注释）。 */}
            <div className="flex flex-wrap items-center gap-1.5">
              {PROOF_ORDER.map(scope => {
                const st = proofs[scope]
                const meta = PROOF_META[scope]
                if (st.loading) {
                  return (
                    <Button key={scope} variant="bare" onClick={stopProofread}
                      className={`${aiBtnCls} bg-danger/15 border-danger/30 text-danger hover:bg-danger/25`}
                      title="点击停止（已查出的结果会保留）">
                      <Loader2 size={12} className="animate-spin" /> 停止{st.progress.total > 0 ? `（${st.progress.done}/${st.progress.total}）` : ''}
                    </Button>
                  )
                }
                return (
                  <Button key={scope} variant="bare"
                    onClick={() => void runProofread(scope)}
                    disabled={!writingReady || propsRunning}
                    className={`${aiBtnCls} bg-amber/15 border-amber/30 text-amber hover:bg-amber/25`}
                    title={!writingReady ? (acpWriting ? '请先在模型设置中连接 ACP Agent' : AI_DISABLED_HINT) : meta.title}
                  >
                    <SpellCheck size={12} />
                    {st.done ? `重新${meta.label}` : meta.label}
                  </Button>
                )
              })}
            </div>
            <div className="text-10 text-ink-500 leading-relaxed">
              「查错别字与语病」不读设定资料，出结果更快；「查逻辑与设定矛盾」会读设定资料。
              两块可分别跑、分别看结果，互不覆盖。
            </div>

            {PROOF_ORDER.map(scope => {
              const st = proofs[scope]
              const meta = PROOF_META[scope]
              if (!st.loading && !st.done) return null
              const completed = st.done && !st.error && !st.cancelled
              const fullyChecked = st.scanned > 0 && st.skipped === 0 && st.failedChunks === 0
                && st.unparsedChunks === 0 && st.protocolIssues.length === 0 && st.unlocated === 0
              // 4.1.7：原文已不存在（not-found）说明作者已手动改掉，不再挂在列表中报「定位失败」
              const visible = dropNotFoundIssues(bodyText, st.issues)
              const visibleIssues = visible.issues
              const totalResolved = st.resolved + visible.removed
              return (
                <div key={scope} className="space-y-1.5">
                  <div className="text-10 font-medium text-ink-300">{meta.label}</div>
                  {st.loading && (
                    <div className="h-1 rounded bg-ink-700 overflow-hidden">
                      <div className="h-full bg-amber transition-[width] duration-200" style={{ width: `${st.progress.total ? (st.progress.done / st.progress.total) * 100 : 0}%` }} />
                    </div>
                  )}
                  {st.error && <div className="text-11 text-danger px-1">{st.error}</div>}
                  {st.done && st.cancelled && (
                    <div className="text-11 text-ink-300 px-1">已停止（保留已查出的 {visibleIssues.length} 处）</div>
                  )}
                  {completed && (
                    <div className="text-10 text-ink-500">
                      共校对 {st.scanned} 字{st.skipped > 0 ? `，跳过 ${st.skipped} 字` : ''}，发现 {visibleIssues.length} 处{totalResolved > 0 ? `（已处理 ${totalResolved} 处）` : ''}
                    </div>
                  )}
                  {completed && st.failedChunks > 0 && (
                    <div className="text-10 text-amber">
                      {st.failedChunks >= st.totalChunks
                        ? '本次未完成校对，所有分段都未返回结果。'
                        : `本次有 ${st.failedChunks}/${st.totalChunks} 段校对失败，建议重试。`}
                    </div>
                  )}
                  {visibleIssues.length > 0 && (
                    <div className="space-y-1.5 max-h-56 overflow-y-auto">
                      {visibleIssues.map((iss, issueIndex) => {
                        // 3.2.3 · R1：建议类只展示、不提供替换（`fix` 可能是一句建议，不是改写文本）
                        const repl = isReplaceable(iss)
                        const issueKey = proofIssueKey(iss)
                        // 3.3.1 · P7：定位对建议类同样开放；失效/多义按原因禁用并说明，不猜位置
                        const located = locateProofIssue(bodyText, iss)
                        const canLocate = located.ok && !!chapterId
                        const locateHint = located.ok
                          ? (chapterId ? '把正文滚到这处并选中，不修改正文' : '当前没有可定位的章节')
                          : locateFailureText(located.reason)
                        return (
                          <div key={issueKey} className="rounded bg-ink-850 border border-ink-700/70 px-2 py-1.5" data-proof-issue={issueKey}>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="inline-block px-1.5 py-px rounded text-11 border bg-ink-700 text-ink-300 border-ink-600">{iss.type}</span>
                              <span className="min-w-0 max-w-full break-words text-11 text-danger line-through">{iss.quote}</span>
                              <span className="text-10 text-ink-500">{repl ? '→' : '建议'}</span>
                              <span className={`min-w-0 max-w-full break-words text-11 ${repl ? 'text-success' : 'text-ink-200'}`}>{repl ? iss.fix : (iss.suggestion || '（无具体建议）')}</span>
                            </div>
                            {iss.why && <div className="text-10 text-ink-400 mt-0.5">{iss.why}</div>}
                            {iss.stale && <div className="text-10 text-amber/80 mt-0.5">正文已改动，这条的位置失效了</div>}
                            {!located.ok && !iss.stale && (
                              <div className="text-10 text-amber/80 mt-0.5">{locateHint}</div>
                            )}
                            <div className="mt-2 flex flex-wrap items-center gap-1.5">
                              <Button variant="secondary" size="xs"
                                disabled={!canLocate}
                                title={locateHint}
                                onClick={() => {
                                  if (!located.ok || !chapterId) return
                                  /**
                                   * 面板保持展开：诊室是右侧浮层，正文仍在左侧可见，方便作者连续核对修改。
                                   * （4.1.7 起已替换条目也会回写任务中心，收起再开不会复活。）
                                   */
                                  const handled = requestProofLocate({
                                    chapterId, source: 'clinic', scope,
                                    index: issueIndex + 1, total: visibleIssues.length,
                                    start: located.start, end: located.end,
                                    quote: iss.quote, issueKey,
                                  })
                                  if (!handled) showToast('当前不在正文页，无法定位原文', 'info')
                                }}
                                className="shrink-0"
                              >
                                定位原文
                              </Button>
                              {repl && !iss.stale && (
                                <Button variant="success" size="xs"
                                  onClick={() => replaceOne(scope, iss)}
                                  className="shrink-0"
                                >
                                  替换此条
                                </Button>
                              )}
                              <CopyProofText text={repl ? iss.fix : iss.suggestion} replacement={repl} inline />
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                  {completed && (st.unparsedChunks > 0 || st.protocolIssues.length > 0 || st.unlocated > 0) && (
                    <div className="text-10 text-amber px-1">
                      {st.unparsedChunks > 0 && <div>有 {st.unparsedChunks} 段返回无法解析，不能当作"没有问题"。</div>}
                      {st.protocolIssues.length > 0 && <div>有 {st.protocolIssues.length} 条结果格式不合法已忽略：{st.protocolIssues.join('；')}</div>}
                      {st.unlocated > 0 && <div>有 {st.unlocated} 条引文定位不到，已忽略。</div>}
                    </div>
                  )}
                  {completed && fullyChecked && visibleIssues.length === 0 && (
                    <div className="text-center text-11 text-success py-1">
                      <CheckCircle2 size={13} className="inline mr-1" /> {totalResolved > 0 ? `本轮检出的问题已全部处理（共 ${totalResolved} 处）` : '未发现问题'}
                    </div>
                  )}
                </div>
              )
            })}

            {/* 诊断范围：完整（正文）/ 简略（摘要） */}
            <div className="flex items-center gap-1.5 text-10 text-ink-500">
              <span>诊断范围</span>
              <div className="flex rounded-md overflow-hidden border border-ink-700">
                <Button variant="bare"
                  onClick={() => setDiagMode('full')}
                  className={`px-2 py-0.5 transition-colors ${diagMode === 'full' ? 'bg-amber/20 text-amber' : 'text-ink-400 hover:text-ink-200'}`}
                  title="喂入本章全文：诊断最准，但耗时长、费 token"
                >完整（正文）</Button>
                <Button variant="bare"
                  onClick={() => setDiagMode('brief')}
                  className={`px-2 py-0.5 transition-colors ${diagMode === 'brief' ? 'bg-amber/20 text-amber' : 'text-ink-400 hover:text-ink-200'}`}
                  title="只喂「章节压缩摘要」（约原文 1/10）：速度快、省 token"
                >简略（摘要）</Button>
              </div>
            </div>
            <Button variant="bare"
              onClick={() => void runDiag()}
              disabled={!writingReady || diag.loading}
              className={`${aiBtnCls} bg-amber/15 border-amber/30 text-amber hover:bg-amber/25`}
              title={!writingReady ? (acpWriting ? '请先在模型设置中连接 ACP Agent' : AI_DISABLED_HINT) : '主编视角：优先级 / 隐藏风险 / 批量建议'}
            >
              {diag.loading ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
              {diag.loading ? '诊断中…' : 'AI 综合诊断（优先级 / 隐藏风险 / 批量建议）'}
            </Button>
            {!writingReady && <div className="text-10 text-ink-500 leading-relaxed px-1">{acpWriting ? '请先在模型设置中连接 ACP Agent' : AI_DISABLED_HINT}</div>}
            

            {diag.error && <div className="text-11 text-danger px-1">{diag.error}</div>}
            {diag.data && (
              <div data-jiewenji-report="diagnosis" className="rounded-lg border border-amber/25 bg-amber/5 px-3 py-2.5">
                {renderReport(diag.data.report)}
              </div>
            )}
          </>
  )
}
