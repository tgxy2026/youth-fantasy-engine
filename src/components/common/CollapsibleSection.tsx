import { useId, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { usePersistedBool } from '@/lib/settings/uiPrefs'

interface CollapsibleSectionProps {
  /** 本机持久化偏好键（自动加 yfe-ui: 前缀） */
  prefKey: string
  /** 默认是否展开（默认 false = 折叠） */
  defaultOpen?: boolean
  /** 标题文字 */
  title: ReactNode
  /** 左侧图标（可选） */
  icon?: ReactNode
  /** 标题旁计数/状态徽标（可选） */
  badge?: ReactNode
  /** 标题旁简要说明（可选，收起态也可见） */
  summary?: ReactNode
  /** 标题旁的 HelpPopover 等额外元素（可选） */
  extra?: ReactNode
  /** 外层 data-guide 等属性 */
  dataGuide?: string
  /** 外层附加 className */
  className?: string
  /** 内容区附加 className */
  bodyClassName?: string
  children: ReactNode
}

/**
 * 全站统一默认折叠区块（F-09：统一圆角、边框、标题行高、徽标与箭头节奏）。
 *
 * 使用 `<button type="button" aria-expanded aria-controls>` 语义，
 * 避开 Button 基类 justify-center 死类名陷阱，开合偏好走 uiPrefs 持久化。
 */
export default function CollapsibleSection({
  prefKey,
  defaultOpen = false,
  title,
  icon,
  badge,
  summary,
  extra,
  dataGuide,
  className = '',
  bodyClassName = 'p-4 md:p-5',
  children,
}: CollapsibleSectionProps) {
  const [open, setOpen] = usePersistedBool(prefKey, defaultOpen)
  const headingId = useId()
  const panelId = `${headingId}-panel`

  return (
    <section
      data-ui-panel
      data-guide={dataGuide}
      aria-labelledby={headingId}
      className={`yfe-surface-2 rounded-xl border border-ink-700/75 overflow-hidden ws-surface ${className}`}
    >
      <div className="flex items-center gap-2 bg-ink-800/70 px-4 py-2.5 min-h-11">
        <button
          id={headingId}
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen(v => !v)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left text-13 font-semibold text-ink-100 hover:text-amber transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber rounded-md"
        >
          {icon && <span className="shrink-0 text-amber">{icon}</span>}
          <span className="truncate">{title}</span>
          {badge && <span className="shrink-0">{badge}</span>}
          {summary && <span className="hidden sm:inline min-w-0 truncate text-11 font-normal text-ink-400">{summary}</span>}
          <span className="ml-auto shrink-0 flex items-center gap-1 text-11 font-normal text-ink-400">
            <span>{open ? '收起' : '展开'}</span>
            <ChevronRight size={14} className={`transition-transform duration-150 ${open ? 'rotate-90' : ''}`} aria-hidden />
          </span>
        </button>
        {extra && <div className="shrink-0 flex items-center gap-1">{extra}</div>}
      </div>
      <div id={panelId} hidden={!open} className={open ? `border-t border-ink-700/60 ${bodyClassName}` : ''}>
        {open && children}
      </div>
    </section>
  )
}
