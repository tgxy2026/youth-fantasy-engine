/**
 * AI 用途路由 + 备用链（3.8.0 · M1-D 从 `AIConfigPanel` 抽出）。
 *
 * 抽出的理由与 `AIConfigFields` 同口径：面板本体已贴着 800 行软上限，这里是**受控哑组件** —
 * 只接收 routing / fallbacks / providers 与两个回调，不持有状态、不读写存储。
 *
 * 口径：
 *  · 主模型留空 = 跟随当前模型（升级零行为变化）；
 *  · 备用链最多 2 个，只在网络超时 / 输出停滞 / 429 / 5xx 时切换，401/403/400 不切换；
 *  · 备用下拉里剔除主模型与前面已选过的，避免「自己备自己」。
 */
import HelpPopover from '@/components/common/HelpPopover'
import type { AIProvider, FallbackMap, RoutingMap, TaskRole } from '@/lib/ai'
import { MAX_FALLBACKS, ROLE_HINT, ROLE_LABEL, TASK_ROLES } from '@/lib/ai'

const SELECT_CLS = 'min-w-0 flex-1 bg-ink-800 border border-ink-700 rounded-lg text-ink-100 text-12 px-3 py-1.5 outline-none focus:border-amber/40'

export default function AIRoutingPanel({
  routing,
  fallbacks,
  usable,
  onRoute,
  onFallback,
}: {
  routing: RoutingMap
  fallbacks: FallbackMap
  usable: AIProvider[]
  onRoute: (role: TaskRole, id: string) => void
  /** `index` 从 0 起；传空串表示清空该位并顺带清掉后面的 */
  onFallback: (role: TaskRole, index: number, id: string) => void
}) {
  return (
    <div>
      <div className="flex items-center gap-1.5 mb-1">
        <h3 className="text-12 font-semibold text-ink-200">AI 用途路由</h3>
        <HelpPopover title="AI 用途路由怎么用" width="23rem" size={13}>
          <p>给不同用途的 AI 任务分别指定模型：<b>创作</b>写好正文、<b>审校</b>材料读得多、<b>整理</b>调用最频繁。</p>
          <p className="mt-1.5">三格全部留空 ⇒ 所有功能都跟随上面的「当前模型」，与你从没设过它时完全一样。</p>
          <p className="mt-1.5">指定的模型被删除、或没填全配置 ⇒ 自动回落到当前模型，不会报错。</p>
          <p className="mt-1.5">典型用法：正文用质量最好的模型，「整理」指向一个便宜 / 快的模型，几十次整理调用就不必都占用主力模型。</p>
          <p className="mt-1.5"><b>备用模型</b>：主模型遇到网络超时、输出停滞、429 限流或 5xx 时按顺序自动换下一个；密钥错误 / 模型名错误（401/403/400）不会切换，而是直接报错，避免掩盖配置问题。已切换成功的调用会在统计页标出实际模型与切换原因。</p>
        </HelpPopover>
      </div>
      <p className="text-11 text-ink-500 mb-2.5 leading-relaxed">
        留空即跟随当前模型。悬停每一项可看它在管哪些功能。
      </p>
      <div className="space-y-2.5">
        {TASK_ROLES.map(role => {
          // 指向已删除 / 被本形态禁用的模型时，按「跟随当前模型」显示 —— 与真实解析一致（回落）
          const val = usable.some(p => p.id === routing[role]) ? routing[role] : ''
          const fb = fallbacks[role] ?? []
          return (
            <div key={role}>
              <div className="flex items-center gap-2">
                <span className="w-14 shrink-0 text-12 text-ink-300">{ROLE_LABEL[role]}</span>
                <select
                  className={SELECT_CLS}
                  value={val}
                  onChange={e => onRoute(role, e.target.value)}
                  title={ROLE_HINT[role]}
                >
                  <option value="">（跟随当前模型）</option>
                  {usable.map(p => (
                    <option key={p.id} value={p.id}>{p.name} · {p.model || '未设模型'}</option>
                  ))}
                </select>
              </div>
              <div className="mt-1 flex items-center gap-1.5 pl-[3.75rem]">
                <span className="shrink-0 text-10 text-ink-600">备用</span>
                {Array.from({ length: MAX_FALLBACKS }, (_, i) => {
                  const value = usable.some(p => p.id === fb[i]) ? fb[i] : ''
                  return (
                    <select
                      key={i}
                      className="min-w-0 flex-1 bg-ink-800 border border-ink-700 rounded-md text-ink-300 text-10 px-2 py-1 outline-none focus:border-amber/40 disabled:opacity-40"
                      value={value}
                      disabled={i > 0 && !fb[i - 1]}
                      onChange={e => onFallback(role, i, e.target.value)}
                      title="主模型遇到网络超时 / 429 / 5xx 时按顺序切换"
                    >
                      <option value="">{i === 0 ? '无备用' : '—'}</option>
                      {usable
                        .filter(p => p.id !== routing[role] && !fb.slice(0, i).includes(p.id))
                        .map(p => (
                          <option key={p.id} value={p.id}>{p.name} · {p.model || '未设模型'}</option>
                        ))}
                    </select>
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
