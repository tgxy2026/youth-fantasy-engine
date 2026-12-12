import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { isOverlayObscured, usePopupLayer } from '@/lib/app/overlayScope'
import { computeDropdownPos, type DropdownPos, type DropdownPosOptions } from '@/lib/app/dropdownPos'

export const SELECT_TRIGGER_CLS =
  'w-full !py-1 text-12 min-w-[90px] bg-transparent text-left flex items-center !justify-between gap-1 border-b border-transparent hover:border-ink-700 px-1.5 rounded'
export const SELECT_MENU_CLS =
  'fixed overflow-y-auto rounded-md yfe-surface-4-soft border border-ink-600 shadow-xl py-1'
export const SELECT_SEARCH_WRAP_CLS =
  'px-2 py-1.5 border-b border-ink-700 bg-ink-900/60 sticky top-0'
export const SELECT_SEARCH_INPUT_CLS = 'w-full !py-0.5 text-12'

export function selectMenuStyle(pos: DropdownPos, zIndex: number, fixWidth = true): CSSProperties {
  return {
    left: pos.left,
    zIndex,
    top: pos.top,
    minWidth: pos.minWidth,
    ...(fixWidth ? { width: pos.minWidth } : {}),
    ...(pos.maxHeight !== undefined ? { maxHeight: pos.maxHeight } : {}),
    transform: pos.flip ? 'translateY(-100%)' : undefined,
  }
}

/**
 * 下拉浮层打开时跟随滚动 / 窗口变化重算位置；关闭时回调 reset 清掉位置。
 */
export function useDropdownReposition(open: boolean, updatePos: () => void, reset: () => void): void {
  const updateRef = useRef(updatePos)
  const resetRef = useRef(reset)
  updateRef.current = updatePos
  resetRef.current = reset

  useEffect(() => {
    if (!open) { resetRef.current(); return }
    updateRef.current()
    const onMove = () => updateRef.current()
    window.addEventListener('scroll', onMove, true)
    window.addEventListener('resize', onMove)
    return () => {
      window.removeEventListener('scroll', onMove, true)
      window.removeEventListener('resize', onMove)
    }
  }, [open])
}

/**
 * Portal 下拉弹窗公共状态与生命周期：缩放定位、滚动重算、Esc 分层栈与外部点击关闭。
 */
export function useSelectPopup(open: boolean, onClose: () => void, posOpts?: DropdownPosOptions) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const dropRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<DropdownPos | null>(null)
  const closeRef = useRef(onClose)
  const optsRef = useRef(posOpts)
  closeRef.current = onClose
  optsRef.current = posOpts
  const stableClose = useCallback(() => closeRef.current(), [])
  const portalHost = usePopupLayer(open, stableClose, btnRef)

  const updatePos = () => {
    const btn = btnRef.current
    if (!btn) return
    const next = computeDropdownPos(btn.getBoundingClientRect(), optsRef.current)
    setPos(prev =>
      prev && prev.left === next.left && prev.top === next.top && prev.minWidth === next.minWidth
        && prev.maxHeight === next.maxHeight && prev.flip === next.flip ? prev : next,
    )
  }

  useDropdownReposition(open, updatePos, () => setPos(null))

  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => {
      if (isOverlayObscured(btnRef.current)) return
      const t = e.target as Node
      if (wrapRef.current?.contains(t) || dropRef.current?.contains(t)) return
      closeRef.current()
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  return { wrapRef, btnRef, dropRef, pos, portalHost }
}