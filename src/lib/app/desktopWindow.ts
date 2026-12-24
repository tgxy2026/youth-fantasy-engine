/**
 * 桌面窗口控制桥（从 `desktop.ts` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 🔴 只有桌面版接管 F11 / ESC；浏览器与便携版保持原生语义，不抢键。
 */
import type { ElectronWindowAPI } from './desktopBridges'
import { getActiveOverlayScope } from './overlayScope'

/** 是否有窗口控制桥（B2 真·全屏）：桌面版 preload 注入；浏览器 / 便携版没有 */
export const HAS_WINDOW_BRIDGE: boolean =
  typeof window !== 'undefined' && typeof window.electronWindow === 'object' && window.electronWindow !== null

/** 运行时取窗口桥（供 helper 用 —— 不用模块级常量，测试里才能注入 mock window） */
function windowApi(): ElectronWindowAPI | null {
  if (typeof window === 'undefined') return null
  return window.electronWindow ?? null
}

/** 切换真·全屏；无窗口桥（浏览器 / 便携版）时返回 null（调用方应隐藏入口） */
export async function toggleFullscreen(): Promise<boolean | null> {
  const w = windowApi()
  if (!w) return null
  return w.setFullScreen(!(await w.isFullscreen()))
}

/** 安装 F11 / ESC 快捷键（仅桌面；浏览器有自己的 F11/ESC 语义，不接管）。返回卸载函数。 */
export function installFullscreenShortcuts(): () => void {
  const w = windowApi()
  if (!w) return () => {}
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.repeat) return
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
    if (e.key === 'F11') {
      e.preventDefault() // 桌面版接管 F11，避免浏览器语义（webview 场景）叠加
      void toggleFullscreen()
    } else if (e.key === 'Escape') {
      // 有弹窗或浮层打开时，Esc 优先归浮层，不顺带退出桌面全屏
      if (getActiveOverlayScope() !== null || (typeof document !== 'undefined' && document.querySelector('[role="dialog"]'))) return
      // ESC 只在全屏时退出（与浏览器一致）；非全屏时不动它，免得干扰弹窗关闭等既有语义
      void w.isFullscreen().then(on => { if (on) void w.setFullScreen(false) })
    }
  }
  window.addEventListener('keydown', onKey)
  return () => window.removeEventListener('keydown', onKey)
}
