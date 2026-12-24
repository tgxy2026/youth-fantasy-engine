/**
 * 跑团工作台 · 行动输入区（4.0 · Phase C 从 RunPanel 拆出）
 *
 * 保留 3.9.5 的全部交互：快捷动作按钮（观察 / 交谈 / 取证一键填词）、
 * 实时行动归类与难度预览（取自本局规则包）、本轮检定结果回显、Ctrl/Cmd+Enter 发送、
 * 忙碌时「取消本轮」。新增：模型未就绪时禁用发送并给出可读原因（不静默回落到别的通道）。
 */
import { Button } from '@/components/common/Button'
import { getRulePack } from '@/lib/run/rules'
import type { KpCheck } from '@/lib/run/turn'
import type { RunActionKind } from '@/lib/run/runTypes'

const QUICK_ACTIONS: readonly { kind: RunActionKind; text: string }[] = [
  { kind: '观察', text: '我观察四周环境与异常' },
  { kind: '交谈', text: '我向在场人打听细节' },
  { kind: '取证', text: '我搜查现场并收集物证' },
]

export interface RunComposerProps {
  actionText: string
  onChange: (v: string) => void
  busy: boolean
  lastCheck: KpCheck | null
  /** 本局规则包 id（缺省 / 未知 ⇒ 默认 d20-lite） */
  rulePackId?: string
  /** 模型是否就绪（同源 useTavernReady，含 ACP 判定） */
  ready: boolean
  /** 未就绪时的可读原因 */
  readyNote: string
  onSend: () => void
  onCancel: () => void
}

export default function RunComposer({
  actionText, onChange, busy, lastCheck, rulePackId, ready, readyNote, onSend, onCancel,
}: RunComposerProps) {
  const pack = getRulePack(rulePackId)
  const previewKind: RunActionKind = actionText.trim() ? pack.kindOf(actionText) : '观察'
  const previewDiff = pack.difficultyFor(previewKind)
  const canSend = !!actionText.trim() && ready && !busy

  return (
    <>
      <div className="mb-1.5 flex flex-wrap items-center gap-2">
        <span className="text-12 font-semibold text-ink-200">你的行动</span>
        {QUICK_ACTIONS.map(q => (
          <Button
            key={q.kind}
            variant="secondary"
            size="xs"
            disabled={busy}
            title={actionText.trim() ? '输入框已有内容，清空后可一键填入' : `填入「${q.text}」`}
            onClick={() => { if (!actionText.trim()) onChange(q.text) }}
          >
            {q.kind}
          </Button>
        ))}
        <span className="text-10 text-ink-500">
          {actionText.trim() ? `预判：${previewKind} · 难度 ${previewDiff}` : '成败由系统掷定，KP 照结果演'}
        </span>
        {lastCheck && (
          <span className="ml-auto rounded-md border border-ink-700/80 bg-ink-900/60 px-2 py-0.5 text-11 text-ink-400 tabular-nums" title={lastCheck.label}>
            本轮：{lastCheck.kind} · 难度 {lastCheck.difficulty} · 掷 {lastCheck.roll} ⇒
            <b className={lastCheck.outcome === '失败' ? 'text-danger' : lastCheck.outcome === '大成功' ? 'text-success' : 'text-amber'}> {lastCheck.outcome}</b>
          </span>
        )}
      </div>
      <div className="flex items-end gap-2">
        <textarea
          className="flex-1 min-h-[56px] bg-ink-900 border border-ink-700 rounded-lg px-3 py-2 text-13 text-ink-100 outline-none focus:border-amber/50 resize-y"
          placeholder="我搜查抽屉 / 我问他昨晚在哪 / 我观察四周…（Ctrl+Enter 发送）"
          aria-label="你的行动"
          value={actionText}
          onChange={e => onChange(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229 && (e.ctrlKey || e.metaKey) && canSend) {
              e.preventDefault()
              onSend()
            }
          }} />
        {busy ? (
          <Button variant="secondary" size="md" onClick={onCancel} title="中止本轮 KP 请求（已掷的检定仍会留下一条行动记录）">
            取消本轮
          </Button>
        ) : (
          <Button variant="primary" size="md" disabled={!canSend} onClick={onSend}
            title={!ready ? readyNote : !actionText.trim() ? '先写你要做什么' : '开始 KP 一轮'}>
            开始 KP 一轮
          </Button>
        )}
      </div>
      {!ready && (
        <p className="mt-1.5 text-10 leading-relaxed text-amber" role="status">{readyNote}</p>
      )}
    </>
  )
}
