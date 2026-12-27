/**
 * 编辑器 `/` 斜杠命令浮层与随手取名微工具（3.9.2 · Phase C4）。
 */
import { useEffect, useRef, useState } from 'react'
import { Command, Dices, RefreshCw, UserPlus, X } from 'lucide-react'
import * as db from '@/lib/db'
import { uid } from '@/lib/app/id'
import { NAME_GENRE_DATA, type NameCategory, type NameGenre } from '@/data/namePool'
import { generateOfflineNames } from '@/lib/editor/offlineNameGen'
import { Button } from '@/components/common/Button'
import { showToast } from '@/components/dialogs/dialogs'
import { Z } from '@/lib/app/zLayer'
import type { SlashCommandItem, SlashPopupState } from '@/components/editor/useEditorSlashMenu'

interface SlashPopupProps {
  view: SlashPopupState
  onPick: (item: SlashCommandItem) => void
  onHover: (index: number) => void
}

export function EditorSlashMenu({ view, onPick, onHover }: SlashPopupProps) {
  return (
    <div
      role="listbox"
      aria-label="斜杠快捷命令"
      onMouseDown={e => e.preventDefault()}
      className="absolute w-72 rounded-xl border border-ink-600 bg-ink-900/95 backdrop-blur-md shadow-2xl overflow-hidden"
      style={{ left: view.left, top: view.top, zIndex: Z.pagePanelTop }}
    >
      <div className="px-2.5 py-1.5 border-b border-ink-700 flex items-center gap-1.5 text-11 text-ink-400">
        <Command size={11} className="text-amber" />
        <span>快捷命令（↑↓ 选择 · Enter 执行 · Esc 关闭）</span>
      </div>
      <div className="max-h-64 overflow-y-auto p-1">
        {view.items.map((item, idx) => (
          <button
            key={item.id}
            type="button"
            role="option"
            aria-selected={idx === view.activeIndex}
            onMouseEnter={() => onHover(idx)}
            onClick={() => onPick(item)}
            className={`w-full text-left px-2.5 py-1.5 rounded-lg transition-colors flex flex-col ${
              idx === view.activeIndex ? 'bg-amber/15 text-amber' : 'text-ink-200 hover:bg-ink-800'
            }`}
          >
            <span className="text-11 font-medium">{item.label}</span>
            <span className="text-11 text-ink-500">{item.hint}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

interface NameGenProps {
  open: boolean
  existingNames: ReadonlySet<string>
  onInsert: (name: string) => void
  onClose: () => void
}

const CAT_OPTIONS: ReadonlyArray<[NameCategory, string]> = [
  ['person', '人名'],
  ['place', '地名'],
  ['sectOrOrg', '宗门/组织'],
  ['skillOrItem', '功法/道具'],
]

export function OfflineNameGenPopover({ open, existingNames, onInsert, onClose }: NameGenProps) {
  const [genre, setGenre] = useState<NameGenre>('xuanhuan')
  const [category, setCategory] = useState<NameCategory>('person')
  const [names, setNames] = useState<string[]>(() =>
    generateOfflineNames({ genre: 'xuanhuan', category: 'person', existingNames }),
  )
  const prevOpenRef = useRef(open)

  useEffect(() => {
    if (open && !prevOpenRef.current) {
      setNames(generateOfflineNames({ genre, category, existingNames }))
    }
    prevOpenRef.current = open
  }, [open, genre, category, existingNames])

  if (!open) return null

  const reroll = (g = genre, c = category) => {
    setNames(generateOfflineNames({ genre: g, category: c, existingNames }))
  }

  const createNpcCard = async (name: string) => {
    try {
      const projectId = db.getCurrentProjectId()
      await db.saveCardRecord({
        id: uid(),
        projectId,
        tabId: 'char-npc',
        name,
        order: Date.now(),
        data: { '一、基础信息::角色定位': '路人/配角（编辑器快捷建卡）' },
        createdAt: Date.now(),
      })
      onInsert(name)
      showToast(`已插入「${name}」并建为配角/NPC 卡`, 'success')
      onClose()
    } catch {
      showToast('创建 NPC 卡失败，已跳过建卡', 'error')
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-label="随手取名"
      onMouseDown={e => e.stopPropagation()}
      onKeyDown={e => { if (e.nativeEvent.isComposing) return; if (e.key === 'Escape') { e.preventDefault(); onClose() } }}
      className="absolute right-4 bottom-12 w-80 max-w-[calc(100%-2rem)] rounded-xl border border-ink-600 bg-ink-900/95 backdrop-blur-md shadow-2xl p-3 space-y-2.5 text-11"
      style={{ zIndex: Z.pageTip }}
    >
      <div className="flex items-center gap-2">
        <Dices size={14} className="text-amber" />
        <span className="font-semibold text-12 text-ink-100 flex-1">随手取名（离线即时 · 自动避重）</span>
        <Button variant="icon-muted" onClick={onClose} className="p-0.5" title="关闭（Esc）" aria-label="关闭随手取名">
          <X size={14} />
        </Button>
      </div>

      <div className="flex gap-1">
        {(Object.keys(NAME_GENRE_DATA) as NameGenre[]).map(g => (
          <button
            key={g}
            type="button"
            onClick={() => { setGenre(g); reroll(g, category) }}
            className={`flex-1 py-1 rounded text-11 border transition-colors ${
              genre === g ? 'border-amber/50 bg-amber/15 text-amber' : 'border-ink-700 text-ink-400 hover:text-ink-200'
            }`}
          >
            {NAME_GENRE_DATA[g].label}
          </button>
        ))}
      </div>

      <div className="flex gap-1">
        {CAT_OPTIONS.map(([c, label]) => (
          <button
            key={c}
            type="button"
            onClick={() => { setCategory(c); reroll(genre, c) }}
            className={`flex-1 py-1 rounded text-11 border transition-colors ${
              category === c ? 'border-ink-500 bg-ink-800 text-ink-100' : 'border-ink-700/70 text-ink-500 hover:text-ink-300'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        {names.map(nm => (
          <div key={nm} className="flex items-center rounded-lg border border-ink-700 bg-ink-950/70 overflow-hidden">
            <button
              type="button"
              onClick={() => { onInsert(nm); onClose() }}
              className="flex-1 px-2 py-1.5 text-left text-11 text-ink-100 hover:bg-ink-800 hover:text-amber truncate"
              title="点击直接插入光标处"
            >
              {nm}
            </button>
            {category === 'person' && (
              <button
                type="button"
                onClick={() => void createNpcCard(nm)}
                className="px-1.5 py-1.5 border-l border-ink-700 text-ink-500 hover:text-amber hover:bg-ink-800"
                title="插入并建为 NPC 角色卡"
              >
                <UserPlus size={11} />
              </button>
            )}
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between pt-1 border-t border-ink-700">
        <span className="text-11 text-ink-500">点击名字上屏；可撤销</span>
        <Button variant="secondary" size="xs" onClick={() => reroll()}>
          <RefreshCw size={10} className="mr-1" /> 换一批
        </Button>
      </div>
    </div>
  )
}
