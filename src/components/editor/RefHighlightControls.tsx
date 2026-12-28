// ============ 本章引用 · 高亮排除词 / 大小写敏感 / 分类与自定义色标控制条 · 4.1.6 (M2/M3) ============
import { useEffect, useState } from 'react'
import * as db from '@/lib/db'
import { Button } from '@/components/common/Button'
import { REF_COLOR_PALETTE } from '@/lib/editor/decorations'
import { usePersistedBool, usePersistedEnum } from '@/lib/settings/uiPrefs'
import { REF_HIGHLIGHT_PREFS_EVENT, type RefColorMode } from '@/components/editor/useNovelEditorHighlight'
import { EyeOff, Palette, X } from 'lucide-react'

const COLOR_MODES = ['off', 'category'] as const
const COLOR_DOT_BG: Record<string, string> = {
  c1: 'bg-amber-500',
  c2: 'bg-teal-500',
  c3: 'bg-blue-500',
  c4: 'bg-purple-500',
  c5: 'bg-rose-500',
  c6: 'bg-lime-500',
  c7: 'bg-slate-500',
  c8: 'bg-orange-600',
}

export function useRefHighlightControls(projectId: string) {
  const [caseSensitive, setCaseSensitive] = usePersistedBool('editor-ref-case-sensitive', false)
  const [colorMode, setColorMode] = usePersistedEnum<RefColorMode>('editor-ref-color-mode', COLOR_MODES, 'off')
  const [ignoreList, setIgnoreList] = useState<string[]>([])
  const [customColors, setCustomColors] = useState<Record<string, string>>({})

  useEffect(() => {
    let alive = true
    void Promise.all([
      db.getSettingFor<string[]>(projectId, 'refHighlightIgnoreList', []).catch(() => [] as string[]),
      db.getSettingFor<Record<string, string>>(projectId, 'refHighlightColors', {}).catch(() => ({} as Record<string, string>)),
    ]).then(([ig, colors]) => {
      if (!alive) return
      setIgnoreList(Array.isArray(ig) ? ig.filter(x => typeof x === 'string') : [])
      setCustomColors(colors && typeof colors === 'object' && !Array.isArray(colors) ? colors : {})
    })
    return () => { alive = false }
  }, [projectId])

  const emit = () => window.dispatchEvent(new Event(REF_HIGHLIGHT_PREFS_EVENT))

  const addIgnore = async (word: string) => {
    const t = word.trim()
    if (!t || ignoreList.includes(t)) return
    const next = [...ignoreList, t]
    setIgnoreList(next)
    await db.setSettingFor(projectId, 'refHighlightIgnoreList', next)
    emit()
  }

  const removeIgnore = async (word: string) => {
    const next = ignoreList.filter(w => w !== word)
    setIgnoreList(next)
    await db.setSettingFor(projectId, 'refHighlightIgnoreList', next)
    emit()
  }

  const setColorForName = async (name: string, colorId: string | null) => {
    const next = { ...customColors }
    if (!colorId) delete next[name]
    else next[name] = colorId
    setCustomColors(next)
    await db.setSettingFor(projectId, 'refHighlightColors', next)
    emit()
  }

  return { caseSensitive, setCaseSensitive, colorMode, setColorMode, ignoreList, customColors, addIgnore, removeIgnore, setColorForName }
}

export function RefHighlightControlsBar({
  caseSensitive, onToggleCase, colorMode, onToggleColorMode, ignoreList, onRemoveIgnore,
}: {
  caseSensitive: boolean
  onToggleCase: () => void
  colorMode: RefColorMode
  onToggleColorMode: () => void
  ignoreList: string[]
  onRemoveIgnore: (word: string) => void
}) {
  const [showIgnore, setShowIgnore] = useState(false)
  return (
    <div className="px-2 pb-2 mb-1 border-b border-ink-700/60 space-y-1.5">
      <div className="flex flex-wrap items-center gap-1">
        <Button variant="toggle" size="xs" selected={caseSensitive} onClick={onToggleCase}
          title="开启后对英文/缩写区分大小写（中文不受影响）">
          Aa 大小写
        </Button>
        <Button variant="toggle" size="xs" selected={colorMode === 'category'} onClick={onToggleColorMode}
          title="按角色/地点/势力/道具分类给正文引用高亮着色（纯黑白主题自动回退单色）">
          <Palette size={10} /> 分类色标
        </Button>
        {ignoreList.length > 0 && (
          <Button variant="toggle" size="xs" selected={showIgnore} onClick={() => setShowIgnore(v => !v)}
            title="管理已忽略高亮的排除词">
            <EyeOff size={10} /> 已忽略 {ignoreList.length}
          </Button>
        )}
      </div>
      {showIgnore && ignoreList.length > 0 && (
        <div className="flex flex-wrap gap-1 pt-0.5">
          {ignoreList.map(w => (
            <span key={w} className="inline-flex items-center gap-0.5 rounded bg-ink-800 border border-ink-700 px-1.5 py-0.5 text-10 text-ink-300">
              {w}
              <button type="button" onClick={() => onRemoveIgnore(w)} className="text-ink-500 hover:text-amber" aria-label={`恢复「${w}」高亮`}>
                <X size={10} />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

export function RefItemColorAndIgnore({
  name, currentColor, onSetColor, onIgnore,
}: {
  name: string
  currentColor?: string
  onSetColor: (colorId: string | null) => void
  onIgnore: () => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <div className="relative flex items-center gap-0.5 shrink-0" onClick={e => e.stopPropagation()}>
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        className="p-0.5 rounded text-ink-500 hover:text-amber"
        title="自定义高亮色"
        aria-label={`自定义「${name}」高亮色`}
      >
        {currentColor
          ? <span className={`block w-2.5 h-2.5 rounded-full ${COLOR_DOT_BG[currentColor] ?? 'bg-amber'}`} />
          : <Palette size={11} />}
      </button>
      <button
        type="button"
        onClick={onIgnore}
        className="p-0.5 rounded text-ink-500 hover:text-amber"
        title="忽略此词的高亮与引用命中"
        aria-label={`忽略「${name}」`}
      >
        <EyeOff size={11} />
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-1 z-20 flex items-center gap-1 rounded-lg border border-ink-700 bg-ink-850 p-1.5 shadow-xl">
          {REF_COLOR_PALETTE.map(c => (
            <button
              key={c.id}
              type="button"
              onClick={() => { onSetColor(currentColor === c.id ? null : c.id); setOpen(false) }}
              className={`w-3.5 h-3.5 rounded-full ${COLOR_DOT_BG[c.id]} ${currentColor === c.id ? 'ring-2 ring-ink-100' : ''}`}
              title={currentColor === c.id ? `取消「${c.label}」` : c.label}
              aria-label={c.label}
            />
          ))}
        </div>
      )}
    </div>
  )
}
