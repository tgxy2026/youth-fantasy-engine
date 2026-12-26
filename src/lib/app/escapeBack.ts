/**
 * 项目内全局 Esc 返回判定（纯函数 + DOM 谓词）。
 *
 * 优先级（从高到低）：
 *   1. 弹窗 / 浮层 / 下拉 / 引导 / 答疑侧板 / 编辑器侧栏 / 全屏 / 输入法组合态 / 老板键遮挡 / 修饰键 / 已被拦截 → ignore
 *   2. 焦点在可编辑控件（input / textarea / select / contenteditable / CM6 编辑器）→ blur（先退出编辑）
 *   3. 存在关联跳转返回栈（navHistory.top）→ back（先回到跳转来源）
 *   4. 否则 → exit（返回项目管理首页，仍走既有 exitProject 同步提示与离页保存屏障）
 */

export type WorkspaceEscapeAction = 'ignore' | 'blur' | 'back' | 'exit'

export interface WorkspaceEscapeContext {
  inProject: boolean
  bossCovered: boolean
  defaultPrevented: boolean
  isComposing: boolean
  repeat: boolean
  hasModifier: boolean
  hasBlockingOverlay: boolean
  isEditableFocused: boolean
  hasReturnHistory: boolean
}

const NON_TEXT_INPUT_TYPES = new Set(['button', 'checkbox', 'radio', 'submit', 'reset', 'image', 'file', 'range', 'color'])

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false
  const el = target as {
    tagName?: string
    type?: string
    isContentEditable?: boolean
    closest?: (selector: string) => unknown
  }
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : ''
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag === 'INPUT') {
    const inputType = typeof el.type === 'string' ? el.type.toLowerCase() : 'text'
    if (!NON_TEXT_INPUT_TYPES.has(inputType)) return true
  }
  if (el.isContentEditable === true) return true
  if (typeof el.closest === 'function' && el.closest('.cm-editor, [contenteditable="true"]') !== null) return true
  return false
}

export function hasBlockingWorkspaceOverlay(doc: Document, activeOverlayScope: unknown): boolean {
  if (activeOverlayScope !== null) return true
  if (doc.fullscreenElement) return true
  if (doc.querySelector('[role="dialog"], [aria-modal="true"], [data-guide-hole], [data-assistant-dock], [data-editor-side-pane], [data-atlas-detail]')) return true
  if ((doc.querySelector('[data-ui-popup-root]')?.childElementCount ?? 0) > 0) return true
  const popups = doc.querySelectorAll<HTMLElement>('[role="menu"], [role="listbox"]')
  for (const el of popups) {
    if (el.getClientRects().length > 0) return true
  }
  return false
}

export function resolveWorkspaceEscapeAction(ctx: WorkspaceEscapeContext): WorkspaceEscapeAction {
  if (
    !ctx.inProject
    || ctx.bossCovered
    || ctx.defaultPrevented
    || ctx.isComposing
    || ctx.repeat
    || ctx.hasModifier
    || ctx.hasBlockingOverlay
  ) {
    return 'ignore'
  }
  if (ctx.isEditableFocused) return 'blur'
  if (ctx.hasReturnHistory) return 'back'
  return 'exit'
}
