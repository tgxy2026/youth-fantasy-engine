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
})
