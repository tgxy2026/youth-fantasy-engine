// ============ 素材资料 → 语料库（4.1.1 · 从模型设置迁入独立分段）============
//
// 入口：素材资料页顶部三段按钮之三（内置参考 / 我的资料 / 语料库）。
// 设置与工作区在同一页：概览与开关 / 目录 / 预算 / 仅本地 → 下方直接嵌入卡片、整理、审核。
// 🔴 仅 Electron 桌面版可用：网页 / 便携版没有主进程桥，显示如实说明，不读写任何素材。
import { useCallback, useEffect, useState } from 'react'
import { ArrowRight, BookOpen, Feather, FolderOpen, RefreshCw } from 'lucide-react'
import { Button } from '@/components/common/Button'
import HelpPopover from '@/components/common/HelpPopover'
import NumberField from '@/components/common/NumberField'
import { showToast } from '@/components/dialogs/dialogs'
import ProseLibraryDialog from '@/components/prose/ProseLibraryDialog'
import { hasProseLibraryBridge, proseApi, type ProseStatus } from '@/lib/prose/bridge'
import { getProseSettings, saveProseSettings, PROSE_LIMITS, PROSE_DEFAULTS, type ProseSettings } from '@/lib/prose/settings'
import { listLocalModelOptions, type LocalModelOption } from '@/lib/prose/extract'

const HELP_TEXT = `把你自己收藏的描写素材卡（场景 / 人物 / 心理 / 对话 / 动作 / 转场 / 句式）放进来，写作时按动作参考 —— 只借鉴手法与节奏，不照抄原句、不带入素材里的设定。

· 入口：「素材资料 → 语料库」——与「内置参考」「我的资料」并列的第三段，全局共用一份，仅 Electron 桌面版可用。
· 总开关默认关：不打开就不会出现在任何写作提示词里。
· 素材只保存在你选的本地目录（如 D:\\yfe-prose-materials），不进仓库、作品数据、导出包与云同步；换电脑要自己把文件夹带过去再重新选目录。
· 卡片来源三种：自写 / 摘录（附书名与作者）/ 本地模型辅助。整理时只用本机模型摘原句 + 标注，不改写原文；校验通过的候选也要你人工「通过」才入库。
· 接入范围：「润色 / 扩写 / 改写」整章改写、颉文姬选区改稿与 AI 伴写（1 张 / 120 字）。「仅本地模型使用」勾上时（默认），云端 API 与 ACP 调用不会读到素材卡。

本页下方直接显示：卡片（搜索 / 类型与状态筛选 / 正文预览 / 编辑 / 启停 / 删除到回收目录）· 整理（AI 摘候选）· 审核（逐张通过 / 修改 / 弃用）。`

export default function ProseLibraryPanel() {
  const available = hasProseLibraryBridge()
  const [settings, setSettings] = useState<ProseSettings | null>(null)
  const [status, setStatus] = useState<ProseStatus | null>(null)
  const [localModels, setLocalModels] = useState<LocalModelOption[]>([])
  const [draftCards, setDraftCards] = useState(PROSE_DEFAULTS.maxCards)
  const [draftChars, setDraftChars] = useState(PROSE_DEFAULTS.maxChars)
  const [busy, setBusy] = useState(false)
  const [seq, setSeq] = useState(0)

  const refresh = useCallback(async () => {
    const s = await getProseSettings()
    setSettings(s)
    setDraftCards(s.maxCards)
    setDraftChars(s.maxChars)
    if (s.dir) setStatus(await proseApi.status(s.dir))
    else setStatus(null)
  }, [])

  useEffect(() => { if (available) void refresh() }, [available, refresh, seq])

  useEffect(() => {
    if (!available) return
    let cancelled = false
    void import('@/lib/ai').then(m => m.loadProviders()).then(ps => {
      if (!cancelled) setLocalModels(listLocalModelOptions(ps))
    }).catch(() => {})
    return () => { cancelled = true }
  }, [available, seq])

  if (!available) {
    return (
      <section data-guide="material-prose-unavailable" className="rounded-lg border border-ink-700 bg-ink-800/40 p-5 text-12 text-ink-300 leading-relaxed">
        <div className="flex items-center gap-2 text-13 font-semibold text-ink-100">
          <Feather size={14} className="text-amber" /> 语料库（仅 Electron 桌面版）
        </div>
        <p className="mt-2 text-ink-400">
          个人描写语料库需要读写引擎外的本地目录并使用本地模型整理，只在 Electron 桌面版提供。
          当前是网页版 / 便携版：这里不会读取或写入任何语料文件，也不会把语料带进作品数据或导出包。
        </p>
      </section>
    )
  }

  const bump = () => setSeq(n => n + 1)

  const toggleEnabled = async (v: boolean) => {
    if (v) {
      if (!settings?.dir) { showToast('请先选择语料库目录，再开启语料库', 'info'); return }
      const st = await proseApi.status(settings.dir)
      if (!st.ok || st.exists === false) {
        showToast(st.error || '语料库目录不存在或未连接，请重新选择目录后再开启', 'error')
        return
      }
    }
    const next = await saveProseSettings({ enabled: v })
    setSettings(next)
    showToast(v ? '语料库已开启：写作时会按动作参考已启用的卡片' : '语料库已关闭：写作提示词不再带入任何卡片', 'success')
  }

  const chooseDir = async () => {
    setBusy(true)
    try {
      const r = await proseApi.chooseDir()
      if (r.cancelled) return
      if (!r.ok || !r.dir) { showToast(r.error || '选择目录失败', 'error'); return }
      const next = await saveProseSettings({ dir: r.dir })
      setSettings(next)
      setStatus(r.status || await proseApi.status(r.dir))
      showToast(`语料库目录已设为 ${r.dir}`, 'success')
    } finally { setBusy(false) }
  }

  const toggleLocalOnly = async (v: boolean) => {
    const next = await saveProseSettings({ localOnly: v })
    setSettings(next)
  }

  const saveBudget = async () => {
    setBusy(true)
    try {
      const next = await saveProseSettings({ maxCards: draftCards, maxChars: draftChars })
      setSettings(next); setDraftCards(next.maxCards); setDraftChars(next.maxChars)
      showToast(`已保存：每轮最多 ${next.maxCards} 张 / ${next.maxChars} 字`, 'success')
    } finally { setBusy(false) }
  }

  const reindex = async () => {
    if (!settings?.dir) return
    setBusy(true)
    try {
      const r = await proseApi.reindex(settings.dir)
      if (!r.ok) { showToast(r.error || '重建索引失败', 'error'); return }
      showToast(`索引已重建：${r.count ?? 0} 张卡片`, 'success')
      bump()
    } finally { setBusy(false) }
  }

  const dirty = !!settings && (draftCards !== settings.maxCards || draftChars !== settings.maxChars)
  const st = status
  const dirReady = !!settings?.dir && !!st && st.ok && st.exists !== false
  const statusLine = !settings?.dir
    ? '（未连接）'
    : !st
      ? '读取中…'
      : !st.ok
        ? `读取失败：${st.error || '未知错误'}`
        : st.exists === false
          ? '目录不存在或未连接'
          : `已连接：${st.cardCount ?? 0} 张卡片（启用 ${st.enabledCount ?? 0}）${st.indexBuiltAt ? ` · 索引 ${new Date(st.indexBuiltAt).toLocaleString()}` : ''}`

  return (
    <section data-guide="material-prose-library" className="space-y-4">
      <div className="rounded-lg border border-ink-700 bg-ink-800/40 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Feather size={14} className="shrink-0 text-amber" />
          <h2 className="text-14 font-semibold text-ink-100">语料库</h2>
          <HelpPopover title="语料库怎么用" width="24rem" size={12}>{HELP_TEXT}</HelpPopover>
          <span className="flex-1" />
          {settings && (
            <label className="flex items-center gap-1.5 text-12 text-ink-300 cursor-pointer select-none">
              <input type="checkbox" className="accent-amber" checked={settings.enabled} onChange={e => void toggleEnabled(e.target.checked)} />
              开启语料库
            </label>
          )}
        </div>

        <p className="mt-1 text-11 text-ink-500 leading-relaxed">
          全局功能 · 数据只存引擎外的本地目录 · 总开关默认关闭 · 仅 Electron 桌面版可用。
        </p>

        {settings && (
          <>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="text-12 text-ink-300">语料库目录</span>
              <code className="rounded bg-ink-900/70 px-2 py-0.5 text-11 text-ink-200 break-all">{settings.dir || '（未连接）'}</code>
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => void chooseDir()}>
                <FolderOpen size={12} /> {settings.dir ? '更换目录' : '选择目录'}
              </Button>
              {settings.dir && (
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => void reindex()}>
                  <RefreshCw size={12} /> 重建索引
                </Button>
              )}
            </div>

            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-11 text-ink-500">
              <span>{statusLine}</span>
              <span>
                {localModels.length > 0
                  ? `可用本地模型 ${localModels.length} 个：${localModels.map(m => m.label).slice(0, 3).join('、')}${localModels.length > 3 ? '…' : ''}`
                  : '未检测到本地模型'}
              </span>
            </div>
            {st?.error && st.ok && <div className="mt-1 text-11 text-amber/90">注意：{st.error}</div>}

            {localModels.length === 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-2 rounded border border-amber/30 bg-amber/10 px-2.5 py-1.5 text-11 text-amber">
                <span>「整理」页需要用本机模型（如 Ollama）摘候选 —— 请先配置一个本地模型。</span>
                <Button variant="secondary" size="xs"
                  onClick={() => window.dispatchEvent(new CustomEvent('yfe:navigate', { detail: { tabId: 'model-settings' } }))}>
                  去模型设置 <ArrowRight size={11} />
                </Button>
              </div>
            )}

            <div className="mt-3 flex flex-wrap items-end gap-3">
              <label className="text-12 text-ink-300">每轮最多卡数
                <NumberField value={draftCards} ariaLabel="每轮最多带入卡数"
                  min={PROSE_LIMITS.maxCardsMin} max={PROSE_LIMITS.maxCardsMax} step={1}
                  onChange={v => setDraftCards(v ?? settings.maxCards)}
                  className="ml-1 w-16 rounded bg-ink-900 border border-ink-700 px-2 py-1 text-12 text-ink-100 outline-none focus:border-amber/50" />
                <span className="ml-1 text-11 text-ink-500">张（{PROSE_LIMITS.maxCardsMin}–{PROSE_LIMITS.maxCardsMax}）</span>
              </label>
              <label className="text-12 text-ink-300">字数上限
                <NumberField value={draftChars} ariaLabel="每轮带入语料字数上限"
                  min={PROSE_LIMITS.maxCharsMin} max={PROSE_LIMITS.maxCharsMax} step={20}
                  onChange={v => setDraftChars(v ?? settings.maxChars)}
                  className="ml-1 w-20 rounded bg-ink-900 border border-ink-700 px-2 py-1 text-12 text-ink-100 outline-none focus:border-amber/50" />
                <span className="ml-1 text-11 text-ink-500">字（{PROSE_LIMITS.maxCharsMin}–{PROSE_LIMITS.maxCharsMax}）</span>
              </label>
              <Button variant="secondary" size="sm" disabled={!dirty || busy} onClick={() => void saveBudget()}>保存预算</Button>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5 text-12 text-ink-300 cursor-pointer select-none">
                <input type="checkbox" className="accent-amber" checked={settings.localOnly} onChange={e => void toggleLocalOnly(e.target.checked)} />
                仅本地模型使用（云端 API 与 ACP 调用不读取语料）
              </label>
            </div>

            <div className="mt-3 border-t border-ink-700/70 pt-2 text-10 text-ink-500 leading-relaxed">
              接入动作：「润色 / 扩写 / 改写」整章改写、颉文姬选区改稿与 AI 伴写（1 张 / 120 字）。召回失败 / 超时（250ms）或连续失败熔断 30s 时，本次写作照常进行、只是不带语料。
              卡片数据只在你选的目录里：不进仓库、不进作品数据、不进 .yfe 导出、不走云同步；清除缓存或换电脑前请自行备份该文件夹。
            </div>
          </>
        )}
      </div>

      {!settings?.dir && (
        <div className="rounded-lg border border-ink-700 bg-ink-800/40 px-4 py-6 text-12 text-ink-500 text-center leading-relaxed">
          还没有连接语料库目录 —— 先点上方「选择目录」挑一个引擎外的本地文件夹（如 D:\yfe-prose-materials）。
          <br />连接后这里会直接显示语料库的卡片内容，可搜索、按类型与状态筛选、展开正文预览，并原地整理与审核入库。
        </div>
      )}
      {settings?.dir && !dirReady && (
        <div className="rounded-lg border border-amber/40 bg-amber/5 px-4 py-4 text-12 text-amber leading-relaxed">
          语料库目录暂不可用：{statusLine}。请确认目录还在（移动盘已连接）后点「重建索引」，或重新「更换目录」。读取失败不会当成空库处理。
        </div>
      )}
      {dirReady && settings && (
        <ProseLibraryDialog
          open
          inline
          onClose={() => {}}
          dir={settings.dir}
          settings={settings}
          onChanged={bump}
        />
      )}

      {settings && !settings.enabled && (
        <div className="flex items-center gap-1.5 text-11 text-ink-500">
          <BookOpen size={12} />
          语料库当前关闭：下面仍可正常浏览、整理与编辑卡片；开启后才会在写作时按动作召回。
        </div>
      )}
    </section>
  )
}
