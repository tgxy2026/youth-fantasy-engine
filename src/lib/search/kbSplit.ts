/**
 * 知识库导入前「按标题拆分」纯函数（4.0.6 · T1.2）
 *
 * 支持 Markdown 标题（`#` ~ `###`）及常见中文章节/篇目标题（如「第一章 序幕」）。
 */

export interface KbSplitChunk {
  title: string
  text: string
  chars: number
}

const MD_HEADING_RE = /^(#{1,3})\s+(.+?)\s*$/
const CN_CHAPTER_RE = /^第[零一二三四五六七八九十百千万两〇0-9]+[卷章节回部集篇](?:[\s：:·—\-]+.*)?$/

function matchHeading(line: string): string | null {
  const t = line.trim()
  if (!t || t.length > 80) return null
  const md = t.match(MD_HEADING_RE)
  if (md) return md[2].replace(/\s+#+\s*$/, '').trim() || md[2].trim()
  if (CN_CHAPTER_RE.test(t)) return t
  return null
}

/** 把整篇文本按标题拆分成多条知识库候选条目；未检测到标题时返回单条 */
export function splitByHeadings(rawText: string, fallbackTitle = '未命名资料'): KbSplitChunk[] {
  const text = (rawText ?? '').replace(/\r\n?/g, '\n')
  if (!text.trim()) return []

  const lines = text.split('\n')
  const sections: { title: string; lines: string[] }[] = []
  let curTitle = ''
  let curLines: string[] = []
  let inFence = false

  const flush = () => {
    const body = curLines.join('\n').trim()
    if (!body) return
    sections.push({
      title: (curTitle || fallbackTitle).slice(0, 80),
      lines: [body],
    })
  }

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence
      curLines.push(line)
      continue
    }
    const heading = !inFence ? matchHeading(line) : null
    if (heading) {
      // 若上一节仅有标题行、没有正文，合并到本节避免生成空壳条目
      const curBodyLines = curLines.filter(l => l.trim().length > 0)
      if (curTitle && curBodyLines.length <= 1 && matchHeading(curBodyLines[0] ?? '') !== null) {
        curTitle = heading
        curLines.push(line)
      } else {
        flush()
        curTitle = heading
        curLines = [line]
      }
    } else {
      curLines.push(line)
    }
  }
  flush()

  if (sections.length === 0) {
    const trimmed = text.trim()
    return [{ title: fallbackTitle.slice(0, 80), text: trimmed, chars: trimmed.length }]
  }

  return sections.map(s => {
    const body = s.lines.join('\n').trim()
    return { title: s.title, text: body, chars: body.length }
  })
}
