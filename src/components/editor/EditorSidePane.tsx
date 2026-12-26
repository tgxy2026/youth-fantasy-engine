import { forwardRef, type ReactNode } from 'react'
import { Z } from '@/lib/app/zLayer'
import { foldZoomLength } from '@/lib/settings/theme'

interface Props {
  ariaLabel: string
  docked: boolean
  children: ReactNode
}

/** 正文编辑区右侧停靠面板共享外壳（统一缩放折算定位与层级） */
export const EditorSidePane = forwardRef<HTMLElement, Props>(function EditorSidePane(
  { ariaLabel, docked, children },
  ref,
) {
  return (
    <section
      ref={ref}
      aria-label={ariaLabel}
      data-editor-side-pane=""
      data-docked={docked ? '1' : '0'}
      className="fixed right-3 top-[5.75rem] bottom-10 w-96 max-w-[calc(100%-1.5rem)] yfe-surface-4-soft border border-ink-700 rounded-xl shadow-2xl flex flex-col"
      style={{
        zIndex: Z.pageBase,
        top: foldZoomLength('5.75rem'),
        right: foldZoomLength('0.75rem'),
        bottom: foldZoomLength('2.5rem'),
        width: foldZoomLength('24rem'),
      }}
    >
      {children}
    </section>
  )
})
