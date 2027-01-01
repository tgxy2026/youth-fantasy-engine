/**
 * 创意写作 · 创作设置（长度档 / 目标 / 想法 / 规划与连写入口）（C1 · 2.4.2 自 CreativeWritingPanel.tsx 拆出）
 *
 * 🔴 状态全部来自 useCreativeWritingModel（组件只收 m）。
 * 2026-11-24 全宽改版：连写设置在 ≥80rem 工作区宽度下双列并排（仅布局，逻辑未动）。
 */
import AutoTextarea from '@/components/common/AutoTextarea'
import NumberField from '@/components/common/NumberField'
import { useState } from 'react'
import { Eraser, GitBranch, Loader2, Play, Save, Sparkles, Square, Wand2 } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { copyText } from '@/components/dialogs/dialogs'
import { AI_DISABLED_HINT } from '@/lib/ai/aiScope'
import { AI_ASSIST_ONLY_HINT } from '@/lib/ai/aiModePolicy'
import InspirationPicker from '@/components/creative/InspirationPicker'
import ReferencePicker from '@/components/creative/ReferencePicker'
import RollingStateCard from '@/components/creative/RollingStateCard'
import PlotCandidatePanel from '@/components/creative/PlotCandidatePanel'
import { StyleProfilePicker } from '@/components/settings/StyleProfilePicker'
import { clearCreativeSession, hydrateCreativeSession, saveInputsNow, startCreativeRun, stopCreativeRun, updateInputs } from '@/lib/creative/creativeSession'
import { MAX_CHAPTERS_PER_VOLUME, MAX_OUTLINE_CHAPTERS, MAX_OUTLINE_VOLUMES } from '@/lib/ai/aiTasks'
import { DEAI_TEMPLATES } from '@/lib/outline/autoContinue'
import { MAX_CHAPTERS } from '@/lib/outline/writingPace'
import { STORY_TEMPLATES } from '@/lib/outline/storyStructures'
import { NUM_INPUT, fmtSavedAt, LENGTH_META, LENGTHS, TARGET_META, STRATEGY_META, STRATEGIES } from '@/components/creative/creativeWritingParts'
import type { CreativeWritingModel } from '@/components/creative/useCreativeWritingModel'

export default function CreativeSetupSection({ m }: { m: CreativeWritingModel }) {
  const { s, inp, setInterview, writingReady, assistOnly, acpWriting, busy, probe, onPickLength, onClearSeed, pace, outlineOnlyTarget, targets, hasOutline, needSeed, hasOutlineCards, batchTotal, batchOversize, gap, gapTotal, gapWillFill, gapFillTo, probeNote, canStart, startLabel } = m
  // 3.6.0 · F：剧情候选面板（只改细纲字段；首版只在创意写作页展示与保存）
  const [plotOpen, setPlotOpen] = useState(false)
  if (!s.hydrated) return (
    <section className="rounded-lg border border-ink-700 bg-ink-800/40 p-4 text-12 text-ink-300">
      创作记录尚未读入；如果等待时间过长，请检查存储后重新读取。
      <Button size="sm" variant="secondary" onClick={() => void hydrateCreativeSession()}>重新读取</Button>
    </section>
  )
  return (
    <>
      {/* 3.6.0 · F：剧情候选（只改细纲字段） */}
      {plotOpen && <PlotCandidatePanel onClose={() => setPlotOpen(false)} />}
      <section className="rounded-lg border border-ink-700 bg-ink-800/40 p-4">
        {/* ① 篇幅：短篇一次跑完；中长篇把大纲规划与正文生成分成两趟，各自可反复执行 */}
        <div className="flex flex-wrap items-center gap-1.5">
          {LENGTHS.map(l => (
            <Button key={l} variant="toggle" selected={inp.length === l} disabled={busy}
              title={LENGTH_META[l].hint} onClick={() => onPickLength(l)}
              className="rounded-lg">
              {LENGTH_META[l].label}
            </Button>
          ))}
        </div>

        {/* ② 这一次要产出什么（可选项随篇幅变化） */}
        <div className="mt-3 rounded-lg border border-ink-700 yfe-surface-3 px-3 py-2">
          <div className="mb-1.5 text-12 text-ink-300">这一次要产出什么</div>
          <div className="flex flex-wrap gap-1.5">
            {targets.map(k => (
              <Button key={k} variant="toggle" selected={inp.target === k} disabled={busy}
                onClick={() => updateInputs({ target: k })} title={TARGET_META[k].hint}
                className="rounded-lg">
                {TARGET_META[k].label}
              </Button>
            ))}
          </div>
          <p className="mt-1 text-10 leading-relaxed text-ink-500">{TARGET_META[inp.target].hint}</p>
          {/* 🔴 起点是自动判定的，所以必须把"AI 会从哪开始"写出来 —— 否则作者无从知道
              这一次到底会重跑设定、还是接着上次往下排。 */}
          {probeNote && <p className="mt-1 text-10 leading-relaxed text-amber">{probeNote}</p>}
        </div>

        {/* ③ 输入：库里还没有大纲 → 必须先给一句话想法（设定奠基的唯一依据）；
               已有大纲且要写正文 → 可以给一句可选的剧情方向 */}
        {needSeed ? (
          <div className="mt-3">
            {/* 一句话想法：给出**显式保存 / 清空**（老大 2026-09-20 要求）——
                原先只有自动防抖落盘：作者既看不到存没存，也没有一个能主动确认的动作。 */}
            <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-13 text-ink-200">一句话想法</span>
              <span className="text-10 text-ink-500"
                title={s.lastSavedAt ? `最近保存：${new Date(s.lastSavedAt).toLocaleString('zh-CN')}` : '改动会自动保存到本项目'}>
                {s.lastSavedAt ? `已保存 · ${fmtSavedAt(s.lastSavedAt)}` : '尚未保存'}
              </span>
              <div className="ml-auto flex items-center gap-1.5">
                <Button size="sm" variant="secondary" disabled={busy}
                  title="立刻把当前输入保存到本项目（平时改动也会自动保存）"
                  onClick={() => void saveInputsNow()}>
                  <Save size={12} /> 保存
                </Button>
                <Button size="sm" variant="secondary" disabled={busy || !inp.seed.trim()}
                  title="清空输入框，重新写"
                  onClick={() => void onClearSeed()}>
                  <Eraser size={12} /> 清空
                </Button>
              </div>
            </div>
            <textarea
              value={inp.seed}
              onChange={e => updateInputs({ seed: e.target.value })}
              disabled={s.running}
              spellCheck={false}
              placeholder="例：一个靠吞噬他人修为续命的少年，在正道与魔道之间越走越深。"
              className="h-24 w-full resize-y rounded border border-ink-700 bg-ink-900 px-3 py-2 text-12 leading-relaxed text-ink-200 outline-none focus:border-amber/50 disabled:opacity-60"
            />
            <p className="mt-1.5 text-11 leading-relaxed text-ink-500">
              想法按项目保存：切页签、关掉软件再打开都还在。「保存」立刻写入，「清空」清掉重写。
            </p>
          </div>
        ) : inp.target !== 'outline' ? (
          <div className="mt-3">
            <div className="mb-1.5 text-13 text-ink-200">情节概要（可选，不填则严格承接上一章往下写）</div>
            <AutoTextarea
              value={inp.intent}
              onChange={v => updateInputs({ intent: v })}
              minHeight={60}
              maxHeight={160}
              disabled={s.running}
              placeholder="例如：陈渊在秘境深处发现上古遗迹，意外获得一卷残破功法……"
            />
            <p className="mt-1.5 text-11 text-ink-500 leading-relaxed">
              小提示：续写前，若先对前几章正文通读梳理一遍（或在编辑器里重新生成章节压缩摘要），
              能让 AI 更好地承接剧情、衔接更自然流畅。
            </p>
          </div>
        ) : null}

        {/* 规模参数（同一行）：大纲规划档问"排多大"，正文档问"写多少"。
            🔴 尺寸一律 h-8（与本面板其余 toggle 对齐 —— 混着 24/28px 会看着散）。 */}
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-11 text-ink-400">
          {outlineOnlyTarget ? (
            <>
              {/* 中长篇才分批：短篇就是 1 卷，不劳作者去设 */}
              {/* 🔴 缺口模式下「本批卷数」不生效（本批只补那一卷）—— 收起来，免得作者以为它会算数 */}
              {inp.length === 'long' && !gap && (
                <label className="flex items-center gap-1.5">本批卷数
                  <NumberField value={inp.volumes} min={1} max={MAX_OUTLINE_VOLUMES} disabled={s.running}
                    title={`本批要排几卷：1 ~ ${MAX_OUTLINE_VOLUMES}（超出范围会调回最近的边界）`}
                    onChange={v => updateInputs({ volumes: v ?? 1 })} className={NUM_INPUT} />
                </label>
              )}
              <label className="flex items-center gap-1.5">{inp.length === 'long' ? '每卷章数' : '全书章数'}
                <NumberField value={inp.chaptersPerVolume} min={1} max={MAX_CHAPTERS_PER_VOLUME} disabled={s.running}
                  title={gap
                    ? '缺口模式下它用来推断「这一卷原本规划多少章」（老数据的卷卡只写了范围文本时靠它补齐）'
                    : `每卷多少章：1 ~ ${MAX_CHAPTERS_PER_VOLUME}（硬指标，超出范围会调回最近的边界）`}
                  onChange={v => updateInputs({ chaptersPerVolume: v ?? 20 })} className={NUM_INPUT} />
              </label>
              {/* 2.5.0 · A1 结构模板：给大纲规划注入「全书结构参考」（选「不使用」＝行为与旧版一致）。
                  🔴 缺口补齐模式下不显示 —— 缺口批次不注入结构参考（走向已被既有卷约束）。 */}
              {!gap && (
                <label className="flex items-center gap-1.5">参考结构
                  <select value={inp.structureId} disabled={s.running}
                    onChange={e => updateInputs({ structureId: e.target.value })}
                    title="给大纲规划注入全书结构参考（节拍占比按总章数折算，AI 贴合但不硬对齐）；缺口补齐不生效。"
                    className="bg-ink-800 border border-ink-700 rounded-md text-ink-100 text-11 px-2 py-1 outline-none focus:border-amber/40 disabled:opacity-60">
                    <option value="">不使用</option>
                    {STORY_TEMPLATES.map(t => (
                      <option key={t.id} value={t.id}>{t.name}（{t.beats.length} 拍）</option>
                    ))}
                  </select>
                </label>
              )}
              {/* 🔴 缺口模式：本次产出多少章由**缺口**决定，「卷数 × 每卷章数」不参与 —— 必须如实说明 */}
              {gap ? (
                <span className="text-10 text-amber">
                  本次补《{gap.title}》缺口 {gapTotal} 章中的第 {gap.gapFrom}-{gapFillTo} 章
                  {gapWillFill < gapTotal ? `（单批上限 ${MAX_OUTLINE_CHAPTERS} 章，剩下的下次继续）` : ''}
                  —— 卷数不生效，补满后再排新卷
                </span>
              ) : (
                <span className={batchOversize ? 'text-10 text-amber' : 'text-10 text-ink-500'}>
                  本批共 {batchTotal} 章
                  {batchOversize ? ` —— 超过单批上限 ${MAX_OUTLINE_CHAPTERS} 章，请拆成几批排` : ''}
                </span>
              )}
            </>
          ) : (
            <>
              <label className="flex items-center gap-1.5">本次写几章
                <NumberField value={inp.chapters} min={1} max={MAX_CHAPTERS} disabled={s.running}
                  title={`本次写几章：1 ~ ${MAX_CHAPTERS}（超出范围会调回最近的边界）`}
                  onChange={v => updateInputs({ chapters: v ?? 1 })} className={NUM_INPUT} />
              </label>
              <label className="flex items-center gap-1.5">每章目标字数
                <NumberField value={inp.words} min={800} max={8000} step={100} disabled={s.running}
                  title="每章目标字数：800 ~ 8000（超出范围会调回最近的边界）"
                  onChange={v => updateInputs({ words: v ?? 2500 })} className={NUM_INPUT} />
              </label>
              {/* 「用推荐值」紧跟每章目标字数（推荐值是按字数×模型窗口一起算出来的，
                  按钮文案里也写着调成几章，不会误读成"改字数"） */}
              {pace && inp.chapters !== pace.recommendedChapters && (
                <Button size="sm" variant="secondary" disabled={s.running} title={pace.model}
                  onClick={() => updateInputs({ chapters: pace.recommendedChapters })}>
                  用推荐值（{pace.recommendedChapters} 章）
                </Button>
              )}
            </>
          )}
          {/* 对话引导：只服务「一句话想法」那个输入框（库里已有大纲时用不上） */}
          {needSeed && (
            <Button size="sm" variant="secondary" disabled={s.running} onClick={() => setInterview(true)}>
              <Sparkles size={12} /> 对话引导
            </Button>
          )}
        </div>
        {!outlineOnlyTarget && pace && (
          <p title={pace.model} className={`mt-1 text-10 leading-relaxed ${pace.level === 'ok' ? 'text-ink-500' : 'text-amber'}`}>
            {pace.note}
          </p>
        )}

        {/* 连写设置（两种起点共用 —— 融合点之一：从零创作与接着写用的是同一套连写引擎，
            设定同步策略、去 AI 味儿、逐章确认两边完全一致）
            「只做大纲规划」不写正文，这些设置整块收起来，免得让人以为接下来还要连写 */}
        {!outlineOnlyTarget && (
        <details className="mt-3 rounded-lg border border-ink-700 yfe-surface-3 px-3 py-2" open>
          <summary className="cursor-pointer text-12 text-ink-200">连写设置（每章设定同步 · 去 AI 味儿 · 逐章确认）</summary>
          {/* 2026-11-24 全宽改版：宽屏下「同步策略」与「开关 + 去味 + 文风」双列并排，窄屏保持堆叠 */}
          <div className="mt-2.5 grid items-start gap-3 @min-[80rem]/workspace:grid-cols-2">
            <div>
              <div className="mb-1.5 text-12 text-ink-300">每章设定同步策略</div>
              <p className="mb-1.5 text-10 leading-relaxed text-ink-500">
                每章写完都会固定做三件事：① 抽取本章设定 → ② 新增的补登进设定表 → ③ 已登记且发生变化的信息做更新。
                下面三档只决定 ②③ 的力度，不决定做不做。
              </p>
              <div className="flex flex-wrap gap-1.5">
                {STRATEGIES.map(k => (
                  <Button key={k} variant="toggle" selected={inp.strategy === k} disabled={s.running}
                    onClick={() => updateInputs({ strategy: k })} title={STRATEGY_META[k].hint}
                    className="rounded-lg">
                    {STRATEGY_META[k].label}
                  </Button>
                ))}
              </div>
              <p className="mt-1 text-10 leading-relaxed text-ink-500">{STRATEGY_META[inp.strategy].hint}</p>
            </div>

            <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="toggle" selected={inp.deAiOn} disabled={s.running}
                onClick={() => updateInputs({ deAiOn: !inp.deAiOn })}
                className="rounded-lg"
                title="开启后，AI 每章初稿会先按所选提示词润色一遍，再交你裁决">
                <Wand2 size={12} className="mr-1" />
                去 AI 味儿：{inp.deAiOn ? '已开启' : '已关闭'}
              </Button>
              <Button variant="toggle" selected={inp.reviewEach} disabled={s.running}
                onClick={() => updateInputs({ reviewEach: !inp.reviewEach })}
                className="rounded-lg"
                title="开启时每章初稿弹窗让你决定采纳或重写；关闭＝全自动连写">
                逐章确认初稿：{inp.reviewEach ? '已开启' : '已关闭（全自动）'}
              </Button>
              {hasOutlineCards && (
                <Button variant="toggle" selected={inp.useOutline} disabled={s.running}
                  onClick={() => updateInputs({ useOutline: !inp.useOutline })}
                  className="rounded-lg"
                  title="项目里存在《章节细纲》卡时，按章号取当章细纲写进提示词，让正文跟着大纲走">
                  按《章节细纲》写：{inp.useOutline ? '已开启' : '已关闭'}
                </Button>
              )}
              {/* 🔴 正文缺口优先（2026-09-20）：这是本面板**唯一会改动已有正文**的开关，
                  所以文案必须把"改哪一章、改什么"讲明白 */}
              <Button variant="toggle" selected={inp.topUpLast} disabled={s.running}
                onClick={() => updateInputs({ topUpLast: !inp.topUpLast })}
                className="rounded-lg"
                title="开启时：开写新章之前，若最后一章明显没写完（字数低于目标），先把它补到目标字数再往下写。只补最后一章，历史章一个字不动">
                先补完最后一章：{inp.topUpLast ? '已开启' : '已关闭'}
              </Button>
              <Button variant="toggle" selected={inp.beatMode === true} disabled={s.running}
                onClick={() => updateInputs({ beatMode: !inp.beatMode })}
                className="rounded-lg"
                title="目标 >= 2400 字时将单章细纲拆成 2–3 个场景节拍分段写作，减少长章后半段失焦与注水，写完同步进正文节拍栏">
                场景节拍分段精写：{inp.beatMode ? '已开启' : '已关闭'}
              </Button>
              <Button variant="toggle" selected={inp.oocPrecheck === true} disabled={s.running}
                onClick={() => updateInputs({ oocPrecheck: !inp.oocPrecheck })}
                className="rounded-lg"
                title="初稿呈审前用审稿模型（review 角色）额外预检 OOC 与设定冲突；默认关闭以保持常规连写速度（本地快检始终开启）">
                审稿模型 OOC 预检：{inp.oocPrecheck ? '已开启' : '已关闭'}
              </Button>
              {/* 2.5.2 · A2：作者灵感（灵感夹只读勾选 → 注入本章提示词「作者灵感」段） */}
              <InspirationPicker disabled={s.running}
                selected={inp.inspirations ?? []}
                onChange={v => updateInputs({ inspirations: v })} />
              {/* 3.6.0 · C：创作参考（默认不勾选；过期卡不可选；只影响本次请求） */}
              <ReferencePicker disabled={s.running}
                selected={inp.referenceIds ?? []}
                onChange={v => updateInputs({ referenceIds: v.length ? v : undefined })} />
              {/* 3.6.0 · F：剧情候选 —— 只改已有细纲卡的字段，不碰正文与设定 */}
              <Button variant="toggle" selected={plotOpen} disabled={s.running}
                onClick={() => setPlotOpen(true)} className="rounded-lg"
                title="为已有章节细纲想出几个走法；应用时逐字段核对当前值，不覆盖你的修改">
                <GitBranch size={12} className="mr-1" />
                剧情候选
              </Button>
            </div>
            <RollingStateCard running={s.running} />

            {inp.deAiOn && (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-1.5">
                  {DEAI_TEMPLATES.map(t => (
                    <Button key={t.id} variant="toggle" selected={inp.deAiTpl === t.id} disabled={s.running}
                      onClick={() => updateInputs({ deAiTpl: t.id })} title={t.desc}
                      className="rounded-lg">
                      {t.label}
                    </Button>
                  ))}
                </div>
                {inp.deAiTpl === 'custom' && (
                  <AutoTextarea value={inp.deAiCustom} onChange={v => updateInputs({ deAiCustom: v })}
                    minHeight={50} maxHeight={140}
                    placeholder="粘贴你自己的去 AI 味儿提示词（例如：去掉说教感，多用短句……）" />
                )}
                <p className="text-10 leading-relaxed text-ink-500">
                  内置 3 套去味儿提示词（即网络常见「去 AI 味儿 skill」的本地化版本），可切换或自定义；
                  润色结果异常时自动保留原稿。
                  另外：初稿生成时就已经带上同一套文风纪律（模板词 / 句式 / 节奏三类判据），
                  不是「先写出一股 AI 腔、再回头洗」 —— 两道一起才洗得干净。
                </p>
              </div>
            )}

            {/* 文风档（#015）：与「去 AI 味儿」并列 —— 那条管「别像 AI」，这条管「像作者自己」 */}
            <StyleProfilePicker ownerTab="creative-writing"
              hint="按你提炼的文风落笔；与去 AI 味儿、灵感并列，互不覆盖" />
            </div>
          </div>
        </details>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          {s.resumeState === 'review-needed' && s.resumeClassification?.canResumeFromSafeCheckpoint ? (
            <Button size="sm" variant="primary" solid disabled={s.running || !canStart}
              onClick={() => void startCreativeRun({ forceCheckpoint: true })}>
              {s.running ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
              {s.running ? '创作中…' : `从安全检查点继续（第 ${s.resume?.doneChapters ?? 0} 章）`}
            </Button>
          ) : (
            <Button size="sm" variant="primary" solid disabled={s.running || !canStart || (s.resumeNeedsReview && !!s.resume) || s.resumeState === 'blocked'}
              onClick={() => void startCreativeRun()}>
              {s.running ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
              {s.running ? '创作中…' : startLabel}
            </Button>
          )}
          {!s.running && s.resume && (
            <Button size="sm" variant="secondary" disabled={assistOnly} onClick={() => void startCreativeRun({ fromScratch: true })}>
              从头重写（丢弃断点）
            </Button>
          )}
          {!s.running && s.resume && s.resumeState === 'blocked' && (
            <Button size="sm" variant="secondary" onClick={() => {
              const diag = JSON.stringify({ resume: s.resume, state: s.resumeState, reason: s.resumeBlockedReason, classification: s.resumeClassification }, null, 2)
              void copyText(diag, '诊断证据已复制到剪贴板')
            }}>
              复制诊断证据
            </Button>
          )}
          {s.running && (
            <Button size="sm" variant="danger" onClick={() => stopCreativeRun()}>
              <Square size={12} /> 中止
            </Button>
          )}
          {!s.running && s.result && (
            <Button size="sm" variant="secondary" onClick={clearCreativeSession}>清空本次记录</Button>
          )}
          {s.running && <span className="text-11 text-ink-400">{s.progress?.message ?? ''}</span>}
          {!writingReady && <span className="text-11 text-amber">{acpWriting ? '请先在模型设置中连接 ACP Agent' : AI_DISABLED_HINT}</span>}
          {writingReady && assistOnly && <span className="text-11 text-amber">{AI_ASSIST_ONLY_HINT}</span>}
        </div>

        {!s.running && (s.resume || s.resumeBlockedReason) && (
          <div className="mt-2 text-11 leading-relaxed">
            {s.resumeState === 'blocked' ? (
              <div className="rounded border border-red-500/40 bg-red-950/20 p-2.5 text-red-300">
                <b className="font-semibold text-red-200">🚫 恢复已阻止：</b>
                {s.resumeBlockedReason || '断点与当前书库存在严重冲突，无法安全自动续跑。'}
                <div className="mt-1 text-10 text-red-400">
                  正文被改动或章节丢失时坚决拒绝续跑，以防止剧情错位与重复生成。请核对章节后点击「从头重写」或点击「复制诊断证据」留档。
                </div>
              </div>
            ) : s.resumeState === 'review-needed' ? (
              <div className="rounded border border-amber/40 bg-amber-950/20 p-2.5 text-amber-200">
                <b className="font-semibold text-amber-100">⚠️ 恢复需确认：</b>
                {s.resumeBlockedReason || '当前断点缺少完整校验信息或存在非致命差异。'}
                <div className="mt-1 text-10 text-amber-300/80">
                  {s.resumeClassification?.canResumeFromSafeCheckpoint
                    ? `可点击上方「从安全检查点继续」从第 ${s.resume?.doneChapters ?? 0} 章往下连写，也可选择「从头重写」。`
                    : '请恢复原章数设置，或选择「从头重写」。'}
                </div>
              </div>
            ) : (
              <div className="text-ink-400">
                上次中止在：{s.resume?.label}。点「继续写作」从断点接着写，
                <b className="text-ink-300">已落库的章不会重写</b>；
                <span className="text-ink-500">修改「连写章数」后不能按此断点续跑，请恢复原章数或主动选择从头重写。</span>
                {/* 🔴 3.3.4 · R-1：断点写 meta 与章落库**不是**跨 store 事务（文件后端没有事务原语）。
                    规划允许的处置是「明确降级」：如实写明最坏情况，而不是承诺 exactly-once。
                    详见 docs/归档/3.3/3.3.4-开发规划-2026-10-31.md §11.1。 */}
                <span className="mt-0.5 block text-ink-600">
                  断点记录与章节落库不保证严格同一事务：若在写入途中被系统强杀，重开时最后一章可能需要重写一次（不会丢其它已确认保存的章节）。
                </span>
              </div>
            )}
          </div>
        )}
        <div className="mt-1.5 text-10 leading-relaxed text-ink-500">
          {outlineOnlyTarget
            ? (hasOutline
                ? `本次只做大纲规划：从第 ${(probe?.maxOutlineNo ?? 0) + 1} 章起接着往下排 ${batchTotal} 章（不写正文、不抽设定），确认后即收工。`
                : '本次只做大纲规划：先做设定奠基，再排分卷大纲与章节细纲。大纲确认后即收工、不写正文；两个闸门处都可放弃（放弃＝不留半成品）。')
            : (hasOutline
                ? '从项目里最后一章往下写，随时可中止；已落库的章不会被改写，写完去「正文编辑」逐章审阅。'
                : '本次会一次跑完：设定奠基 → 分卷大纲 → 逐章连写；随时可中止，写完去「正文编辑」逐章审阅。')}
        </div>
      </section>
    </>
  )
}
