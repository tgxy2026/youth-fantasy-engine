import HelpPopover from '@/components/common/HelpPopover'
import NumberField from '@/components/common/NumberField'
import { Button } from '@/components/common/Button'
import { showToast } from '@/components/dialogs/dialogs'
import { AI_TIMEOUT_MIN_SEC, AI_TIMEOUT_MAX_SEC, AI_TIMEOUT_DEFAULT_SEC } from '@/lib/ai'

interface Props {
  timeoutSec: number
  changeTimeout: (sec: number) => Promise<void>
}

/** AI 模型配置 · 结构化任务请求超时卡片 */
export function AITimeoutSection({ timeoutSec, changeTimeout }: Props) {
  return (
    <div className="mt-5 pt-4 border-t border-ink-700">
      <div className="flex items-center gap-1.5 mb-1">
        <h3 className="text-12 font-semibold text-ink-200">请求超时</h3>
        <HelpPopover title="请求超时怎么用" width="23rem" size={13}>
          <p>单次 AI 请求最多等多久。超时就中断并报错（不会自动重试）。</p>
          <p className="mt-1.5"><b>长文生成不按总时长一刀切</b>：续写 / 校对 / 拆书这类走流式，只要模型持续出字就继续等；但<b>长时间没有新内容会判「输出停滞」</b>并停止等待（已收到的片段会保留在错误信息里）。这条管的是<b>结构化任务</b>（设定抽取、审核、汇总、取名这类要一次性拿到完整结果的）。</p>
          <p className="mt-1.5">本地大模型首次调用要加载进显存、慢机器跑长任务，都可能超过默认值 —— 报「请求超时」就把它调大。</p>
          <p className="mt-1.5">酒馆模式有自己的「请求超时」（在酒馆控制面板里），两者互不影响。</p>
        </HelpPopover>
      </div>
      <p className="text-11 text-ink-500 mb-2.5 leading-relaxed">
        结构化任务（设定抽取 / 审核 / 汇总 / 取名等）的单次等待上限；流式长文不受它限制。
        <span className="text-ink-600">只影响主应用，酒馆模式另有设置。</span>
      </p>
      <div className="flex items-center gap-2">
        <NumberField
          value={timeoutSec}
          ariaLabel="请求超时（秒）"
          min={AI_TIMEOUT_MIN_SEC} max={AI_TIMEOUT_MAX_SEC} step={10}
          className="w-24 bg-ink-800 border border-ink-700 rounded-lg text-ink-100 text-12 px-3 py-1.5 outline-none focus:border-amber/40"
          onChange={v => { if (v !== undefined) void changeTimeout(v) }}
          onClamped={v => showToast(`请求超时已调回边界 ${v} 秒`, 'info')}
        />
        <span className="text-11 text-ink-500">秒（{AI_TIMEOUT_MIN_SEC}–{AI_TIMEOUT_MAX_SEC}）</span>
        {timeoutSec !== AI_TIMEOUT_DEFAULT_SEC && (
          <Button variant="secondary" size="xs" className="ml-auto" onClick={() => void changeTimeout(AI_TIMEOUT_DEFAULT_SEC)}>
            恢复默认 {AI_TIMEOUT_DEFAULT_SEC} 秒
          </Button>
        )}
      </div>
    </div>
  )
}
