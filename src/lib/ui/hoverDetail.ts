// ============ 主题化悬停详情 / 提示浮层（3.9.4 · 4.0 全站统一）============
//
// 【为什么不用原生 `title`】
//   原生 tooltip 由浏览器绘制，白底黑字、圆角与字号都不受 CSS 控制 —— 与本项目
//   9 套主题（含深色、浅色护眼与纯黑白）完全脱节。3.9.4 先接管了表格长文本，
//   4.0 起进一步全站接管 HTML `title` 与 SVG `data-hover-title`（含立绘规格提示、
//   工具栏图标按钮与禁用态说明），彻底消除系统白底黑字弹窗。
//   表面使用 `.yfe-surface-4-soft`（磨砂 / 主题适配），描边与文字走 `ink-600` / `ink-100` / `amber`，
//   字号、圆角、阴影与站内 `HelpPopover` / 下拉菜单保持同一设计系统。
//
// 【为什么是全局单例 + 事件委托，而不是逐个包 Tooltip 组件】
//   表格可达 100 行 × 60 列、全站有上千个 `title`：每处包 React 组件会膨胀 DOM 与内存，
//   而且浮层被 `overflow` 裁切时还得逐个处理 portal。单例方案零逐处成本，
//   用 `pointerover` 委托一次，按需读取并临时暂存 `title`（`data-yfe-title`）以抑制
//   浏览器原生白框，离开时无损还原，不影响无障碍与探针读取。
//
// 【用法】
//   · 长文本详情：`data-hover-detail="1"` + 可选 `data-hover-hint="提示文案"`（仅溢出或有 hint 时弹出）；
//   · 普通主题提示：HTML 直接写原生 `title="…"`，SVG 元素写 `data-hover-title="…"`。
//   · 正在编辑（`input`/`textarea` 是 activeElement）时不弹，避免干扰输入。
import { Z } from '@/lib/app/zLayer'
import { currentUiZoom, foldVh } from '@/lib/settings/theme'

const ATTR_DETAIL = 'data-hover-detail'
const ATTR_HINT = 'data-hover-hint'
const ATTR_TITLE = 'data-hover-title'
const ATTR_SAVED_TITLE = 'data-yfe-title'
const SELECTOR = `[${ATTR_DETAIL}], [${ATTR_TITLE}], [title], [${ATTR_SAVED_TITLE}]`

/** 悬停多久才弹：太短会在扫过界面时到处闪，太长又显得迟钝 */
const SHOW_DELAY_MS = 320
const EDGE = 8
const MAX_W = 560

let installed = false
let layer: HTMLDivElement | null = null
let textEl: HTMLDivElement | null = null
let hintEl: HTMLDivElement | null = null
let showTimer: number | null = null
let current: Element | null = null
let hoveredEl: Element | null = null
let watchDisabledContainer: Element | null = null
let suppressed: Array<{ el: Element; title: string }> = []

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

/** 统一解析浮层内容：长文本详情（`data-hover-detail`）与全站提示（`title` / `data-hover-title`） */
export function resolveHoverTooltip(opts: {
  hasDetail: boolean
  rawText: string
  rawHint: string
  rawTitle: string
  truncated: boolean
}): HoverDetailContent {
  if (opts.hasDetail) {
    return resolveHoverDetailContent(opts.rawText, opts.rawHint || opts.rawTitle, opts.truncated)
  }
  const title = (opts.rawTitle || '').trim()
  return {
    show: Boolean(title),
    body: title,
    hint: '',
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

function valueOf(el: Element): string {
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) return el.value || ''
  return el.textContent || ''
}

function isTruncated(el: Element): boolean {
  // textarea 的可见高度被 CellTextarea 封顶在 78px；溢出即代表"显示不全"
  return el.scrollHeight > el.clientHeight + 2 || el.scrollWidth > el.clientWidth + 2
}

function isEditableFocused(el: Element): boolean {
  if (document.activeElement !== el) return false
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el instanceof HTMLElement && el.isContentEditable)
}

function isDisabledEl(el: Element): boolean {
  return el.matches(':disabled')
}

function readTitleOf(el: Element): string {
  return el.getAttribute(ATTR_TITLE) ?? el.getAttribute(ATTR_SAVED_TITLE) ?? el.getAttribute('title') ?? ''
}

function restoreSuppressed(): void {
  for (const item of suppressed) {
    if (item.el.isConnected && !item.el.hasAttribute('title')) {
      item.el.setAttribute('title', item.title)
    }
    item.el.removeAttribute(ATTR_SAVED_TITLE)
  }
  suppressed = []
}

function suppressTitlesUp(from: Element): void {
  let cur: Element | null = from
  while (cur && cur !== document.documentElement) {
    if (!(cur instanceof HTMLIFrameElement)) {
      const t = cur.getAttribute('title')
      if (t !== null) {
        cur.setAttribute(ATTR_SAVED_TITLE, t)
        cur.removeAttribute('title')
        suppressed.push({ el: cur, title: t })
      }
    }
    cur = cur.parentElement
  }
}

function hide(): void {
  if (showTimer !== null) { clearTimeout(showTimer); showTimer = null }
  current = null
  hoveredEl = null
  watchDisabledContainer = null
  restoreSuppressed()
  if (layer) {
    layer.style.display = 'none'
    layer.setAttribute('aria-hidden', 'true')
  }
}

function place(el: Element): void {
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

function show(el: Element): void {
  if (!el.isConnected || isEditableFocused(el)) return
  const hasDetail = el.hasAttribute(ATTR_DETAIL)
  const res = resolveHoverTooltip({
    hasDetail,
    rawText: hasDetail ? valueOf(el) : '',
    rawHint: el.getAttribute(ATTR_HINT) || '',
    rawTitle: readTitleOf(el),
    truncated: hasDetail ? isTruncated(el) : false,
  })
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

function targetOf(node: EventTarget | null): Element | null {
  if (!(node instanceof Element)) return null
  const el = node.closest(SELECTOR)
  if (!el || el instanceof HTMLIFrameElement) return null
  return el
}

function enterTarget(el: Element): void {
  if (el === hoveredEl) return
  if (showTimer !== null) { clearTimeout(showTimer); showTimer = null }
  if (current && current !== el) {
    current = null
    if (layer) {
      layer.style.display = 'none'
      layer.setAttribute('aria-hidden', 'true')
    }
  }
  restoreSuppressed()
  suppressTitlesUp(el)
  hoveredEl = el
  if (isEditableFocused(el)) return
  showTimer = window.setTimeout(() => { showTimer = null; show(el) }, SHOW_DELAY_MS)
}

export function installHoverDetail(): void {
  if (installed) return
  installed = true

  document.addEventListener('pointerover', (e) => {
    const raw = e.target instanceof Element ? e.target : null
    // 仅在小规模容器内探测禁用带提示子控件，避免鼠标滑过大表格/长文容器时触发全子树 DOM 查询
    watchDisabledContainer = raw && raw.childElementCount > 0 && raw.childElementCount <= 64
      && raw.querySelector(':disabled[title], :disabled[data-hover-title], :disabled[data-yfe-title]')
      ? raw
      : null
    const el = targetOf(raw)
    if (!el) return
    enterTarget(el)
  }, { passive: true })

  // 禁用控件（如 <button disabled title="…">）在 Chromium 上不触发 pointerover，仅在其祖先容器中移动时补探一次命中
  document.addEventListener('pointermove', (e) => {
    if (!watchDisabledContainer) return
    const hit = document.elementFromPoint(e.clientX, e.clientY)
    const el = hit ? targetOf(hit) : null
    if (el && isDisabledEl(el)) {
      enterTarget(el)
    } else if (hoveredEl && isDisabledEl(hoveredEl) && (!hit || !hoveredEl.contains(hit))) {
      hide()
    }
  }, { passive: true })

  document.addEventListener('pointerout', (e) => {
    const el = targetOf(e.target)
    if (!el) return
    const to = e.relatedTarget
    if (to instanceof Node && el.contains(to)) return
    const nextEl = targetOf(to)
    if (nextEl === el) return
    if (hoveredEl === el || current === el) hide()
  }, { passive: true })

  // 滚动 / 改窗口 / 改缩放 / 失焦 / 点击 / 聚焦编辑一律收起：不抢键盘（Esc 由 overlayScope 统一管）
  window.addEventListener('scroll', hide, { capture: true, passive: true })
  window.addEventListener('resize', hide, { passive: true })
  window.addEventListener('yfe:zoom-changed', hide, { passive: true })
  window.addEventListener('blur', hide, { passive: true })
  document.addEventListener('focusin', hide, { capture: true, passive: true })
  document.addEventListener('pointerdown', hide, { capture: true, passive: true })
}
