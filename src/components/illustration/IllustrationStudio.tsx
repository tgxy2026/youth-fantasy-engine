/**
 * AI 插图工坊 · 侧滑抽屉（4.0 · Phase E）
 *
 * 三栏布局（窄屏纵向堆叠）：输入（身份字段 / 场景 / 风格 / 负面 / 参考图 / 种子）→
 * 最终提示词预览（可改、可复制）→ 候选结果（应用前必须作者点击确认）与最近历史。
 * 不改 58 页签；由根组件挂载一份，五个槽位入口按钮打开。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertCircle, Check, Copy, History, ImagePlus, Loader2, Maximize2, RefreshCw, Sparkles, Trash2, X,
} from 'lucide-react'
import SafeImage from '@/components/common/SafeImage'
import { Button } from '@/components/common/Button'
import { confirmDialog, copyText, showToast } from '@/components/dialogs/dialogs'
import { getActiveOverlayScope } from '@/lib/app/overlayScope'
import { Z } from '@/lib/app/zLayer'
import { readStringPref, writeStringPref } from '@/lib/settings/uiPrefs'
import { readAsDataURL } from '@/lib/media/imageShrink'
import {
  EMPTY_ILLUSTRATION_CONFIG, ILLUSTRATION_CONFIG_EVENT, backendLabel, illustrationReady,
  loadIllustrationConfig, normalizeIllustrationConfig, sendTargetNotice,
} from '@/lib/illustration/config'
import { compilePrompt, defaultCheckedKeys } from '@/lib/illustration/promptCompiler'
import { slotSpec } from '@/lib/illustration/specs'
import {
  cancelStudioGeneration, closeIllustrationStudio, dismissCandidate, getIllustrationSession,
  startStudioGeneration, subscribeIllustrationSession,
} from '@/lib/illustration/session'
import { applyCandidateToTarget } from '@/lib/illustration/targets'
import {
  clearIllustrationHistory, loadIllustrationHistory, type IllustrationHistoryItem,
} from '@/lib/illustration/history'
import type { IllustrationConfig, StudioCandidate } from '@/lib/illustration/types'

const STYLE_PREF_KEY = 'illustration-style'
const REF_MAX_BYTES = 10 * 1024 * 1024
const INPUT_CLS = 'w-full rounded-lg border border-ink-700 bg-ink-850 px-2.5 py-1.5 text-11 text-ink-100 outline-none focus:border-amber/40 placeholder:text-ink-600'
const LABEL_CLS = 'flex flex-col gap-1 text-11 text-ink-300'

function formatTime(at: number): string {
  try {
    const d = new Date(at)
    const p = (n: number) => String(n).padStart(2, '0')
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
  } catch { return '' }
}

export default function IllustrationStudio() {
  const [session, setSession] = useState(getIllustrationSession)
  const [config, setConfig] = useState<IllustrationConfig>(() => normalizeIllustrationConfig(EMPTY_ILLUSTRATION_CONFIG))
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [scene, setScene] = useState('')
  const [style, setStyle] = useState('')
  const [negative, setNegative] = useState('')
  const [promptOverride, setPromptOverride] = useState<string | null>(null)
  const [negativeOverride, setNegativeOverride] = useState<string | null>(null)
  const [seedText, setSeedText] = useState('')
  const [refImage, setRefImage] = useState<{ dataUrl: string; name: string } | null>(null)
  const [applyingId, setApplyingId] = useState('')
  const [previewCand, setPreviewCand] = useState<StudioCandidate | null>(null)
  const [history, setHistory] = useState<IllustrationHistoryItem[]>([])

  useEffect(() => subscribeIllustrationSession(() => setSession(getIllustrationSession())), [])

  const seed = session.seed
  const seedKey = seed ? `${seed.slot}:${seed.targetKey}` : ''
  const spec = slotSpec(seed?.slot ?? 'portrait')

  const refreshConfig = useCallback(() => {
    void loadIllustrationConfig().then(setConfig).catch(() => undefined)
  }, [])

  useEffect(() => {
    if (!session.open) return
    refreshConfig()
    window.addEventListener(ILLUSTRATION_CONFIG_EVENT, refreshConfig)
    return () => window.removeEventListener(ILLUSTRATION_CONFIG_EVENT, refreshConfig)
  }, [session.open, refreshConfig])

  // 切换目标 / 重新打开时重置输入（同目标重开保留候选）
  useEffect(() => {
    if (!session.open || !seed) return
    setChecked(new Set(defaultCheckedKeys(seed.identity ?? [])))
    setScene(seed.sceneHint ?? '')
    setStyle(readStringPref(STYLE_PREF_KEY) ?? '')
    setNegative('')
    setPromptOverride(null)
    setNegativeOverride(null)
    setSeedText('')
    setRefImage(null)
    setPreviewCand(null)
    setHistory(loadIllustrationHistory())
    // eslint-disable-next-line react-hooks/exhaustive-deps -- seed 以 seedKey 标识；重开同目标不重置输入
  }, [session.open, seedKey])

  useEffect(() => {
    if (!session.open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.keyCode === 229) return
      if (getActiveOverlayScope() !== null) return
      e.preventDefault()
      e.stopPropagation()
      if (previewCand) setPreviewCand(null)
      else closeIllustrationStudio()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [session.open, previewCand])

  const readyInfo = illustrationReady(config)
  const backendKind = readyInfo.kind ?? (config.activeBackend || 'comfyui')
  const compiled = useMemo(() => compilePrompt({
    backend: backendKind,
    identity: seed?.identity ?? [],
    checkedKeys: checked,
    scene, style, negative,
  }), [backendKind, seed, checked, scene, style, negative])

  const finalPositive = promptOverride ?? compiled.positive
  const finalNegative = negativeOverride ?? compiled.negative

  const toggleKey = (key: string) => {
    setChecked(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
    setPromptOverride(null)
  }

  const pickReference = async (file: File | undefined) => {
    if (!file) return
    if (!file.type.startsWith('image/')) { showToast('参考图请选择图片文件', 'error'); return }
    if (file.size > REF_MAX_BYTES) { showToast('参考图请控制在 10MB 以内', 'error'); return }
    try {
      setRefImage({ dataUrl: await readAsDataURL(file), name: file.name || 'reference.png' })
    } catch {
      showToast('参考图读取失败', 'error')
    }
  }

  const onGenerate = async () => {
    if (session.busy) return
    const prompt = finalPositive.trim()
    if (!prompt) { showToast('提示词是空的：先勾选身份字段，或填写场景 / 风格', 'info'); return }
    if (config.mode === 'cloud') {
      const okCloud = await confirmDialog({
        title: '确认发送到云端生图服务',
        message: `${sendTargetNotice(config, backendKind)}${refImage ? '\n本次包含已选参考图。' : ''}\n\n确认继续发送？`,
        confirmText: '确认生成',
      })
      if (!okCloud) return
    }
    if (style.trim()) writeStringPref(STYLE_PREF_KEY, style.trim())
    const parsedSeed = Number.parseInt(seedText.trim(), 10)
    const ok = await startStudioGeneration({
      config,
      prompt,
      negativePrompt: finalNegative,
      ...(Number.isFinite(parsedSeed) && parsedSeed > 0 ? { seed: parsedSeed } : {}),
      ...(refImage ? { referenceImage: { dataUrl: refImage.dataUrl, name: refImage.name } } : {}),
    })
    if (ok) {
      setHistory(loadIllustrationHistory())
      showToast('已生成候选：确认满意后再点「应用」写入槽位', 'success')
    }
  }

  const onApply = async (cand: StudioCandidate) => {
    if (!seed || applyingId) return
    setApplyingId(cand.id)
    try {
      const res = await applyCandidateToTarget(seed.targetKey, cand)
      if (res.ok) showToast(`已应用到「${seed.targetLabel}」—— 记得在对应页面保存`, 'success')
      else showToast(res.message || '应用失败', 'error')
    } finally {
      setApplyingId('')
    }
  }

  const goConfig = () => {
    closeIllustrationStudio()
    window.dispatchEvent(new CustomEvent('yfe:navigate', { detail: { tabId: 'model-settings' } }))
  }

  if (!session.open || !seed) return null
  const identity = (seed.identity ?? []).slice(0, 16)

  return (
    <div className="fixed inset-0" style={{ zIndex: Z.modal }} role="dialog" aria-modal="true" aria-label="AI 插图工坊">
      <button type="button" aria-label="关闭插图工坊遮罩" onClick={() => closeIllustrationStudio()}
        className="absolute inset-0 bg-ink-950/70 backdrop-blur-sm cursor-default" />
      <aside className="absolute right-0 top-0 bottom-0 w-full max-w-[900px] bg-ink-900 border-l border-ink-700 shadow-2xl flex flex-col">
        {/* 页头 */}
        <header className="shrink-0 px-4 py-3 border-b border-ink-700 flex items-center gap-3">
          <Sparkles size={16} className="text-amber shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-13 font-semibold text-ink-100">AI 插图工坊</h2>
              <span className={`text-10 px-1.5 py-0.5 rounded border ${readyInfo.ok
                ? 'border-success/30 bg-success/10 text-success'
                : 'border-amber/40 bg-amber/10 text-amber'}`}>
                {readyInfo.ok ? `已就绪 · ${backendLabel(readyInfo.kind!)}` : '待配置后端'}
              </span>
              <span className="text-10 px-1.5 py-0.5 rounded border border-ink-700 bg-ink-850 text-ink-400 tabular-nums">
                {spec.label} · {spec.ratio} · {spec.specText}
              </span>
            </div>
            <p className="text-10 text-ink-500 truncate mt-0.5">
              目标：{seed.targetLabel}
            </p>
          </div>
          <Button variant="icon-muted" size="sm" onClick={() => closeIllustrationStudio()} title="关闭（保留候选）" aria-label="关闭插图工坊">
            <X size={14} />
          </Button>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
          {!readyInfo.ok && (
            <div className="rounded-xl border border-ink-700 bg-ink-850/60 p-4 text-12 text-ink-300" data-guide="illustration-unconfigured">
              <p className="text-ink-100 font-medium mb-1 flex items-center gap-1.5"><AlertCircle size={13} className="text-amber" /> 还没有配置可用的插图后端</p>
              <p className="text-11 text-ink-400 mb-2">{readyInfo.reason || '先在模型设置里选择后端、填好地址与参数并保存。'}</p>
              <Button variant="primary" size="sm" onClick={goConfig}>去「模型设置 → 插图生成」配置</Button>
            </div>
          )}

          <div className="grid gap-4 md:grid-cols-2">
            {/* 左：输入 */}
            <div className="space-y-3 min-w-0">
              {identity.length > 0 && (
                <section>
                  <div className="text-11 text-ink-300 mb-1.5 flex items-center gap-2">
                    <span className="font-medium">身份字段（只取勾选的）</span>
                    <button type="button" className="text-10 text-ink-500 hover:text-amber"
                      onClick={() => { setChecked(new Set(identity.map(f => f.key))); setPromptOverride(null) }}>全选</button>
                    <button type="button" className="text-10 text-ink-500 hover:text-amber"
                      onClick={() => { setChecked(new Set()); setPromptOverride(null) }}>全不选</button>
                  </div>
                  <div className="max-h-40 overflow-y-auto rounded-lg border border-ink-700 bg-ink-850/50 p-2 space-y-1">
                    {identity.map(f => (
                      <label key={f.key} className="flex items-start gap-1.5 text-11 text-ink-300 cursor-pointer select-none">
                        <input type="checkbox" className="mt-0.5 accent-amber shrink-0"
                          checked={checked.has(f.key)} onChange={() => toggleKey(f.key)} />
                        <span className="min-w-0 break-words"><span className="text-ink-400">{f.label}：</span>{f.value.slice(0, 120)}</span>
                      </label>
                    ))}
                  </div>
                </section>
              )}

              <label className={LABEL_CLS}>
                场景（当前剧情 / 画面描述）
                <textarea rows={2} value={scene} onChange={e => { setScene(e.target.value); setPromptOverride(null) }}
                  placeholder="如：雨夜的青石长街，主角撑着油纸伞回头" className={INPUT_CLS} />
              </label>
              <label className={LABEL_CLS}>
                风格（画风 / 质感 / 构图）
                <textarea rows={2} value={style} onChange={e => { setStyle(e.target.value); setPromptOverride(null) }}
                  placeholder="如：水墨淡彩，留白构图，柔和轮廓光，竖版" className={INPUT_CLS} />
              </label>
              <label className={LABEL_CLS}>
                负面提示词（留空用默认）
                <textarea rows={2} value={finalNegative} onChange={e => setNegativeOverride(e.target.value)}
                  placeholder={compiled.negative} className={INPUT_CLS} />
              </label>

              <div className="grid grid-cols-2 gap-2 items-end">
                <label className={LABEL_CLS}>
                  种子（留空随机）
                  <input value={seedText} onChange={e => setSeedText(e.target.value.replace(/[^\d]/g, ''))}
                    inputMode="numeric" placeholder="如 123456" className={INPUT_CLS} />
                </label>
                <div className="text-10 text-ink-500 pb-1">生成尺寸：{spec.genW}×{spec.genH}</div>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <label className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border border-ink-700 bg-ink-850/60 text-11 text-ink-300 hover:text-amber hover:border-amber/40 cursor-pointer">
                  <ImagePlus size={11} /> {refImage ? '更换参考图' : '参考图（可选）'}
                  <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden"
                    onChange={e => { void pickReference(e.target.files?.[0]); e.currentTarget.value = '' }} />
                </label>
                {seed.currentImage && /^data:image\//i.test(seed.currentImage) && (
                  <Button variant="secondary" size="xs" onClick={() => setRefImage({ dataUrl: seed.currentImage!, name: 'current-slot.png' })}>
                    用当前图作参考
                  </Button>
                )}
                {refImage && (
                  <div className="flex items-center gap-2 rounded-lg border border-ink-700 bg-ink-850/70 px-2 py-1 min-w-0">
                    <SafeImage src={refImage.dataUrl} alt="参考图预览" retry={false} className="h-9 w-9 rounded object-cover border border-ink-700 shrink-0" />
                    <span className="text-10 text-ink-300 truncate max-w-[9rem]" title={refImage.name}>{refImage.name}</span>
                    <Button variant="bare" size="xs" className="text-ink-400 hover:text-danger shrink-0" onClick={() => setRefImage(null)}>移除</Button>
                  </div>
                )}
              </div>
              <p className="text-10 text-ink-600 leading-relaxed">
                一致性取决于后端与工作流：参考图需在 ComfyUI 工作流里配置 LoadImage 节点 id，SD WebUI 需在 alwayson_scripts 里配置 ControlNet / IP-Adapter；固定种子 + 参考图是可复现构图的基本做法。
              </p>
            </div>

            {/* 右：提示词预览 + 候选 */}
            <div className="space-y-3 min-w-0">
              <section>
                <div className="text-11 text-ink-300 mb-1.5 flex items-center gap-2">
                  <span className="font-medium">最终提示词（{backendLabel(backendKind)} 语法）</span>
                  <button type="button" className="text-10 text-ink-500 hover:text-amber inline-flex items-center gap-1"
                    onClick={() => void copyText(finalPositive, '已复制最终提示词')}><Copy size={10} /> 复制</button>
                  {promptOverride !== null && (
                    <button type="button" className="text-10 text-ink-500 hover:text-amber inline-flex items-center gap-1"
                      onClick={() => setPromptOverride(null)}><RefreshCw size={10} /> 重编译</button>
                  )}
                </div>
                <textarea rows={5} value={finalPositive} onChange={e => setPromptOverride(e.target.value)}
                  aria-label="最终提示词" className={INPUT_CLS} placeholder="勾选身份字段或填写场景 / 风格后会自动生成；也可以直接手改" />
                {compiled.warnings.map(w => (
                  <p key={w} className="mt-1 text-10 text-amber flex items-start gap-1"><AlertCircle size={10} className="mt-0.5 shrink-0" />{w}</p>
                ))}
              </section>

              <section>
                <div className="text-11 text-ink-300 mb-1.5 flex items-center gap-2">
                  <span className="font-medium">本次候选</span>
                  {session.candidates.length > 0 && <span className="text-10 text-ink-500">{session.candidates.length} 张 · 点图可放大预览，点「应用」才写入</span>}
                </div>
                {session.busy && (
                  <div className="mb-2 flex items-center gap-2 rounded-lg border border-amber/30 bg-amber/5 px-3 py-2 text-11 text-amber">
                    <Loader2 size={13} className="animate-spin shrink-0" />
                    <span className="truncate">{session.progress || '正在生成候选图…'}</span>
                  </div>
                )}
                {session.candidates.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-ink-700 px-3 py-5 text-center text-11 text-ink-500">
                    还没有候选 —— 点左下「生成」后会出现在这里
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    {session.candidates.map(cand => (
                      <div key={cand.id} className="rounded-lg border border-ink-700 bg-ink-850/60 overflow-hidden">
                        <button
                          type="button"
                          onClick={() => setPreviewCand(cand)}
                          title="点击放大预览大图"
                          aria-label="放大预览候选图"
                          className="group relative aspect-square w-full bg-ink-950 flex items-center justify-center overflow-hidden cursor-zoom-in"
                        >
                          <SafeImage src={cand.dataUrl} alt="生成候选" retry={false} className="w-full h-full object-contain transition-transform duration-200 group-hover:scale-[1.02]" />
                          <span className="absolute right-1.5 bottom-1.5 rounded bg-ink-950/80 border border-ink-700/80 p-1 text-ink-300 opacity-0 group-hover:opacity-100 transition-opacity">
                            <Maximize2 size={10} />
                          </span>
                        </button>
                        <div className="p-2 space-y-1">
                          <div className="text-10 text-ink-500 truncate" title={cand.prompt}>
                            {backendLabel(cand.backend)}{cand.model ? ` · ${cand.model}` : ''}{cand.seed ? ` · seed ${cand.seed}` : ''} · {Math.round(cand.bytes / 1024)}KB
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Button variant="primary" size="xs" disabled={!!applyingId} onClick={() => void onApply(cand)}>
                              {applyingId === cand.id ? <Loader2 size={10} className="animate-spin" /> : <Check size={10} />} 应用到「{seed.targetLabel}」
                            </Button>
                            <Button variant="icon-muted" size="xs" disabled={session.busy} onClick={() => dismissCandidate(cand.id)} title="丢弃这张候选" aria-label="丢弃这张候选">
                              <Trash2 size={10} />
                            </Button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {history.length > 0 && (
                <section>
                  <div className="text-11 text-ink-300 mb-1.5 flex items-center gap-1.5">
                    <History size={11} />
                    <span>最近生成记录（只记元数据）</span>
                    <button type="button" className="ml-auto text-10 text-ink-500 hover:text-danger"
                      onClick={() => { clearIllustrationHistory(); setHistory([]) }}>清空</button>
                  </div>
                  <ul className="rounded-lg border border-ink-700 bg-ink-850/40 divide-y divide-ink-700/50 max-h-36 overflow-y-auto">
                    {history.slice(0, 8).map((h, i) => (
                      <li key={`${h.at}-${i}`} className="px-2.5 py-1.5 text-10 text-ink-500 flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate" title={h.prompt}>
                          {formatTime(h.at)} · {backendLabel(h.backend)}{h.model ? ` · ${h.model}` : ''}{h.seed ? ` · seed ${h.seed}` : ''} · {h.width}×{h.height} · {h.prompt}
                        </span>
                        <button
                          type="button"
                          className="shrink-0 text-10 text-amber hover:underline"
                          title="将这条历史的提示词与种子填入当前表单"
                          onClick={() => {
                            setPromptOverride(h.prompt)
                            setNegativeOverride(h.negativePrompt || null)
                            setSeedText(h.seed ? String(h.seed) : '')
                            showToast('已回填该条历史的提示词与种子', 'info')
                          }}
                        >
                          填入
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          </div>
        </div>

        {/* 底栏：隐私提示 + 生成 / 取消 */}
        <footer className="shrink-0 px-4 py-3 border-t border-ink-700 flex flex-wrap items-center gap-2">
          <span className="text-10 text-ink-500 min-w-0 flex-1">
            {readyInfo.ok ? sendTargetNotice(config, backendKind) : '先在「模型设置 → 插图生成」配置并选择当前后端。'}
          </span>
          {session.busy ? (
            <>
              <span className="text-11 text-ink-300 inline-flex items-center gap-1"><Loader2 size={12} className="animate-spin" />{session.progress || '生成中…'}</span>
              <Button variant="secondary" size="sm" onClick={() => cancelStudioGeneration()}>取消本轮</Button>
            </>
          ) : (
            <Button variant="primary" size="sm" onClick={() => void onGenerate()} disabled={!readyInfo.ok}
              title={readyInfo.ok ? '按当前最终提示词生成候选' : readyInfo.reason}>
              <Sparkles size={12} /> 生成
            </Button>
          )}
          {session.error && (
            <p role="alert" className="w-full text-11 text-danger flex items-start gap-1"><AlertCircle size={11} className="mt-0.5 shrink-0" />{session.error}</p>
          )}
          {!session.busy && readyInfo.ok && config.mode === 'cloud' && (
            <p className="w-full text-10 text-ink-600">云端模式：点击「生成」即表示同意把上面的提示词{refImage ? '与参考图' : ''}发送到上面显示的服务地址。</p>
          )}
        </footer>
      </aside>
      {previewCand && (
        <div
          className="fixed inset-0 flex items-center justify-center bg-ink-950/85 backdrop-blur-sm p-4"
          style={{ zIndex: Z.modal + 10 }}
          role="dialog"
          aria-modal="true"
          aria-label="候选图大图预览"
          onClick={() => setPreviewCand(null)}
        >
          <div
            className="relative max-w-[760px] w-full max-h-full flex flex-col rounded-xl border border-ink-700 bg-ink-900 p-3 shadow-2xl gap-2.5"
            onClick={e => e.stopPropagation()}
          >
            <div className="shrink-0 flex items-center gap-2 text-11 text-ink-300">
              <span className="font-medium truncate flex-1">
                {backendLabel(previewCand.backend)}{previewCand.model ? ` · ${previewCand.model}` : ''}{previewCand.seed ? ` · seed ${previewCand.seed}` : ''} · {Math.round(previewCand.bytes / 1024)}KB
              </span>
              <Button variant="primary" size="xs" disabled={!!applyingId}
                onClick={() => { void onApply(previewCand); setPreviewCand(null) }}>
                <Check size={11} /> 应用到「{seed.targetLabel}」
              </Button>
              <Button variant="icon-muted" size="xs" onClick={() => setPreviewCand(null)} aria-label="关闭大图预览">
                <X size={13} />
              </Button>
            </div>
            <div className="flex-1 min-h-0 bg-ink-950 rounded-lg border border-ink-700 flex items-center justify-center overflow-hidden">
              <SafeImage src={previewCand.dataUrl} alt="候选图放大预览" retry={false} className="max-h-full max-w-full w-auto object-contain" />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
