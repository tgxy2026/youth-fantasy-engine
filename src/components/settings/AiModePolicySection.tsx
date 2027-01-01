/**
 * 模型设置 · AI 功能模式（4.1.8）。
 *
 * 在「全部 AI 功能」与「仅辅助创作（禁用直接生成）」之间一键切换。
 * 默认「全部 AI 功能」，切换即时生效，同时约束 API / ACP / MCP。
 */
import { useState } from 'react'
import { ChevronDown, ChevronRight, ShieldCheck, Sparkles } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { showToast } from '@/components/dialogs/dialogs'
import {
  DIRECT_GEN_FEATURE_LABELS,
  setAiModePolicy,
  useAiModePolicy,
  type AiModePolicy,
} from '@/lib/ai/aiModePolicy'

export default function AiModePolicySection() {
  const mode = useAiModePolicy()
  const [listOpen, setListOpen] = useState(false)
  const assistOnly = mode === 'assist-only'

  const handlePick = (next: AiModePolicy) => {
    if (next === mode) return
    setAiModePolicy(next)
    showToast(
      next === 'assist-only'
        ? '已切换为「仅辅助创作」：已禁用 10 项直接生成功能与 MCP 写正文工具'
        : '已切换为「全部 AI 功能」：所有 AI 功能均已恢复可用',
      'info',
    )
  }

  return (
    <section
      data-guide="settings-ai-mode"
      className="rounded-lg border border-ink-700 bg-ink-800/40 p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          {assistOnly
            ? <ShieldCheck size={15} className="shrink-0 text-amber" />
            : <Sparkles size={15} className="shrink-0 text-amber" />}
          <div className="min-w-0">
            <h2 className="text-14 font-semibold text-ink-100">AI 功能模式</h2>
            <p className="text-11 text-ink-400">
              {assistOnly
                ? '当前仅保留辅助创作类功能；直接生成正文与 MCP 写正文工具已禁用（API / ACP / MCP 同步生效）。'
                : '当前允许使用全部 AI 功能（含直接生成与辅助创作）。'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="AI 功能模式">
          <Button
            variant="toggle"
            size="sm"
            selected={mode === 'all'}
            aria-pressed={mode === 'all'}
            onClick={() => handlePick('all')}
          >
            全部 AI 功能
          </Button>
          <Button
            variant="toggle"
            size="sm"
            selected={assistOnly}
            aria-pressed={assistOnly}
            onClick={() => handlePick('assist-only')}
          >
            仅辅助创作（禁用直接生成）
          </Button>
        </div>
      </div>

      <div className="rounded-md border border-ink-700/70 bg-ink-900/40 px-3 py-2 text-11 text-ink-300 space-y-2">
        <p className="leading-relaxed">
          <strong className="text-ink-200 font-medium">保留可用的辅助创作功能：</strong>
          校对审读、续写方向、一致性检查、设定抽取/整理、表单与角色卡/大纲补全、AI 助手对话、AI 取名、灵感融合衔接卡、情节推演画布、对话引导、酒馆模式、AI 插图工坊、WCP 网页资料包、MCP 读取与元数据管理等。
        </p>

        <button
          type="button"
          onClick={() => setListOpen(v => !v)}
          className="flex items-center gap-1 text-11 text-ink-400 hover:text-ink-200 transition-colors"
        >
          {listOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <span>{listOpen ? '收起' : '查看'}「仅辅助创作」下禁用的直接生成功能（{DIRECT_GEN_FEATURE_LABELS.length} 项）</span>
        </button>

        {listOpen && (
          <ul className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-1 pl-4 list-disc text-ink-400">
            {DIRECT_GEN_FEATURE_LABELS.map(label => (
              <li key={label}>{label}</li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
