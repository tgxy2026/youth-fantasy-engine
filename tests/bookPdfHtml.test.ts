import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildBookPdfHtml } from '@/lib/storage/bookPdfHtml'
import type { Chapter, Volume } from '@/lib/types'

const vols: Volume[] = [
  { id: 'v1', projectId: 'p1', order: 0, title: '第一卷 <星起>', description: '卷简介 & 测试', createdAt: 1 },
  { id: 'v2', projectId: 'p1', order: 1, title: '第二卷 终章', description: '', createdAt: 2 },
]

const chs: Chapter[] = [
  { id: 'c1', projectId: 'p1', volumeId: 'v1', order: 0, title: '第一章 <script>alert(1)</script>', content: '　　这是缩进段落。\n\n第二段含 <b>标签</b>。', wordCount: 20, summary: '', status: '完稿', createdAt: 1, updatedAt: 1 },
  { id: 'c2', projectId: 'p1', volumeId: 'v1', order: 1, title: '空章节', content: '   \u3000  ', wordCount: 0, summary: '', status: '草稿', createdAt: 2, updatedAt: 2 },
  { id: 'c3', projectId: 'p1', volumeId: 'v2', order: 0, title: '第二卷第一章', content: '　　新卷正文。', wordCount: 5, summary: '', status: '完稿', createdAt: 3, updatedAt: 3 },
]

test('buildBookPdfHtml 严格转义 XSS、跳过空章、保留全角缩进与分卷分页', () => {
  const html = buildBookPdfHtml(vols, chs, {
    bookTitle: '测试书名 <img src=x onerror=alert(1)>',
    intro: '简介含 <script>bad()</script>',
    includeToc: true,
    includeVolumeTitle: true,
  })

  // 严格转义
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/)
  assert.doesNotMatch(html, /<img src=x/)
  assert.doesNotMatch(html, /<script>bad\(\)<\/script>/)
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.match(html, /&lt;星起&gt;/)
  assert.match(html, /卷简介 &amp; 测试/)

  // 跳过空章
  assert.doesNotMatch(html, /空章节/)
  assert.match(html, /共 2 章/)

  // 保留全角首行缩进
  assert.match(html, /<p>　　这是缩进段落。<\/p>/)

  // 分卷分页 CSS 存在
  assert.match(html, /@page/)
  assert.match(html, /break-before:\s*page/)
  assert.match(html, /class="vol-page page-break"/)

  // 4.0.6 审计回归：NaN 参数安全回退 + 孤儿章在目录中也保留「未分卷章节」
  const htmlWithOrphan = buildBookPdfHtml(
    vols,
    [...chs, { id: 'c4', projectId: 'p1', volumeId: 'missing-vol', order: 0, title: '番外孤儿', content: '　　番外。', wordCount: 2, summary: '', status: '完稿', createdAt: 4, updatedAt: 4 }],
    { bookTitle: '测试', fontSizePt: Number.NaN, lineHeight: Number.NaN },
  )
  assert.doesNotMatch(htmlWithOrphan, /NaN/)
  assert.match(htmlWithOrphan, /<div class="toc-vol">未分卷章节<\/div>/)
})

test('buildBookPdfHtml 合集同题去重：篇目与唯一小节同名时目录/正文只留篇目标题', () => {
  const vEssay: Volume[] = [{ id: 'p-a', projectId: 'p1', order: 0, title: '秋日', description: '', createdAt: 1 }]
  const cEssay: Chapter[] = [
    { id: 'c-a', projectId: 'p1', volumeId: 'p-a', order: 0, title: '秋日', content: '　　秋天正文。', wordCount: 5, summary: '', status: '完稿', createdAt: 1, updatedAt: 1 },
  ]
  const plain = buildBookPdfHtml(vEssay, cEssay, { bookTitle: '散文集', includeToc: true, includeVolumeTitle: true })
  const dedup = buildBookPdfHtml(vEssay, cEssay, { bookTitle: '散文集', includeToc: true, includeVolumeTitle: true, dedupeTitleAcrossVolume: true })
  assert.equal((plain.match(/class="ch-title"/g) || []).length, 1)
  assert.equal((plain.match(/<div class="toc-ch">/g) || []).length, 1)
  assert.equal((dedup.match(/class="ch-title"/g) || []).length, 0)
  assert.equal((dedup.match(/<div class="toc-ch">/g) || []).length, 0)
  assert.match(dedup, /<div class="toc-vol">秋日<\/div>/)
  assert.match(dedup, /<div class="vol-title">秋日<\/div>/)
  assert.match(dedup, /秋天正文。/)

  // 多小节篇目即使某个小节与篇目同名，也应保留全部小节标题（不能误删目录或正文标题）
  const cMulti: Chapter[] = [
    ...cEssay,
    { id: 'c-b', projectId: 'p1', volumeId: 'p-a', order: 1, title: '晚风', content: '　　晚风正文。', wordCount: 5, summary: '', status: '完稿', createdAt: 2, updatedAt: 2 },
  ]
  const multi = buildBookPdfHtml(vEssay, cMulti, { bookTitle: '散文集', includeToc: true, includeVolumeTitle: true, dedupeTitleAcrossVolume: true })
  assert.equal((multi.match(/class="ch-title"/g) || []).length, 2)
  assert.equal((multi.match(/<div class="toc-ch">/g) || []).length, 2)
})
