/**
 * 整书打印级 HTML 生成器（4.0.6 · T2.1：供桌面版 Chromium `export:pdf` 与网页版 `openPrintPage` 共用）
 *
 * 安全与排版约束：
 * - 所有标题 / 书名 / 简介 / 正文一律严格 HTML 转义（零 XSS / 零原样标签注入）
 * - 使用 `@page` 页边距与分卷分页 `break-before: page`
 * - 宋体 / 思源宋体 / 系统衬线中文回退，避免豆腐块
 * - 保留作者既有段落首行缩进，不擅自 `trim()` 全角空格
 */
import type { Chapter, Volume } from '@/lib/types'
import { orphanChapters } from '@/lib/outline/chapterSeq'
import { countWords } from '@/lib/editor/textStats'

export interface BookPdfOptions {
  bookTitle: string
  intro?: string
  includeToc?: boolean
  includeVolumeTitle?: boolean
  fontSizePt?: number
  lineHeight?: number
  /** 4.1.0 合集：小节标题与所属篇目同名时，目录与正文不再重复显示小节标题 */
  dedupeTitleAcrossVolume?: boolean
}

function escapeHtml(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function renderParagraphsHtml(content: string): string {
  const lines = String(content ?? '').replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  for (const raw of lines) {
    // 仅去掉行尾半角空白，保留行首全角空格缩进（A5 契约）
    const line = raw.replace(/[ \t]+$/g, '')
    if (!line.replace(/[\s\u3000]/g, '')) {
      out.push('<p class="gap">&nbsp;</p>')
      continue
    }
    out.push(`<p>${escapeHtml(line)}</p>`)
  }
  return out.join('\n')
}

/** 生成自包含、可直接交给 Chromium printToPDF 或浏览器打印预览的整书 HTML */
export function buildBookPdfHtml(
  volumes: Volume[],
  chapters: Chapter[],
  options: BookPdfOptions,
): string {
  const bookTitle = options.bookTitle.trim() || '未命名作品'
  const intro = (options.intro ?? '').trim()
  const includeToc = options.includeToc !== false
  const includeVolumeTitle = options.includeVolumeTitle !== false
  const dedupeTitle = options.dedupeTitleAcrossVolume === true
  const fontSizePt = Math.max(9, Math.min(18, Number.isFinite(options.fontSizePt) ? (options.fontSizePt as number) : 12))
  const lineHeight = Math.max(1.2, Math.min(2.4, Number.isFinite(options.lineHeight) ? (options.lineHeight as number) : 1.85))

  const sortedVols = [...volumes].sort((a, b) => a.order - b.order)
  const groups: { volume: Volume | null; volIndex: number; chapters: Chapter[] }[] = sortedVols.map((v, idx) => ({
    volume: v,
    volIndex: idx + 1,
    chapters: chapters.filter(c => c.volumeId === v.id).sort((a, b) => a.order - b.order),
  }))
  const orphans = orphanChapters(sortedVols, chapters)
  if (orphans.length > 0) groups.push({ volume: null, volIndex: 0, chapters: orphans })
  const validGroups = groups
    .map(g => ({
      volume: g.volume,
      volIndex: g.volIndex,
      chapters: g.chapters.filter(c => (c.content ?? '').replace(/[\s\u3000]/g, '').length > 0),
    }))
    .filter(g => g.chapters.length > 0)

  const totalWords = validGroups.reduce(
    (sum, g) => sum + g.chapters.reduce((s, c) => s + countWords(c.content ?? ''), 0),
    0,
  )
  const totalChapters = validGroups.reduce((sum, g) => sum + g.chapters.length, 0)

  const tocHtml = includeToc && totalChapters > 0
    ? `
    <section class="toc page-break">
      <h2>目录</h2>
      <div class="toc-list">
        ${validGroups.map(g => {
          const volLabel = g.volume ? (g.volume.title || `第 ${g.volIndex} 卷`) : '未分卷章节'
          const tocChs = dedupeTitle && g.volume && g.chapters.length === 1
            ? g.chapters.filter(c => (c.title ?? '').trim() !== (g.volume?.title ?? '').trim())
            : g.chapters
          return `
          ${includeVolumeTitle ? `<div class="toc-vol">${escapeHtml(volLabel)}</div>` : ''}
          ${tocChs.map(c => `<div class="toc-ch"><span>${escapeHtml(c.title || '未命名章节')}</span><span class="toc-meta">${countWords(c.content ?? '').toLocaleString()} 字</span></div>`).join('\n')}
        `
        }).join('\n')}
      </div>
    </section>`
    : ''

  const bodyHtml = validGroups.map(g => {
    const volTitle = g.volume ? (g.volume.title || `第 ${g.volIndex} 卷`) : '未分卷章节'
    const volHeader = includeVolumeTitle
      ? `<div class="vol-page page-break"><div class="vol-title">${escapeHtml(volTitle)}</div>${g.volume?.description ? `<p class="vol-desc">${escapeHtml(g.volume.description)}</p>` : ''}</div>`
      : ''
    const chHtml = g.chapters.map((c, ci) => {
      const dup = dedupeTitle && !!g.volume && g.chapters.length === 1 && (g.volume.title ?? '').trim() !== '' && (c.title ?? '').trim() === (g.volume.title ?? '').trim()
      return `
      <article class="chapter${ci > 0 || !includeVolumeTitle ? ' chapter-next' : ''}">
        ${dup ? '' : `<h3 class="ch-title">${escapeHtml(c.title || '未命名章节')}</h3>`}
        <div class="ch-body">
          ${renderParagraphsHtml(c.content ?? '')}
        </div>
      </article>
    `
    }).join('\n')
    return `<section class="volume">${volHeader}${chHtml}</section>`
  }).join('\n')

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(bookTitle)}</title>
<style>
  @page {
    size: A4;
    margin: 22mm 20mm 22mm 20mm;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    color: rgb(24, 24, 27);
    font-family: "Source Han Serif SC", "Noto Serif SC", "Songti SC", "SimSun", "Microsoft YaHei", serif;
    font-size: ${fontSizePt}pt;
    line-height: ${lineHeight};
    word-break: break-word;
  }
  .page-break {
    break-before: page;
    page-break-before: always;
  }
  .cover {
    display: flex;
    flex-direction: column;
    justify-content: center;
    min-height: 220mm;
    text-align: center;
    padding: 20mm 10mm;
  }
  .cover h1 {
    font-size: 28pt;
    font-weight: 700;
    margin: 0 0 12mm;
    letter-spacing: 0.08em;
  }
  .cover-stats {
    color: rgb(82, 82, 91);
    font-size: 11pt;
    margin-bottom: 14mm;
  }
  .cover-intro {
    max-width: 135mm;
    margin: 0 auto;
    text-align: left;
    font-size: 11pt;
    line-height: 1.8;
    color: rgb(63, 63, 70);
    white-space: pre-wrap;
    border-top: 1px solid rgb(212, 212, 216);
    padding-top: 8mm;
  }
  .toc h2 {
    font-size: 18pt;
    margin: 0 0 8mm;
    border-bottom: 1px solid rgb(212, 212, 216);
    padding-bottom: 3mm;
  }
  .toc-vol {
    font-weight: 700;
    font-size: 11.5pt;
    margin-top: 5mm;
    margin-bottom: 2mm;
    color: rgb(24, 24, 27);
  }
  .toc-ch {
    display: flex;
    justify-content: space-between;
    font-size: 10.5pt;
    line-height: 1.7;
    padding-left: 4mm;
    color: rgb(63, 63, 70);
    border-bottom: 1px dotted rgb(228, 228, 231);
  }
  .toc-meta {
    color: rgb(113, 113, 122);
    font-size: 9.5pt;
  }
  .vol-page {
    padding-top: 60mm;
    padding-bottom: 20mm;
    text-align: center;
  }
  .vol-title {
    font-size: 22pt;
    font-weight: 700;
    letter-spacing: 0.06em;
  }
  .vol-desc {
    margin-top: 8mm;
    color: rgb(82, 82, 91);
    font-size: 11pt;
  }
  .chapter {
    margin-bottom: 10mm;
  }
  .chapter-next {
    break-before: page;
    page-break-before: always;
  }
  .ch-title {
    font-size: 15pt;
    font-weight: 700;
    margin: 0 0 8mm;
    padding-bottom: 2.5mm;
    border-bottom: 1px solid rgb(228, 228, 231);
  }
  .ch-body p {
    margin: 0 0 0.45em;
    white-space: pre-wrap;
    text-align: justify;
  }
  .ch-body p.gap {
    margin: 0;
    line-height: 0.85;
  }
</style>
</head>
<body>
  <section class="cover">
    <h1>${escapeHtml(bookTitle)}</h1>
    <div class="cover-stats">共 ${totalChapters} 章 · 约 ${totalWords.toLocaleString()} 字</div>
    ${intro ? `<div class="cover-intro">${escapeHtml(intro)}</div>` : ''}
  </section>
  ${tocHtml}
  ${bodyHtml}
</body>
</html>`
}
