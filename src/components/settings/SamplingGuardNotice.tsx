/**
 * 采样参数被拒 · 与会话内提醒（3.8.0 · M1-A）
 *
 * 【解决什么】`samplingGuard` 在撞到 400 时只记会话内存；作者这会儿正忙着写作，
 *   不会主动去「模型设置 → 采样参数」找那个勾选框。这里把刚发生的事**摆在眼前**：
 *   「这个端点刚拒绝过自定义采样参数，要不要以后都别发？」
 *
 * 🔴 只有作者确认才落盘（写进 provider 的 `disableSampling`）—— 不替作者改配置；
 *    「暂不处理」只清掉本次提醒，下次再撞到仍会提示（不会永久闭嘴）。
 * 🔴 保存走 `saveProviders()`（与面板同一条路），避免绕过密钥入库 / 存储上下文校验。
 */
import { useSyncExternalStore } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import {
  clearSamplingRejected, listSamplingRejected, samplingGuardVersion, subscribeSamplingGuard,
} from '@/lib/aiCore/samplingGuard'
import { loadProviders, saveProviders } from '@/lib/aiCore/session'

export default function SamplingGuardNotice({ onChanged }: { onChanged?: () => void }) {
  useSyncExternalStore(subscribeSamplingGuard, samplingGuardVersion)
  const rejected = listSamplingRejected()
  if (!rejected.length) return null

  const persist = async (providerId: string, model: string) => {
    const ok = await confirmDialog({
      title: '以后都不给这个模型发采样参数？',
      message: `刚才调用「${model || providerId}」时，端点以 400 拒绝了自定义采样参数（温度 / top_p 等）。\n\n`
        + '确认后会把该模型的「不发送采样参数」写进模型配置并保存 —— 写作 / 校对不受影响，只是不再带温度与惩罚项。\n'
        + '如果模型设置页有未保存的改动，会先按已保存的配置写入，请留意。',
      confirmText: '确认并保存',
    })
    if (!ok) return
    try {
      const providers = await loadProviders()
      const hit = providers.find(p => p.id === providerId)
      if (!hit) {
        clearSamplingRejected(providerId, model)
        showToast('这个模型已不在配置里，提醒已清除', 'info')
        return
      }
      if (hit.disableSampling !== true) {
        await saveProviders(providers.map(p => (p.id === providerId ? { ...p, disableSampling: true } : p)))
        onChanged?.()
      }
      clearSamplingRejected(providerId, model)
      showToast('已保存：之后调用该模型不再发送采样参数', 'success')
    } catch {
      showToast('模型配置没保存成功，请稍后重试', 'error')
    }
  }

  return (
    <div className="rounded-xl border border-amber/40 bg-amber/10 px-3 py-2.5">
      <div className="flex items-start gap-2">
        <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber" />
        <div className="min-w-0 flex-1">
          <p className="text-12 text-ink-100">刚有模型拒绝了自定义采样参数（HTTP 400）</p>
          <ul className="mt-1 space-y-1">
            {rejected.map(r => (
              <li key={`${r.providerId}\u0000${r.model}`} className="flex flex-wrap items-center gap-2 text-11 text-ink-300">
                <span className="truncate">{r.model || r.providerId}</span>
                <Button variant="secondary" size="xs" onClick={() => void persist(r.providerId, r.model)}>
                  以后不发送采样参数
                </Button>
                <Button variant="toggle" size="xs" onClick={() => { clearSamplingRejected(r.providerId, r.model) }}>
                  暂不处理
                </Button>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-10 text-ink-500 leading-relaxed">
            本次调用已自动跳过采样参数重发成功。确认后写入模型配置，之后不用每次多试一次。
          </p>
        </div>
      </div>
    </div>
  )
}
