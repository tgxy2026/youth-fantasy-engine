/**
 * 3.9.0 · 模型实战体检抽屉（C2）。
 *
 * 只做展示与编排：指标计算在 `lib/ai/modelSmokeBenchmark.ts`，真实请求走 `aiCore.chat`。
 * 🔴 运行前明确告知会发起 2 次真实调用（可能计费）；运行中可取消；取消 / 失败不写缓存。
 */
import { useEffect, useRef, useState } from 'react'
import { Loader2, Play, Trash2, X } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { chat } from '@/lib/ai'
import { capabilityConfigFingerprint } from '@/lib/ai/capabilityProfile'
import { protocolOf, type AIProvider } from '@/lib/aiCore/core'
import {
  SMOKE_NOTICE, clearSmokeRecords, loadSmokeRecord, persistSmokeRecord,
  runModelSmokeBenchmark, type SmokeBenchmarkResult, type SmokeCacheRecord, type SmokeTarget,
} from '@/lib/ai/modelSmokeBenchmark'

function targetOf(provider: AIProvider): SmokeTarget {
  return {
    endpoint: provider.baseUrl,
    modelId: provider.model,
    protocol: protocolOf(provider),
    configFingerprint: capabilityConfigFingerprint(provider),
  }
}

export default function ModelSmokeTestDrawer({ provider, onClose }: { provider: AIProvider; onClose: () => void }) {
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<SmokeBenchmarkResult | null>(null)
  const [cached, setCached] = useState<SmokeCacheRecord | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    let alive = true
    void loadSmokeRecord(targetOf(provider)).then(record => { if (alive) setCached(record) })
    return () => { alive = false }
  }, [provider])

  useEffect(() => () => abortRef.current?.abort(), [provider.id])

  const run = async () => {
    if (!provider.model.trim()) {
      showToast('请先填写模型名称，再开始体检', 'info')
      return
    }
    if (!provider.local && protocolOf(provider) !== 'ollama' && !provider.baseUrl.trim()) {
      showToast('请先填写接口地址，再开始体检', 'info')
      return
    }
    const ok = await confirmDialog({
      title: '开始模型实战体检',
      message: '将发起 2 次真实模型调用、消耗真实 Token（可能产生费用），使用固定开发集短样本；运行中可随时取消。\n\n'
        + '结果只作参考，不代表模型优劣，也不包含任何平台检测或通过率结论。取消 / 超时 / 失败不会写入缓存。',
      confirmText: '开始体检',
    })
    if (!ok) return
    const ctrl = new AbortController()
    abortRef.current = ctrl
    setRunning(true)
    setResult(null)
    try {
      const target = targetOf(provider)
      const outcome = await runModelSmokeBenchmark({
        target,
        signal: ctrl.signal,
        chat: async input => {
          const started = Date.now()
          let firstTokenAt = 0
          const text = await chat(provider, [
            { role: 'system', content: input.system },
            { role: 'user', content: input.user },
          ], {
            ...(input.output === 'json-object' ? { output: 'json-object' as const } : { output: 'text' as const }),
            reasoning: 'off',
            signal: input.signal,
            onToken: () => { if (!firstTokenAt) firstTokenAt = Date.now() },
          })
          return { text, ttftMs: firstTokenAt ? firstTokenAt - started : undefined }
        },
      })
      setResult(outcome)
      if (outcome.state === 'ok' && outcome.record) {
        await persistSmokeRecord(outcome.record)
        setCached(outcome.record)
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : '体检失败', 'error')
    } finally {
      setRunning(false)
      abortRef.current = null
    }
  }

  const clearCache = async () => {
    const count = await clearSmokeRecords()
    setCached(null)
    showToast(count ? `已清除 ${count} 条体检缓存` : '没有可清除的体检缓存', 'info')
  }

  const metrics = result?.cases.filter(item => item.metrics) ?? []

  return (
    <div className="mt-2 rounded-lg border border-amber/25 yfe-surface-3 px-3 py-2.5 page-enter">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-12 font-medium text-ink-100">实战体检</span>
        <span className="text-10 text-ink-500">2 次真实调用 · 可随时取消</span>
        <div className="ml-auto flex items-center gap-2">
          {running && <Button variant="secondary" size="xs" onClick={() => abortRef.current?.abort()}><X size={11} /> 取消</Button>}
          <Button variant="secondary" size="xs" disabled={running} onClick={() => void run()}>
            {running ? <><Loader2 size={11} className="animate-spin" /> 体检中…</> : <><Play size={11} /> 开始体检</>}
          </Button>
          <Button variant="bare" size="xs" onClick={onClose} aria-label="关闭实战体检"><X size={12} /></Button>
        </div>
      </div>

      <p className="mt-1.5 text-10 leading-relaxed text-ink-500">{SMOKE_NOTICE}</p>

      {cached && !running && !result && (
        <p className="mt-1.5 text-10 text-ink-400">
          上次成功体检：{new Date(cached.at).toLocaleString('zh-CN')} · 平均首字 {cached.summary.ttftMs} ms ·
          {' '}{cached.summary.charsPerSec} 字/秒 · JSON {cached.summary.jsonPass ? '通过' : '未通过'} ·
          {' '}关键词 {Math.round(cached.summary.keywordHitRate * 100)}% · 套话 {cached.summary.deAiTellCount}
          <Button variant="bare" size="xs" className="ml-2" onClick={() => void clearCache()}><Trash2 size={10} /> 清除</Button>
        </p>
      )}

      {result && (
        <div className="mt-2 space-y-1.5">
          <p className={`text-11 ${result.state === 'ok' ? 'text-ink-300' : 'text-amber'}`}>{result.message}</p>
          {metrics.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-10">
                <thead className="text-ink-500">
                  <tr>
                    <th className="text-left font-normal py-1 pr-2">用例</th>
                    <th className="text-right font-normal py-1 px-2">首字</th>
                    <th className="text-right font-normal py-1 px-2">总耗时</th>
                    <th className="text-right font-normal py-1 px-2">字/秒</th>
                    <th className="text-right font-normal py-1 px-2">JSON</th>
                    <th className="text-right font-normal py-1 px-2">关键词</th>
                    <th className="text-right font-normal py-1 pl-2">套话</th>
                  </tr>
                </thead>
                <tbody className="text-ink-300">
                  {result.cases.map(item => (
                    <tr key={item.id} className="border-t border-ink-700">
                      <td className="py-1 pr-2">{item.label}{item.state === 'failed' ? `（失败：${item.error ?? ''}）` : ''}</td>
                      <td className="text-right py-1 px-2">{item.metrics ? `${item.metrics.ttftMs} ms` : '—'}</td>
                      <td className="text-right py-1 px-2">{item.metrics ? `${item.metrics.totalMs} ms` : '—'}</td>
                      <td className="text-right py-1 px-2">{item.metrics ? item.metrics.charsPerSec : '—'}</td>
                      <td className="text-right py-1 px-2">{item.metrics?.jsonPass === undefined ? '—' : item.metrics.jsonPass ? '通过' : '未通过'}</td>
                      <td className="text-right py-1 px-2">{item.metrics ? `${Math.round(item.metrics.keywordHitRate * 100)}%` : '—'}</td>
                      <td className="text-right py-1 pl-2">{item.metrics ? item.metrics.deAiTellCount : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
