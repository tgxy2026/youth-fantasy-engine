/**
 * `@` / `[[` 实体补全浮层（3.9.0 · Stage 3B / C2）。
 *
 * 纯展示 + 鼠标选择；键盘（↑↓ / Enter / Tab / Esc）统一由正文的 useEditorMention 处理，
 * 因此这里不挂 onKeyDown —— IME 守卫只有一处，不会出现两套按键语义互相打架。
 */
import { Z } from '@/lib/app/zLayer'
import type { MentionName } from '@/lib/editor/mentionCore'
import type { MentionPopupState } from '@/components/editor/useEditorMention'

interface Props {
  view: MentionPopupState
  onPick: (item: MentionName) => void
  onHover: (index: number) => void
}

export function EditorMentionPopup({ view, onPick, onHover }: Props) {
  return (
    <div
      role="listbox"
      aria-label={view.trigger === '[[' ? '[[ 实体补全' : '@ 实体补全'}
      onMouseDown={event => event.preventDefault()}
      className="absolute w-72 rounded-lg border border-ink-700 bg-ink-900/95 backdrop-blur-sm shadow-xl overflow-hidden"
      style={{ left: `${view.left}px`, top: `${view.top}px`, zIndex: Z.pagePanel }}
    >
      <div className="flex items-center justify-between gap-2 border-b border-ink-700/70 px-2.5 py-1 text-10 text-ink-500">
        <span>{view.trigger === '[[' ? '[[ 实体补全' : '@ 实体补全'}</span>
        <span>↑↓ 选择 · Enter 插入 · Esc 关闭</span>
      </div>
      <ul className="max-h-64 overflow-y-auto py-1">
        {view.items.map((item, index) => (
          <li key={`${item.type}:${item.name}`}>
            <button
              type="button"
              role="option"
              aria-selected={index === view.activeIndex}
              className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors ${index === view.activeIndex ? 'bg-amber/15 text-amber' : 'text-ink-200 hover:bg-ink-800/70'}`}
              onMouseEnter={() => onHover(index)}
              onClick={() => onPick(item)}
            >
              <span className={`shrink-0 rounded px-1 text-10 ${item.type === 'character' ? 'bg-info/15 text-info' : 'bg-success/15 text-success'}`}>
                {item.type === 'character' ? '角色' : '设定'}
              </span>
              <span className="min-w-0 truncate text-13">{item.name}</span>
              {item.aliasOf && <span className="ml-auto min-w-0 truncate text-10 text-ink-500">别称 · {item.aliasOf}</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
