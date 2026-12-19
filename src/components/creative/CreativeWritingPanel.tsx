/**
 * 创意写作（AI 自动工作流；F-06 改造为横向双页签：「从零创作」|「整章改写」）
 *
 * 长任务状态仍在 lib/creativeSession 的模块级 store（切页签内容不丢）。
 * 保留 data-guide="creative-setup" / "creative-flow" / "creative-rewrite" 锚点，
 * 使用 hidden 切换显示，确保分步引导与既有静态门禁完整可用且无纵向堆叠冗余。
 */
import { useState } from 'react'
import { PenLine, Wand2 } from 'lucide-react'
import AIDataSourceNote from '@/components/ai/AIDataSourceNote'
import { readExcludeUnusedIdeas, writeExcludeUnusedIdeas } from '@/lib/ai/ideasContextPref'
import { readStringPref, writeStringPref } from '@/lib/settings/uiPrefs'
import HelpPopover from '@/components/common/HelpPopover'
import { PAGE_DESCRIPTION_CLASS, PAGE_HEADER_BLOCK_CLASS, PAGE_TITLE_CLASS } from '@/components/common/PageHeader'
import InterviewChat from '@/components/creative/InterviewChat'
import NewProjectAdvice from '@/components/app/NewProjectAdvice'
import { showToast } from '@/components/dialogs/dialogs'
import { aiChatJson } from '@/lib/ai'
import { CREATIVE_SEED_SPEC, seedFromFilled } from '@/lib/creative/creativeSeed'
import { updateInputs } from '@/lib/creative/creativeSession'
import { useCreativeWritingModel } from '@/components/creative/useCreativeWritingModel'
import CreativeSetupSection from '@/components/creative/CreativeSetupSection'
import CreativeFlowSections from '@/components/creative/CreativeFlowSections'
import CreativeRewriteSection from '@/components/creative/CreativeRewriteSection'
import CreativeDialogs from '@/components/creative/CreativeDialogs'

type CreativeTab = 'create' | 'rewrite'
const CREATIVE_TAB_PREF = 'creative-active-tab'

export default function CreativeWritingPanel() {
  const m = useCreativeWritingModel()
  const { inp, interview, setInterview } = m
  const [excludeIdeas, setExcludeIdeas] = useState<boolean>(() => readExcludeUnusedIdeas())
  const [activeTab, setActiveTab] = useState<CreativeTab>(() => {
    const saved = readStringPref(CREATIVE_TAB_PREF)
    return saved === 'rewrite' ? 'rewrite' : 'create'
  })

  const switchTab = (next: CreativeTab) => {
    setActiveTab(next)
    writeStringPref(CREATIVE_TAB_PREF, next)
  }

  return (
    <div data-guide="page-header" className="w-full">
      <div className={`${PAGE_HEADER_BLOCK_CLASS} mb-3`}>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className={PAGE_TITLE_CLASS}>创意写作</h1>
          <HelpPopover title="创意写作怎么用" pin>
            <div className="space-y-1.5 text-11 leading-relaxed text-ink-300">
              <p>本页分为两个工作模式页签：<b>从零创作</b>（大纲规划与逐章连写）与<b>整章改写</b>（润色 / 扩写 / 精简 / 续写 / 改写已有章节）。</p>
              <p>· <b>短篇</b> —— 一次跑完：<b>大纲 + 正文</b>（设定奠基 → 分卷大纲 → 逐章连写），或者只做大纲规划。</p>
              <p>· <b>中长篇</b> —— 两阶段分开做：① <b>只做大纲规划</b>；② <b>只生成正文</b>。</p>
              <p>· <b>两个人工闸门</b>：设定草稿与大纲都必须你确认后才落库、才继续 —— 人定方向，AI 跑量。</p>
              <p className="text-ink-500">跑长任务时可以随时切去「正文编辑」看稿 —— 任务不会中断，切回来进度与断点都还在。</p>
              <AIDataSourceNote feature="creative-writing" compact />
            </div>
          </HelpPopover>
        </div>
        <p className={PAGE_DESCRIPTION_CLASS}>按篇幅与阶段生成大纲和正文，或对已有章节做整章改写，人工闸门确认后才落库。</p>
      </div>

      {/* 横向双页签 + 会话级开关 */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-ink-700/70 pb-2.5">
        <div role="tablist" aria-label="创意写作模式" className="inline-flex items-center gap-1 rounded-xl border border-ink-700/80 bg-ink-900/70 p-1">
          <button
            type="button"
            role="tab"
            id="creative-tab-create"
            aria-selected={activeTab === 'create'}
            aria-controls="creative-panel-create"
            onClick={() => switchTab('create')}
            className={`inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg text-12 font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber ${
              activeTab === 'create'
                ? 'bg-amber/15 text-amber border border-amber/40'
                : 'text-ink-300 hover:text-ink-100 border border-transparent'
            }`}
          >
            <PenLine size={13} /> 从零创作
          </button>
          <button
            type="button"
            role="tab"
            id="creative-tab-rewrite"
            aria-selected={activeTab === 'rewrite'}
            aria-controls="creative-panel-rewrite"
            onClick={() => switchTab('rewrite')}
            className={`inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg text-12 font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber ${
              activeTab === 'rewrite'
                ? 'bg-amber/15 text-amber border border-amber/40'
                : 'text-ink-300 hover:text-ink-100 border border-transparent'
            }`}
          >
            <Wand2 size={13} /> 整章改写
          </button>
        </div>

        <label
          className="flex items-center gap-1.5 text-11 text-ink-400 cursor-pointer select-none"
          title="只在本次会话生效（不保存）：生成规划资料时跳过《灵感素材》里 状态=未用 的条目"
        >
          <input
            type="checkbox"
            checked={excludeIdeas}
            onChange={e => { const v = e.target.checked; setExcludeIdeas(v); writeExcludeUnusedIdeas(v) }}
            className="accent-amber"
          />
          本次不带未用灵感素材（只影响本次会话）
        </label>
      </div>

      {/* 页签 1：从零创作 */}
      <div
        id="creative-panel-create"
        role="tabpanel"
        aria-labelledby="creative-tab-create"
        hidden={activeTab !== 'create'}
      >
        <NewProjectAdvice kind="creative-writing" />
        <div data-guide="creative-setup"><CreativeSetupSection m={m} /></div>
        <div data-guide="creative-flow"><CreativeFlowSections m={m} /></div>
      </div>

      {/* 页签 2：整章改写 */}
      <div
        id="creative-panel-rewrite"
        role="tabpanel"
        aria-labelledby="creative-tab-rewrite"
        hidden={activeTab !== 'rewrite'}
      >
        <div data-guide="creative-rewrite"><CreativeRewriteSection m={m} /></div>
      </div>

      <CreativeDialogs m={m} />
      {interview && (
        <InterviewChat
          subject={CREATIVE_SEED_SPEC.subject}
          spec={CREATIVE_SEED_SPEC}
          existing={inp.seed.trim() || undefined}
          callChat={(msgs, opts) => aiChatJson(msgs, { signal: opts.signal })}
          onClose={() => setInterview(false)}
          onApply={filled => {
            const text = seedFromFilled(filled)
            if (text) updateInputs({ seed: text })
            setInterview(false)
            showToast('已填入想法 —— 生成的是要点提纲，改完再开始创作')
          }}
          applyLabel="填入想法"
          persistScope="creative-seed"
          persistLabel="一句话想法"
        />
      )}
    </div>
  )
}
