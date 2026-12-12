import { useState } from 'react'
import {
  SELECT_MENU_CLS,
  SELECT_TRIGGER_CLS,
  selectMenuStyle,
  useSelectPopup,
} from '@/components/common/useDropdownReposition'
import { createPortal } from 'react-dom'
import type { CalendarDef } from '@/lib/types'
import { Check, ChevronDown } from 'lucide-react'
import { Z } from '@/lib/app/zLayer'
import { Button } from '@/components/common/Button'
import { EmptyState } from '@/components/common/EmptyState'

interface Props {
  /** 当前选中的历法名称 */
  value: string
  onChange: (name: string) => void
  /** 项目级历法配置列表 */
  calendars: CalendarDef[]
}

/**
 * 历法下拉：**只选不建**（2.7.2 起）。
 * 历法的「新增 / 改名 / 删除 / 改数值」全部收进页头「历法规则」弹窗（`CalendarRuleModal`）。
 */
export default function CalendarSelect({ value, onChange, calendars }: Props) {
  const [open, setOpen] = useState(false)
  const { wrapRef, btnRef, dropRef, pos, portalHost } = useSelectPopup(
    open,
    () => setOpen(false),
    { estH: null, flipBelow: 240, clampRight: 220 },
  )

  const choose = (name: string) => { onChange(name); setOpen(false) }

  return (
    <div ref={wrapRef} className="relative inline-block w-full min-w-[90px]">
      <Button variant="bare"
        ref={btnRef}
        data-touch-control="1"
        aria-expanded={open}
        type="button"
        onClick={() => setOpen(o => !o)}
        className={SELECT_TRIGGER_CLS}
      >
        <span className={value ? 'text-ink-100' : 'text-ink-500'}>{value || '—'}</span>
        <ChevronDown size={11} className="text-ink-500 shrink-0" />
      </Button>
      {open && pos && createPortal(
        <div
          ref={dropRef}
          style={selectMenuStyle(pos, Z.dropdownNested, false)}
          className={`${SELECT_MENU_CLS} max-h-72`}
          data-touch-menu="1"
        >
          {calendars.length === 0 && (
            <EmptyState text="暂无历法，请到页头「历法规则」里添加" />
          )}
          {calendars.map(cal => {
            const selected = value === cal.name
            return (
              <Button
                key={cal.name}
                variant="bare"
                type="button"
                onClick={() => choose(cal.name)}
                className={`w-full text-left !justify-start px-2.5 py-1 text-12 flex items-center gap-1.5 min-w-0 hover:bg-ink-700 ${selected ? 'text-amber' : 'text-ink-200'}`}
              >
                {selected ? <Check size={10} className="shrink-0" /> : <span className="w-10px shrink-0" />}
                <span className="truncate flex-1">{cal.name}</span>
                <span className="text-10 text-ink-500 shrink-0">({cal.value})</span>
              </Button>
            )
          })}
          <div className="mt-1 px-2.5 pt-1.5 pb-0.5 text-10 text-ink-500 border-t border-ink-700 leading-relaxed">
            新增 / 改名 / 删除历法 → 页头「历法规则」
          </div>
        </div>,
        portalHost(),
      )}
    </div>
  )
}
