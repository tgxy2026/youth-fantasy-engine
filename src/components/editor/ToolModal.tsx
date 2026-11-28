import type { ReactNode } from 'react'
import { Modal as BaseModal } from '@/components/dialogs/Modal'

// ============ 通用外壳（转发到统一 Modal，保留原 API：title / icon / onClose / children / wide）============
export function ToolModal({ title, icon, onClose, children, wide, help }: {
  title: string; icon: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean
  /** C-9 · 2.6.0：问号提示——传了就渲染在标题行紧跟功能名（红线：问号必须紧跟功能名，不得被 flex-1 描述挤到行尾） */
  help?: ReactNode
}) {
  return (
    <BaseModal open onClose={onClose} icon={icon} width={wide ? 768 : 560} title={title}
      titleSlot={help ? (
        <span className="flex items-center gap-1.5 min-w-0">
          <h3 className="text-14 font-semibold text-ink-50 truncate">{title}</h3>
          {help}
        </span>
      ) : undefined}
    >
      {children}
    </BaseModal>
  )
}
