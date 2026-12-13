// ============ 主题化「长文本详情」悬停浮层 ============
//
// 【为什么不用原生 `title`】
//   原生 tooltip 由浏览器绘制，白底黑字、圆角与字号都不受 CSS 控制 —— 与本项目
//   9 套主题（含深色、浅色护眼与纯黑白）完全脱节。表格长文本单元格此前靠 `title` 展示全文，
//   于是「悬停出现一个突兀的白框」。本模块用一个**全局单例浮层**接管这类提示：
//   表面使用 `.yfe-surface-4-soft`（磨砂 / 主题适配），描边与文字走 `ink-600` / `ink-100` / `amber`，
//   字号、圆角、阴影与站内 `HelpPopover` / 下拉菜单保持同一设计系统。
//
// 【为什么是全局单例 + 事件委托，而不是每个单元格一个 React 组件】
//   表格可达 100 行 × 60 列（≈5 千个单元格）：每格挂监听/状态会显著增加内存与
//   渲染开销，而且浮层被 `overflow` 裁切时还得逐个处理 portal。单例方案零逐格成本，
//   用 `pointerover` 委托一次，按需读取元素自身文本（**不复制长文本到属性里**）。
//
// 【用法】
//   给元素加 `data-hover-detail="1"`；可选 `data-hover-hint="提示文案"`。
//   - 文本取自元素本身（textarea/input 取 value，其它取 textContent）；
//   - 只有「真的被裁切」或带 hint 时才显示，避免短单元格满屏弹提示；
//   - 正在编辑（元素是 activeElement）时不弹，避免干扰输入。
import { Z } from '@/lib/app/zLayer'
import { currentUiZoom, foldVh } from '@/lib/settings/theme'

const ATTR = 'data-hover-detail'
/** 悬停多久才弹：太短会在扫过表格时到处闪，太长又显得迟钝 */
const SHOW_DELAY_MS = 320
const EDGE = 8
const MAX_W = 560

let installed = false
let layer: HTMLDivElement | null = null
let textEl: HTMLDivElement | null = null
let hintEl: HTMLDivElement | null = null
let showTimer: number | null = null
let current: HTMLElement | null = null

export interface HoverDetailContent {
  show: boolean
  body: string
  hint: string
}

/** 决定浮层是否弹出以及正文字体 / 提示分块内容（短且无提示时返回 show=false） */
export function resolveHoverDetailContent(rawText: string, rawHint: string, truncated: boolean): HoverDetailContent {
  const text = (rawText || '').trim()
  const hint = (rawHint || '').trim()
  const body = truncated ? text : ''
  return {
    show: Boolean(hint || body),
    body,
    hint,
  }
}

/**
 * 计算悬停浮层在未缩放 CSS 坐标系下的坐标与最大宽度（适配 `<html style="zoom:X">`）。
 * 优先摆在元素上方；上方空间不足时自动翻到下方并夹在视口安全边距内。
 */
export function computeHoverDetailPos(
  rect: { left: number; top: number; bottom: number },
  box: { width: number; height: number },
  viewport: { width: number; height: number },
  zoom = 1,
): { left: number; top: number; maxWidth: number } {
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  const vw = viewport.width / z
  const vh = viewport.height / z
  const bl = rect.left / z
  const bt = rect.top / z
  const bb = rect.bottom / z
  const maxWidth = Math.max(120, Math.min(MAX_W, vw - EDGE * 2))
  const left = Math.min(Math.max(EDGE, bl), Math.max(EDGE, vw - box.width - EDGE))
  let top = bt - box.height - 6
  if (top < EDGE) top = Math.min(bb + 6, Math.max(EDGE, vh - box.height - EDGE))
  return { left, top, maxWidth }
}

function ensureLayer(): HTMLDivElement {
  if (layer) return layer
  layer = document.createElement('div')
  layer.setAttribute('role', 'tooltip')
  layer.setAttribute('aria-hidden', 'true')
  layer.className = [
    'fixed left-0 top-0 overflow-auto rounded-lg yfe-surface-4-soft border border-ink-600',
    'px-3 py-2 text-12 leading-relaxed text-ink-100 shadow-2xl',
    'whitespace-pre-wrap break-words',
  ].join(' ')
  layer.style.display = 'none'
  layer.style.zIndex = String(Z.popover)
  layer.style.maxHeight = foldVh('40vh') ?? '320px'
  layer.style.pointerEvents = 'none'

  textEl = document.createElement('div')
  hintEl = document.createElement('div')
  layer.append(textEl, hintEl)
  document.body.append(layer)
  return layer
}

function valueOf(el: HTMLElement): string {
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) return el.value || ''
  return el.textContent || ''
}

function isTruncated(el: HTMLElement): boolean {
  // textarea 的可见高度被 CellTextarea 封顶在 78px；溢出即代表"显示不全"
  return el.scrollHeight > el.clientHeight + 2 || el.scrollWidth > el.clientWidth + 2
}

function hide(): void {
  if (showTimer !== null) { clearTimeout(showTimer); showTimer = null }
  current = null
  if (layer) {
    layer.style.display = 'none'
    layer.setAttribute('aria-hidden', 'true')
  }
}

function place(el: HTMLElement): void {
  const node = ensureLayer()
  const rect = el.getBoundingClientRect()
  const z = currentUiZoom()
  const initPos = computeHoverDetailPos(rect, { width: 0, height: 0 }, { width: window.innerWidth, height: window.innerHeight }, z)
  node.style.maxWidth = initPos.maxWidth + 'px'
  node.style.left = '0px'
  node.style.top = '0px'
  node.style.display = 'block'

  const pos = computeHoverDetailPos(
    rect,
    { width: node.offsetWidth, height: node.offsetHeight },
    { width: window.innerWidth, height: window.innerHeight },
    z,
  )
  node.style.left = pos.left + 'px'
  node.style.top = pos.top + 'px'

  // 二次校正：中文自动换行后实际渲染宽度可能略宽，按未缩放视口右缘再贴一次安全距
  const placed = node.getBoundingClientRect()
  const vw = window.innerWidth / z
  if (placed.right / z > vw - EDGE) {
    node.style.left = Math.max(EDGE, vw - placed.width / z - EDGE) + 'px'
  }
}

function show(el: HTMLElement): void {
  const res = resolveHoverDetailContent(
    valueOf(el),
    el.getAttribute('data-hover-hint') || '',
    isTruncated(el),
  )
  // 短内容 + 无提示 ⇒ 没有"详情"可看，不弹
  if (!res.show) return

  const node = ensureLayer()
  if (textEl) {
    textEl.textContent = res.body
    textEl.style.display = res.body ? '' : 'none'
  }
  if (hintEl) {
    hintEl.textContent = res.hint
    hintEl.className = res.body
      ? 'mt-1.5 border-t border-ink-700/70 pt-1.5 text-11 text-amber'
      : 'text-11 text-amber'
    hintEl.style.display = res.hint ? '' : 'none'
  }
  node.setAttribute('aria-hidden', 'false')
  current = el
  place(el)
}

function targetOf(node: EventTarget | null): HTMLElement | null {
  if (!(node instanceof Element)) return null
  const el = node.closest(`[${ATTR}]`)
  return el instanceof HTMLElement ? el : null
}

export function installHoverDetail(): void {
  if (installed) return
  installed = true

  document.addEventListener('pointerover', (e) => {
    const el = targetOf(e.target)
    if (!el) return
    // 编辑中的单元格不弹：光标就在里面，看到的全文已在编辑框里
    if (document.activeElement === el) return
    if (showTimer !== null) clearTimeout(showTimer)
    showTimer = window.setTimeout(() => { showTimer = null; show(el) }, SHOW_DELAY_MS)
  }, { passive: true })

  document.addEventListener('pointerout', (e) => {
    const el = targetOf(e.target)
    if (!el) return
    const to = e.relatedTarget
    if (to instanceof Node && el.contains(to)) return
    if (current === el) hide()
    else if (showTimer !== null) { clearTimeout(showTimer); showTimer = null }
  }, { passive: true })

  // 滚动 / 改窗口 / 改缩放 / 失焦 / 点击 / 聚焦编辑一律收起：不抢键盘（Esc 由 overlayScope 统一管）
  window.addEventListener('scroll', hide, { capture: true, passive: true })
  window.addEventListener('resize', hide, { passive: true })
  window.addEventListener('yfe:zoom-changed', hide, { passive: true })
  window.addEventListener('blur', hide, { passive: true })
  document.addEventListener('focusin', hide, { capture: true, passive: true })
  document.addEventListener('pointerdown', hide, { capture: true, passive: true })
}
