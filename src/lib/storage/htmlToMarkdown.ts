/**
 * HTML / 网页富文本 → 安全 Markdown 纯函数（4.0.6 · T1.2）
 *
 * 安全约束：
 * - 浏览器端一律使用 DOMParser（离线文档，绝不挂载到活动 DOM、绝不使用 dangerouslySetInnerHTML）
 * - 彻底剥离 script / style / nav / aside / footer / noscript / iframe / svg / object / embed / form
 * - 保留结构：标题 `#`、列表 `-`/`1.`、表格 `|...|`、加粗 `**...**`、斜体 `*...*`、引用 `>`、段落换行
 */

const STRIP_TAGS = new Set([
  'script', 'style', 'nav', 'aside', 'footer', 'noscript', 'template',
  'iframe', 'svg', 'object', 'embed', 'form', 'button', 'input', 'select', 'textarea', 'head',
])

const BLOCK_TAGS = new Set([
  'p', 'div', 'section', 'article', 'main', 'header', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'blockquote', 'pre', 'table', 'tr', 'hr',
])

function collapseInlineSpaces(s: string): string {
  return s.replace(/[ \t\r\n]+/g, ' ')
}

function escapeTableCell(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\r?\n+/g, ' ').trim()
}

function renderInline(node: Node): string {
  if (node.nodeType === 3) {
    return collapseInlineSpaces(node.nodeValue ?? '')
  }
  if (node.nodeType !== 1) return ''
  const el = node as Element
  const tag = el.tagName.toLowerCase()
  if (STRIP_TAGS.has(tag)) return ''
  if (tag === 'br') return '\n'

  const inner = Array.from(el.childNodes).map(renderInline).join('')
  const wrapMark = (mark: string) => {
    const lead = inner.match(/^\s*/)?.[0] ?? ''
    const trail = inner.match(/\s*$/)?.[0] ?? ''
    const core = inner.trim()
    return core ? `${lead}${mark}${core}${mark}${trail}` : inner
  }
  if (tag === 'strong' || tag === 'b') return wrapMark('**')
  if (tag === 'em' || tag === 'i') return wrapMark('*')
  if (tag === 'code') return wrapMark('`')
  return inner
}

function renderTable(tableEl: Element): string {
  const rows: string[][] = []
  const trs = Array.from(tableEl.querySelectorAll('tr')).filter(tr => tr.closest('table') === tableEl)
  for (const tr of trs) {
    const cells = Array.from(tr.children)
      .filter(c => c.tagName.toLowerCase() === 'th' || c.tagName.toLowerCase() === 'td')
      .map(c => escapeTableCell(renderInline(c)))
    if (cells.length > 0 && cells.some(Boolean)) rows.push(cells)
  }
  if (rows.length === 0) return ''
  const colCount = rows.reduce((m, r) => Math.max(m, r.length), 0)
  const norm = (r: string[]) => {
    const padded = [...r]
    while (padded.length < colCount) padded.push('')
    return `| ${padded.join(' | ')} |`
  }
  const head = norm(rows[0])
  const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`
  const body = rows.slice(1).map(norm)
  return [head, sep, ...body].join('\n')
}

function renderList(listEl: Element, ordered: boolean, depth = 0): string {
  const indent = '  '.repeat(depth)
  const lines: string[] = []
  let idx = 1
  for (const child of Array.from(listEl.children)) {
    if (child.tagName.toLowerCase() !== 'li') continue
    const nestedLists: Element[] = []
    let inlinePart = ''
    for (const n of Array.from(child.childNodes)) {
      if (n.nodeType === 1) {
        const subTag = (n as Element).tagName.toLowerCase()
        if (subTag === 'ul' || subTag === 'ol') {
          nestedLists.push(n as Element)
          continue
        }
        if (STRIP_TAGS.has(subTag)) continue
        if (subTag === 'p' || subTag === 'div') {
          const blockText = renderInline(n).trim()
          if (blockText) inlinePart += (inlinePart.trim() ? '\n  ' : '') + blockText
          continue
        }
      }
      inlinePart += renderInline(n)
    }
    const text = inlinePart.replace(/[ \t]+\n/g, '\n').trim()
    const prefix = ordered ? `${idx++}. ` : '- '
    if (text) lines.push(`${indent}${prefix}${text}`)
    for (const nl of nestedLists) {
      const sub = renderList(nl, nl.tagName.toLowerCase() === 'ol', depth + 1)
      if (sub) lines.push(sub)
    }
  }
  return lines.join('\n')
}

function renderBlockChildren(parent: Node): string[] {
  const blocks: string[] = []
  let inlineBuf = ''
  const flushInline = () => {
    const clean = inlineBuf
      .split('\n')
      .map(l => l.trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
    if (clean) blocks.push(clean)
    inlineBuf = ''
  }

  for (const child of Array.from(parent.childNodes)) {
    if (child.nodeType === 3) {
      inlineBuf += collapseInlineSpaces(child.nodeValue ?? '')
      continue
    }
    if (child.nodeType !== 1) continue
    const el = child as Element
    const tag = el.tagName.toLowerCase()
    if (STRIP_TAGS.has(tag)) continue

    if (!BLOCK_TAGS.has(tag)) {
      inlineBuf += renderInline(el)
      continue
    }

    flushInline()
    if (/^h[1-6]$/.test(tag)) {
      const level = Number(tag[1])
      const text = renderInline(el).trim()
      if (text) blocks.push(`${'#'.repeat(level)} ${text}`)
    } else if (tag === 'ul') {
      const md = renderList(el, false)
      if (md) blocks.push(md)
    } else if (tag === 'ol') {
      const md = renderList(el, true)
      if (md) blocks.push(md)
    } else if (tag === 'table') {
      const md = renderTable(el)
      if (md) blocks.push(md)
    } else if (tag === 'blockquote') {
      const inner = renderBlockChildren(el).join('\n\n')
      if (inner) {
        blocks.push(inner.split('\n').map(l => (l.trim() ? `> ${l}` : '>')).join('\n'))
      }
    } else if (tag === 'pre') {
      const code = (el.textContent ?? '').replace(/^\n+|\n+$/g, '')
      if (code) blocks.push(`\`\`\`\n${code}\n\`\`\``)
    } else if (tag === 'hr') {
      blocks.push('---')
    } else if (tag === 'p' || tag === 'li' || tag === 'tr') {
      const text = renderInline(el)
        .split('\n')
        .map(l => l.trim())
        .join('\n')
        .trim()
      if (text) blocks.push(text)
    } else {
      const nested = renderBlockChildren(el)
      for (const b of nested) blocks.push(b)
    }
  }
  flushInline()
  return blocks
}

/** 无 DOMParser 环境（如纯 Node 单测）下的保守纯文本降级：先剥自闭合与成对/未闭合危险标签，再剥标签与解码常见实体 */
function fallbackHtmlToText(html: string): string {
  let s = html
  for (const tag of STRIP_TAGS) {
    s = s.replace(new RegExp(`<${tag}\\b[^>]*\\/>`, 'gi'), '')
    s = s.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, 'gi'), '')
    s = s.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*$`, 'gi'), '')
  }
  s = s.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi, (_m, lvl, inner) => `\n\n${'#'.repeat(Number(lvl))} ${inner.replace(/<[^>]+>/g, '').trim()}\n\n`)
  s = s.replace(/<li\b[^>]*>([\s\S]*?)<\/li\s*>/gi, (_m, inner) => `\n- ${inner.replace(/<[^>]+>/g, '').trim()}`)
  s = s.replace(/<\/(td|th)\s*>/gi, ' | ')
  s = s.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi, (_m, _t, inner) => `**${inner.replace(/<[^>]+>/g, '').trim()}**`)
  s = s.replace(/<br\s*\/?>/gi, '\n')
  s = s.replace(/<\/(p|div|section|article|tr|blockquote)>/gi, '\n\n')
  s = s.replace(/<[^>]+>/g, '')
  s = s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
  return s.replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n').trim()
}

/** 把 HTML / XHTML 文档或片段安全转换为 Markdown */
export function htmlToMarkdown(html: string): string {
  if (!html || !html.trim()) return ''
  if (typeof DOMParser !== 'undefined') {
    const parser = new DOMParser()
    const doc = parser.parseFromString(html, 'text/html')
    const root = doc.body ?? doc.documentElement
    if (!root) return ''
    return renderBlockChildren(root)
      .join('\n\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  }
  return fallbackHtmlToText(html)
}

/** 判断剪贴板 text/html 是否包含值得转换的富文本结构（标题 / 列表 / 表格 / 加粗等） */
export function isRichHtmlFragment(html: string): boolean {
  if (!html || !html.trim()) return false
  return /<(?:h[1-6]|table|tr|ul|ol|li|strong|b|blockquote|pre|code)\b/i.test(html)
}

/** 判断文件名是否为 HTML */
export function isHtmlFileName(name: string): boolean {
  return /\.html?$/i.test(name)
}
