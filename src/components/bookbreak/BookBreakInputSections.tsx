// ============ 一键拆书 · 原文 / 切分预览 / 收尾选项（3.8.4 · F5 从 BookBreakPanel 拆出）============
//
// 只负责输入区展示与受控回调；切分、任务、写库仍在 BookBreakPanel。
// 🔴 保留 data-guide 锚点：page-header / bookbreak-source / bookbreak-options 由本文件持有 source/options。
import type { RefObject } from 'react'
import { FileDown, X } from 'lucide-react'
import AIDataSourceNote from '@/components/ai/AIDataSourceNote'
import AutoTextarea from '@/components/common/AutoTextarea'
import { Button } from '@/components/common/Button'
import HelpPopover from '@/components/common/HelpPopover'
import NumberField from '@/components/common/NumberField'
import { showToast } from '@/components/dialogs/dialogs'
import { estimateCalls } from '@/lib/bookbreak/run'
import type { ImportAdvice } from '@/lib/bookbreak/recommend'
import type { SplitResult } from '@/lib/bookbreak/split'
import { foldVh } from '@/lib/settings/theme'
import {
  DEFAULT_RELATION_LIMITS, RELATION_LIMIT_META, clampRelationLimits, isDefaultLimits,
  type RelationMaterialLimits,
} from '@/lib/bookbreak/relationMaterial'

const fmtNum = (n: number) => n.toLocaleString('zh-CN')

interface BookBreakInputSectionsProps {
  raw: string
  setRaw: (v: string) => void
  preview: SplitResult | null
  advice: ImportAdvice | null
  plan: { volumes: { title: string }[]; chapterCount: number } | null
  running: boolean
  fileRef: RefObject<HTMLInputElement | null>
  onFile: (f: File) => Promise<void> | void
  onClear: () => void
  titleSamples: string
  setTitleSamples: (v: string) => void
  writeToChapters: boolean
  setWriteToChapters: (v: boolean) => void
  summarizeForms: boolean
  setSummarizeForms: (v: boolean) => void
  organizeRelations: boolean
  setOrganizeRelations: (v: boolean) => void
  extractOutlines: boolean
  setExtractOutlines: (v: boolean) => void
  limits: RelationMaterialLimits
  setLimits: (v: RelationMaterialLimits) => void
  showLimits: boolean
  setShowLimits: (fn: (v: boolean) => boolean) => void
  saveRelationLimits: (v: RelationMaterialLimits) => Promise<RelationMaterialLimits>
  resetRelationLimits: () => Promise<RelationMaterialLimits>
}

export default function BookBreakInputSections({
  raw, setRaw, preview, advice, plan, running, fileRef, onFile, onClear,
  titleSamples, setTitleSamples, writeToChapters, setWriteToChapters,
  summarizeForms, setSummarizeForms, organizeRelations, setOrganizeRelations, extractOutlines, setExtractOutlines,
  limits, setLimits, showLimits, setShowLimits, saveRelationLimits, resetRelationLimits,
}: BookBreakInputSectionsProps) {
  return (
    <>
      {/* 原文 */}
      <section data-guide="bookbreak-source" className="rounded-lg border border-ink-700 bg-ink-800/40 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-13 text-ink-100">原文</span>
          <span className="text-11 text-ink-500">{raw.length.toLocaleString()} 字</span>
          <div className="flex-1" />
          <Button size="xs" variant="secondary" disabled={running} onClick={() => fileRef.current?.click()}>
            <FileDown size={12} /> 导入 .txt / .md / .docx
          </Button>
          <Button size="xs" variant="secondary" disabled={running || !raw}
            onClick={onClear}>
            <X size={12} /> 清空
          </Button>
        </div>
        <input
          ref={fileRef} type="file"
          accept=".txt,.md,.docx,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          className="hidden"
          onChange={e => { const f = e.target.files?.[0]; if (f) void onFile(f); e.target.value = '' }}
        />
        {/* 2026-11-24 全宽改版：宽屏下原文输入与标题示例并排（5:3），窄屏保持上下堆叠 */}
        <div className="mt-2 grid items-start gap-2 @min-[64rem]/workspace:grid-cols-[minmax(0,5fr)_minmax(0,3fr)]">
        {/**
          * 🔴 3.8.4 · 第 7 批 C4：原文框**必须有高度上限**。
          *    粘进几十万字时，输入框若随内容/拖拽无限长高，整页版面会被顶到只剩一个框
          *    （下方的开关、按钮、进度全部被挤出首屏，且每敲一个字都触发重排抖动）。
          *    固定基准高（h-56，空态与短文本手感不变）+ 上限 + 容器内滚动：
          *    超长原文在框内滚，页面版面不动；`resize-y` 仍可拖，但拖不到超过上限。
          *    ⚠️ 刻意**不**换成 `AutoTextarea`：它靠量 scrollHeight 定高，
          *    几十万字每次输入都要重排一次，正是这里要避免的抖动源。
          *    ⚠️ 上限走 `foldVh()`（红线 11：裸 vh 不折算界面缩放）。
          */}
        <textarea
          value={raw}
          onChange={e => setRaw(e.target.value)}
          disabled={running}
          spellCheck={false}
          placeholder="把小说原文粘贴到这里（支持整本），或点右上角「导入 .txt / .md / .docx」。"
          style={{ maxHeight: `min(${foldVh('60vh')}, 32rem)` }}
          className="h-56 w-full resize-y overflow-y-auto rounded border border-ink-700 bg-ink-900 px-3 py-2 text-12 leading-relaxed text-ink-200 outline-none focus:border-amber/50 disabled:opacity-60"
        />
        {/* 2.6.1 · R2：章节标题示例 —— 本地规则认不出章节时的 AI 识别引导（拍板：有示例则 AI 优先） */}
        <div className="rounded border border-ink-700 bg-ink-900/60 p-2.5">
          <div className="flex items-center gap-1.5">
            <span className="text-11 font-medium text-ink-200">章节标题示例</span>
            <HelpPopover title="章节标题示例怎么用" width="22rem">
              {'原文的章节标题写法不标准（如「01|风起」「风起（一）」），本地规则认不出来时在这里帮忙：照原文里的标题样式抄几行进来（一行一条，3~5 条为宜）。\n\n· 填了示例：拆书时本地规则先认一遍，认不出就交给 AI 按示例找出章节起始行（识别结果会逐字回原文核对，对不上就放弃）；\n· 不填：按原来的方式处理 —— 本地规则认不出就按字数分块；\n· 本地规则已经认出章节时示例不会被用到（不耗模型调用）。'}
            </HelpPopover>
          </div>
          {/* 2026-10-14：原为固定 h-14（约 3 行）+ 右侧滚动条，示例稍多就看不全 ⇒ 改自适应高度，
              下限 3 行（保持点击区域），上限 240px 后转内部滚动，避免长文本把面板撑得过长。 */}
          <AutoTextarea
            value={titleSamples}
            onChange={v => setTitleSamples(v)}
            disabled={running}
            spellCheck={false}
            minRows={3}
            maxHeight={240}
            placeholder={'一行一条，照原文里的标题样式抄，例如：\n01|风起\n02|逆流'}
            className="mt-1.5 rounded border border-ink-700 bg-ink-900 px-2.5 py-1.5 text-ink-200 outline-none focus:border-amber/50 disabled:opacity-60"
          />
          <div className="mt-1 text-10 text-ink-500">
            {preview
              ? preview.mode === 'chapters'
                ? `本地规则已识别出 ${preview.stats.count} 章，示例不会被用到。`
                : titleSamples.trim()
                  ? '本地规则未识别到章节标题 —— 拆书时将先用 AI 按你的示例识别章节边界（识别失败自动回到按字数分块）。'
                  : '本地规则未识别到章节标题，将按字数分块。想让 AI 按章节切分？在上面照原文标题样式抄几行示例。'
              : '先在上方粘贴或导入原文，这里会告诉你切分方式。'}
          </div>
          <AIDataSourceNote feature="bookbreak-split" />
        </div>
        </div>
        {/* 三个收尾开关：宽屏三列并排，窄屏保持堆叠（关系开关的「材料上限」面板仍在整行下方展开） */}
        <div data-guide="bookbreak-options" className="mt-2 grid items-start gap-x-4 gap-y-2 @min-[64rem]/workspace:grid-cols-3">
        <label className="flex items-start gap-1.5 text-11 text-ink-300">
          <input
            type="checkbox"
            checked={writeToChapters}
            disabled={running}
            onChange={e => setWriteToChapters(e.target.checked)}
            className="mt-0.5"
          />
          <span>
            同时把原文写入<b className="text-ink-100">正文编辑</b>（按识别出的结构建卷 / 章）
            <span className="text-ink-500"> —— 切分完就能在「正文写作」里翻着读；已有卷章只追加、不动。</span>
          </span>
        </label>
        <label className="flex items-start gap-1.5 text-11 text-ink-300">
          <input
            type="checkbox"
            checked={summarizeForms}
            disabled={running}
            onChange={e => setSummarizeForms(e.target.checked)}
            className="mt-0.5"
          />
          <span>
            末尾汇总<b className="text-ink-100">全书级设定</b>（作品信息 / 世界设定 / 力量体系 等表单页签）
            <span className="text-ink-500"> —— 多一次模型调用，把整本书的信息收敛成一份档案；已填过的字段只补空、不覆盖你手改过的内容。</span>
          </span>
        </label>
        <label className="flex items-start gap-1.5 text-11 text-ink-300">
          <input
            type="checkbox"
            checked={organizeRelations}
            disabled={running}
            onChange={e => setOrganizeRelations(e.target.checked)}
            className="mt-0.5"
          />
          <span>
            末尾整理<b className="text-ink-100">人物关系 / 势力关系</b>
            <span className="text-ink-500">
              {' —— '}多两次模型调用（两张表各一次）。这两张表是逐章抽取产不出来的：关系是「两两事实」，
              要同时定住 A、B 两人并对齐已有条目（A→B 与 B→A 各算一条，同对还可并存多种关系类型），所以放到末尾整本看完再收一次。
              整理出的关系会并进下面草稿列表，与实体一起勾选、一次写入。
            </span>
          </span>
        </label>
        <label className="flex items-start gap-1.5 text-11 text-ink-300">
          <input
            type="checkbox"
            checked={extractOutlines}
            disabled={running}
            onChange={e => setExtractOutlines(e.target.checked)}
            className="mt-0.5"
          />
          <span>
            同步逆向生成<b className="text-ink-100">章节细纲</b>（入草稿待审）
            <span className="text-ink-500"> —— 提炼每章核心事件、人物、章末钩子与情绪曲线，与实体一起勾选后写入《章节细纲》。</span>
          </span>
        </label>
        </div>
        {organizeRelations && (
          <div className="mt-1.5 pl-5">
            <Button size="xs" variant="secondary" disabled={running} onClick={() => setShowLimits(v => !v)}>
              {showLimits ? '收起材料上限' : '调整材料上限'}
              {!isDefaultLimits(limits) && <span className="text-amber"> · 已调整</span>}
            </Button>
            {showLimits && (
              <div className="mt-2 rounded border border-ink-700 bg-ink-900/40 px-3 py-2">
                <p className="text-11 leading-relaxed text-ink-400">
                  材料＝<b className="text-ink-200">已抽出的实体清单 ＋ 开篇原文样本</b>，
                  是这一步唯一的输入（一次调用），因此必须有上限。下面给的是推荐值与推荐理由；
                  改成多少由你定 —— 改完立刻生效于下次运行，并会记住。
                </p>
                <div className="mt-2 space-y-2">
                  {RELATION_LIMIT_META.map(m => (
                    <label key={m.key} className="block">
                      <span className="flex items-center gap-2">
                        <span className="w-28 shrink-0 text-12 text-ink-200">{m.label}</span>
                        <NumberField
                          value={limits[m.key]}
                          min={m.min}
                          max={m.max}
                          step={m.step}
                          disabled={running}
                          title={`${m.label}：${m.min}~${m.max} ${m.unit}（超出会调回最近的边界）`}
                          onChange={v => {
                            const next = clampRelationLimits({ ...limits, [m.key]: v } as RelationMaterialLimits)
                            setLimits(next)
                            void saveRelationLimits(next)
                          }}
                          onClamped={(v, dir) => showToast(
                            `${m.label}已调整为${dir === 'max' ? '上限' : '下限'} ${v} ${m.unit}`, 'info')}
                          className="w-20 rounded border border-ink-700 bg-ink-900 px-2 py-0.5 text-12 text-ink-100 outline-none focus:border-amber/50 disabled:opacity-60"
                        />
                        <span className="text-11 text-ink-500">{m.unit} · 推荐 {DEFAULT_RELATION_LIMITS[m.key]}</span>
                      </span>
                      <span className="mt-0.5 block text-11 leading-relaxed text-ink-500">{m.why}</span>
                    </label>
                  ))}
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Button size="xs" variant="secondary" disabled={running || isDefaultLimits(limits)}
                    onClick={() => { void resetRelationLimits().then(setLimits) }}>
                    恢复推荐值
                  </Button>
                  <span className="text-11 text-ink-500">
                    调大更准也更慢；材料到顶会截断并标注「后面已省略」，不会静默丢。
                  </span>
                </div>
              </div>
            )}
          </div>
        )}
        {writeToChapters && (
          <div className="mt-1 text-11 leading-relaxed text-ink-500">
            建议在<b className="text-ink-300">新建的项目</b>里拆书：整本正文会写进「当前项目」，
            与已有内容混在一起后续不好清理。
          </div>
        )}
      </section>

      {/* 切分预览 */}
      {preview && (
        <div className="mt-2 space-y-1 rounded border border-ink-700 bg-ink-900/40 px-3 py-2 text-11 leading-relaxed text-ink-300">
          <div>
            识别为 <b className="text-ink-100">{preview.chapters.length}</b>
            {preview.mode === 'chapters' ? ' 章' : ' 块（未识别到章节标题，已按段落分块）'}
            ，共 {fmtNum(preview.stats.chars)} 字 ≈ {fmtNum(preview.stats.estTokens)} 词元
            ，预计 <b className="text-ink-100">{estimateCalls(preview)}</b> 次模型调用。
          </div>
          {/* 导入量 / 耗时建议：口径是「逐章抽取，导入量不撞窗口，受限的是调用次数与耗时」 */}
          {advice && (
            <div className={advice.level === 'ok' ? 'text-success' : 'text-amber'}>
              {advice.level === 'ok' ? '✓ ' : 'ⓘ '}{advice.note}
              <span className="text-ink-400"> 推荐单次导入不超过 {fmtNum(advice.recommendedChars)} 字（约 {advice.recommendedChapters} 章）。</span>
            </div>
          )}
          {/* 落库结构预览：开跑前就能看到会建成几卷几章、卷名是什么 */}
          {plan && (
            <div className="text-ink-400">
              将写入正文：<b className="text-ink-100">{plan.volumes.length} 卷 / {plan.chapterCount} 章</b>
              {plan.volumes.length > 0 && plan.volumes.length <= 4 && `（${plan.volumes.map(v => v.title).join('、')}）`}
            </div>
          )}
          {preview.stats.truncated && (
            <div className="text-amber">
              ⓘ 超出处理上限，本轮只处理前 {preview.chapters.length} {preview.mode === 'chapters' ? '章' : '块'}。
            </div>
          )}
        </div>
      )}
    </>
  )
}
