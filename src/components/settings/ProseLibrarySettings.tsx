// ============ 模型设置 → 语料库 设置卡（4.1.1 · Phase 1）============
//
// 全局功能，不占项目页签；仅 Electron 桌面版渲染（网页 / 便携版无主进程桥 → 直接不出现）。
// 设置卡只做四件事：总开关（默认关）｜选语料库目录（引擎外）｜每轮最多卡数 / 字数｜仅本地模型开关；
// 「打开语料库」按钮挂全局管理弹窗（卡片 / 整理 / 审核）。
import { useCallback, useEffect, useState } from 'react'
import { BookOpen, FolderOpen, RefreshCw } from 'lucide-react'
import { Button } from '@/components/common/Button'
import HelpPopover from '@/components/common/HelpPopover'
import NumberField from '@/components/common/NumberField'
import { showToast } from '@/components/dialogs/dialogs'
import ProseLibraryDialog from '@/components/prose/ProseLibraryDialog'
import { hasProseLibraryBridge, proseApi, type ProseStatus } from '@/lib/prose/bridge'
import { getProseSettings, saveProseSettings, PROSE_LIMITS, PROSE_DEFAULTS, type ProseSettings } from '@/lib/prose/settings'

interface Props {
  refreshKey?: number
}

export default function ProseLibrarySettings({ refreshKey = 0 }: Props) {
  const available = hasProseLibraryBridge()
  const [settings, setSettings] = useState<ProseSettings | null>(null)
  const [status, setStatus] = useState<ProseStatus | null>(null)
  const [draftCards, setDraftCards] = useState(PROSE_DEFAULTS.maxCards)
  const [draftChars, setDraftChars] = useState(PROSE_DEFAULTS.maxChars)
  const [busy, setBusy] = useState(false)
  const [seq, setSeq] = useState(0)
  const [dialogOpen, setDialogOpen] = useState(false)

  const refresh = useCallback(async () => {
    const s = await getProseSettings()
    setSettings(s)
    setDraftCards(s.maxCards)
    setDraftChars(s.maxChars)
    if (s.dir) {
      const st = await proseApi.status(s.dir)
      setStatus(st)
    } else {
      setStatus(null)
    }
  }, [])

  useEffect(() => { if (available) void refresh() }, [available, refresh, refreshKey, seq])

  if (!available) return null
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

  return (
    <section data-guide="settings-prose-library" className="rounded-lg border border-ink-700 bg-ink-800/40 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <BookOpen size={14} className="shrink-0 text-amber" />
        <h2 className="text-14 font-semibold text-ink-100">语料库</h2>
        <HelpPopover title="语料库怎么用" width="24rem" size={12}>
          {`把你自己收藏的描写素材卡（场景 / 人物 / 心理 / 对话 / 动作 / 转场 / 句式）放进来，写作时按动作参考 —— 只借鉴手法与节奏，不照抄原句、不带入素材里的设定。

· 总开关默认关：不打开就不会出现在任何写作提示词里。
· 素材只保存在你选的本地目录（如 D:\\yfe-prose-materials），不进作品数据、导出包与云同步；换电脑要自己把文件夹带过去再重新选目录。
· 卡片来源三种：自写 / 摘录（附书名与作者）/ 本地模型辅助。整理时只用本机模型摘原句 + 标注，不改写原文；校验通过的候选也要你人工「通过」才入库。
· 接入范围：「润色 / 扩写 / 改写」整章改写、颉文姬选区改稿与 AI 伴写（1 张 / 120 字）。「仅本地模型使用」勾上时（默认），云端 API 与 ACP 调用不会读到素材卡。

管理弹窗：卡片（浏览 / 编辑 / 启停 / 删除到回收目录）· 整理（出候选）· 审核（逐张通过 / 修改 / 弃用）。`}
        </HelpPopover>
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
            <Button variant="primary" size="sm" disabled={!settings.dir} onClick={() => setDialogOpen(true)}>
              <BookOpen size={12} /> 打开语料库
            </Button>
          </div>

          {st && (
            <div className="mt-1.5 text-11 text-ink-500">
              {st.ok
                ? (st.exists ? `已连接：${st.cardCount ?? 0} 张卡片（启用 ${st.enabledCount ?? 0}）${st.indexBuiltAt ? ` · 索引 ${new Date(st.indexBuiltAt).toLocaleString()}` : ''}` : '目录不存在或未连接')
                : `读取失败：${st.error || '未知错误'}`}
            </div>
          )}
          {st?.error && st.ok && <div className="mt-1 text-11 text-amber/90">注意：{st.error}</div>}

          <div className="mt-3 flex flex-wrap items-end gap-3">
            <label className="text-12 text-ink-300">每轮最多卡数
              <NumberField value={draftCards} ariaLabel="每轮最多带入卡数"
                min={PROSE_LIMITS.maxCardsMin} max={PROSE_LIMITS.maxCardsMax} step={1}
                onChange={v => setDraftCards(v ?? settings.maxCards)}
                className="ml-1 w-16 rounded bg-ink-900 border border-ink-700 px-2 py-1 text-12 text-ink-100 outline-none focus:border-amber/50" />
              <span className="ml-1 text-11 text-ink-500">张（{PROSE_LIMITS.maxCardsMin}–{PROSE_LIMITS.maxCardsMax}）</span>
            </label>
            <label className="text-12 text-ink-300">字数上限
              <NumberField value={draftChars} ariaLabel="每轮带入素材字数上限"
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
              仅本地模型使用（云端 API 与 ACP 调用不读取素材）
            </label>
          </div>

          <div className="mt-3 border-t border-ink-700/70 pt-2 text-10 text-ink-500 leading-relaxed">
            接入动作：「润色 / 扩写 / 改写」整章改写、颉文姬选区改稿与 AI 伴写（1 张 / 120 字）。召回失败 / 超时（250ms）或连续失败熔断 30s 时，本次写作照常进行、只是不带素材。
            卡片数据只在你选的目录里：不进仓库、不进作品数据、不进 .yfe 导出、不走云同步；清除缓存或换电脑前请自行备份该文件夹。
          </div>
        </>
      )}

      {settings && (
        <ProseLibraryDialog
          open={dialogOpen}
          onClose={() => { setDialogOpen(false); bump() }}
          dir={settings.dir}
          settings={settings}
          onChanged={bump}
        />
      )}
    </section>
  )
}