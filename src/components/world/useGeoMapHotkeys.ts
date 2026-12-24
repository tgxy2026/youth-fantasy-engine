/**
 * 地图编辑 · 键盘快捷键（4.0 · Phase 0 从 useGeoMapModel 原样抽出）
 *
 * 键位口径不变：Esc 退出绘制/取消选中、V/B/E 切工具、Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y 撤销重做；
 * 输入框内不拦截；纯图片模式不响应；中文 IME 组合期忽略。
 */
import { useEffect, useRef } from 'react'
import type { HotActions } from '@/components/world/geoMapModelTypes'
import { getActiveOverlayScope } from '@/lib/app/overlayScope'

export function useGeoMapHotkeys(actions: HotActions) {
  const hotRef = useRef<HotActions | null>(null)
  hotRef.current = actions
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const h = hotRef.current
      if (!h) return
      if (h.mapMode === '图片') return
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return
      if (getActiveOverlayScope() !== null || document.querySelector('[role="dialog"]')) return
      const el = e.target as HTMLElement | null
      const tag = el?.tagName || ''
      const inField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!el?.isContentEditable
      const mod = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      if (key === 'escape') {
        if (h.pickerOpen) return
        if (h.tool !== 'select') { e.preventDefault(); h.chooseTool('select'); return }
        if (h.addPos) { e.preventDefault(); h.setAddPos(null); return }
        if (inField) return
        if (h.selected) h.setSelected(null)
        return
      }
      if (inField) return
      if (!h.editing) return
      if (mod && key === 'z') { e.preventDefault(); if (e.shiftKey) void h.redo(); else void h.undo(); return }
      if (mod && key === 'y') { e.preventDefault(); void h.redo(); return }
      if (mod || e.altKey) return
      if (h.pickerOpen) return
      if (key === 'v') h.chooseTool('select')
      else if (key === 'b') h.chooseTool('paint')
      else if (key === 'e') h.chooseTool('erase')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
