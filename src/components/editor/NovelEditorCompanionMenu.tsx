import { Check, ChevronDown, Loader2, PenTool, RefreshCw, X } from 'lucide-react'
import HelpPopover from '@/components/common/HelpPopover'
import AIDataSourceNote from '@/components/ai/AIDataSourceNote'
import { Button } from '@/components/common/Button'
import { INLINE_SUGGEST_LIMITS, type InlineSuggestLength } from '@/lib/ai/aiTasks'
import { AI_ASSIST_ONLY_HINT, useAiModePolicy } from '@/lib/ai/aiModePolicy'
import { dimLabels, type STYLE_DIM_IDS } from '@/lib/tavern/companionStyle'
type StyleDimId = (typeof STYLE_DIM_IDS)[number]

interface Props {
  writingReady: boolean
  acpWriting: { name: string } | null
  ghostBusy: boolean
  hasGhost?: boolean
  onAcceptGhost?: () => void
  onRefreshGhost?: () => void
  companion: boolean
  setCompanion: (fn: (prev: boolean) => boolean) => void
  dismissGhost: () => void
  companionLen: InlineSuggestLength
  setCompanionLen: (v: InlineSuggestLength) => void
  companionDeAi: boolean
  setCompanionDeAi: (v: boolean) => void
  companionStyleSpec: boolean
  setCompanionStyleSpec: (v: boolean) => void
  companionStyleNote: string
  companionStyleDims: StyleDimId[]
  setStyleNotePrompt: (v: boolean) => void
}

/** 编辑器顶栏「AI 伴写」设置浮窗 */
export function NovelEditorCompanionMenu(p: Props) {
  const {
    writingReady, acpWriting, ghostBusy, hasGhost = false, onAcceptGhost, onRefreshGhost, companion, setCompanion, dismissGhost,
    companionLen, setCompanionLen, companionDeAi, setCompanionDeAi,
    companionStyleSpec, setCompanionStyleSpec, companionStyleNote, companionStyleDims,
    setStyleNotePrompt,
  } = p
  const assistOnly = useAiModePolicy() === 'assist-only'
  const effectiveReady = !assistOnly && writingReady
  const blockedReason = assistOnly ? AI_ASSIST_ONLY_HINT : (acpWriting ? '请先在模型设置中连接 ACP Agent' : '未配置模型')
  const blockedBadge = assistOnly ? '已禁用' : (acpWriting ? '未连接' : '未配置')

  return (
    <HelpPopover
      title="AI 伴写"
      width="22rem"
      triggerVariant="secondary"
      triggerClassName="shrink-0 !bg-transparent !border-transparent hover:!bg-ink-800/70 hover:!border-ink-700/60 !shadow-none"
      triggerDisabled={!effectiveReady}
      triggerTitle={!effectiveReady
        ? blockedReason
        : companion ? 'AI 伴写已开启（默认关闭），点击调整或关闭' : '点击开启 AI 伴写'}
      trigger={<>
        {ghostBusy ? <Loader2 size={14} className="animate-spin" /> : <PenTool size={14} />} AI 伴写
        <span className="text-11 text-ink-500">{!effectiveReady ? blockedBadge : companion ? '已开启' : '已关闭'}</span>
        <ChevronDown size={12} />
      </>}
    >
      {() => (
      <div data-editor-companion className="whitespace-pre-wrap text-11 leading-relaxed text-ink-200">
        <div className="mt-1.5 space-y-1.5">
          <div className="flex items-center gap-1.5">
            <span className="text-ink-400 shrink-0">建议长度</span>
            {(['short', 'sentence', 'two'] as InlineSuggestLength[]).map(k => (
              <Button variant="toggle" size="xs" key={k} selected={companionLen === k} aria-pressed={companionLen === k}
                onClick={() => { setCompanionLen(k); try { localStorage.setItem('novel-companion-len', k) } catch { /* ignore */ } }}
                title={`不超过 ${INLINE_SUGGEST_LIMITS[k].chars} 字`}>
                {INLINE_SUGGEST_LIMITS[k].label}
              </Button>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-ink-400 shrink-0">去 AI 味</span>
            <Button variant="toggle" size="xs" selected={companionDeAi} aria-pressed={companionDeAi}
              onClick={() => { const v = !companionDeAi; setCompanionDeAi(v); try { localStorage.setItem('novel-companion-deai', v ? '1' : '0') } catch { /* ignore */ } }}
              title="约束模型不用「仿佛 / 不禁 / 然而」这类套话开头、不堆四字成语与排比、不写空泛升华（默认开）">
              {companionDeAi ? '已开启' : '已关闭'}
            </Button>
            <span className="text-ink-500 text-11">压制套话与排比，默认开</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-ink-400 shrink-0">参考写作规范</span>
            <Button variant="toggle" size="xs" selected={companionStyleSpec} aria-pressed={companionStyleSpec}
              onClick={() => { const v = !companionStyleSpec; setCompanionStyleSpec(v); try { localStorage.setItem('novel-companion-stylespec', v ? '1' : '0') } catch { /* ignore */ } }}
              title="把《写作规范》里登记的坏习惯词 / 标点偏好 / 视角规则锚进伴写；关掉后只靠前文样本与下面的文风补充">
              {companionStyleSpec ? '已开启' : '已关闭'}
            </Button>
            <span className="text-ink-500 text-11">负面清单，默认开</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-ink-400 shrink-0">文风补充</span>
            <Button variant="toggle" size="xs" selected={!!companionStyleNote || companionStyleDims.length > 0}
              onClick={() => setStyleNotePrompt(true)}
              className="max-w-[13rem]"
              title={companionStyleDims.length
                ? `已选 ${companionStyleDims.length} 项：${dimLabels(companionStyleDims)}${companionStyleNote ? '\n原话：' + companionStyleNote : ''}`
                : (companionStyleNote || '点开勾选本次想补的方面（可多选），也可一句话描述，例如「冷硬白描，少心理活动，多用短对白」')}>
              <span className="truncate">{companionStyleDims.length
                ? `已选 ${companionStyleDims.length} 项${companionStyleNote ? ' + 原话' : ''}`
                : (companionStyleNote || '未设置（点击选择）')}</span>
            </Button>
          </div>
          <div className="flex items-center gap-2 mt-1 pt-2 border-t border-ink-700">
            <span className="text-ink-200 shrink-0">总开关</span>
            <Button variant="toggle" size="xs" selected={companion} aria-pressed={companion} disabled={!effectiveReady}
              onClick={() => setCompanion(o => { const v = !o; try { localStorage.setItem('novel-companion', v ? '1' : '0') } catch { /* ignore */ } if (!v) dismissGhost(); return v })}
              title={!effectiveReady ? blockedReason : companion ? '点击关闭 AI 伴写（默认关闭）' : '点击开启 AI 伴写'}>
              {companion ? '已开启' : '已关闭'}
            </Button>
            <span className="text-ink-500 text-11">{!effectiveReady ? (assistOnly ? '仅辅助模式已禁用' : acpWriting ? '请先在模型设置中连接 ACP Agent' : '需先接入模型') : companion ? '停笔即续写一句话' : '默认关闭'}</span>
          </div>
          <div className="text-ink-500 text-11 leading-relaxed">
            全部为本机记忆，换章不重置。
            {acpWriting
              ? `伴写正文会发给当前连接的 ACP Agent（${acpWriting.name}），由它转交给该 Agent 登录的账号；首次触发时会说明接收方与范围，随时可关掉本开关。`
              : '伴写正文只发给你当前选定的模型：本地不出本机，云端会上传到该服务商。'}
          </div>
        </div>
        <AIDataSourceNote feature="inline-suggest" />
        {companion && hasGhost && onAcceptGhost && onRefreshGhost && (
          <div className="mt-2 pt-2 border-t border-ink-700 flex flex-wrap items-center gap-1.5">
            <Button variant="primary" solid size="xs" onClick={onAcceptGhost} title="采纳当前伴写建议并写入正文（Ctrl+Enter）">
              <Check size={12} /> 采纳
            </Button>
            <Button variant="secondary" size="xs" onClick={onRefreshGhost} title="重新生成一句建议（Alt+/）">
              <RefreshCw size={12} /> 换一句
            </Button>
            <Button variant="secondary" size="xs" onClick={() => dismissGhost()} title="忽略当前建议（Esc）">
              <X size={12} /> 忽略
            </Button>
          </div>
        )}
        <details className="mt-2 border-t border-ink-700 pt-2">
          <summary className="cursor-pointer text-ink-400">伴写使用说明</summary>
          <div className="mt-1 whitespace-pre-wrap">
            {'停笔约 0.8 秒后自动感知前文，在光标处透出一句「浅灰色」续写建议。\n· Ctrl+Enter 采纳 → 文字正式落进正文（→ 在末尾时也可采纳）；\n· 继续打字 / Esc / 移动光标 → 建议悄悄消失，正文一个字都没被改过；\n· 对建议不满意 → 按 Alt+/ 换一句（会避开刚才那句，不会给你同一句）；\n· Alt+\\ 可随时手动触发一次；\n· Tab / Shift+Tab 归编辑器缩进，与伴写无关。\n\n文风不靠「选风格」，而是三层自动锚定：①光标前约 2000 字正文（最准的风格样本）②《写作规范》里你登记的坏习惯词 / 标点偏好（可关）③下面的文风补充（可勾选本次想补的方面，也可一句话描述）。\n\n'}
          </div>
        </details>
      </div>
      )}
    </HelpPopover>
  )
}

/** 伴写建议出现时的轻量操作条（仅在 companion && ghost 时显示；onMouseDown 阻止失焦） */
export function GhostActionBar({
  busy, onAccept, onRefresh, onDismiss,
}: {
  busy: boolean
  onAccept: () => void
  onRefresh: () => void
  onDismiss: () => void
}) {
  return (
    <div
      role="region"
      aria-label="AI 伴写建议操作"
      onMouseDown={e => e.preventDefault()}
      className="flex flex-wrap items-center gap-2 px-4 py-1.5 border-t border-amber/25 bg-amber/8 text-11 text-ink-200 shrink-0"
    >
      <span className="inline-flex items-center gap-1.5 text-amber font-medium">
        {busy ? <Loader2 size={12} className="animate-spin" /> : <PenTool size={12} />}
        伴写建议已就绪
      </span>
      <span className="text-ink-500 text-11 hidden sm:inline">可直接按 Ctrl+Enter 或点击采纳落入正文</span>
      <div className="ml-auto flex items-center gap-1.5">
        <Button variant="primary" solid size="xs" onClick={onAccept} title="采纳当前伴写建议并写入正文（Ctrl+Enter）">
          <Check size={12} /> 采纳
        </Button>
        <Button variant="secondary" size="xs" onClick={onRefresh} disabled={busy} title="绕过缓存换一句建议（Alt+/）">
          <RefreshCw size={12} /> 换一句
        </Button>
        <Button variant="secondary" size="xs" onClick={onDismiss} title="忽略当前建议（Esc）">
          <X size={12} /> 忽略
        </Button>
      </div>
    </div>
  )
}
