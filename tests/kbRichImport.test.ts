import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { listZipEntries, readZipEntryText } from '@/lib/storage/zipReader'
import { htmlToMarkdown, isRichHtmlFragment } from '@/lib/storage/htmlToMarkdown'
import { readEpubText } from '@/lib/storage/epubImport'
import { splitByHeadings } from '@/lib/search/kbSplit'

/** 最小 store-only (method 0) ZIP 构造器，仅供单测 */
function buildStoredZip(files: { name: string; content: string }[]): Uint8Array {
  const enc = new TextEncoder()
  const locals: Uint8Array[] = []
  const centrals: Uint8Array[] = []
  let offset = 0

  for (const f of files) {
    const nameBuf = enc.encode(f.name)
    const dataBuf = enc.encode(f.content)

    const local = new Uint8Array(30 + nameBuf.length + dataBuf.length)
    const ldv = new DataView(local.buffer)
    ldv.setUint32(0, 0x04034b50, true)
    ldv.setUint16(4, 20, true)
    ldv.setUint16(6, 0, true) // flags
    ldv.setUint16(8, 0, true) // method 0 (stored)
    ldv.setUint32(18, dataBuf.length, true) // compSize
    ldv.setUint32(22, dataBuf.length, true) // uncompSize
    ldv.setUint16(26, nameBuf.length, true)
    local.set(nameBuf, 30)
    local.set(dataBuf, 30 + nameBuf.length)
    locals.push(local)

    const cen = new Uint8Array(46 + nameBuf.length)
    const cdv = new DataView(cen.buffer)
    cdv.setUint32(0, 0x02014b50, true)
    cdv.setUint16(4, 20, true)
    cdv.setUint16(6, 20, true)
    cdv.setUint16(8, 0, true)
    cdv.setUint16(10, 0, true)
    cdv.setUint32(20, dataBuf.length, true)
    cdv.setUint32(24, dataBuf.length, true)
    cdv.setUint16(28, nameBuf.length, true)
    cdv.setUint32(42, offset, true)
    cen.set(nameBuf, 46)
    centrals.push(cen)

    offset += local.length
  }

  const cenSize = centrals.reduce((s, b) => s + b.length, 0)
  const eocd = new Uint8Array(22)
  const edv = new DataView(eocd.buffer)
  edv.setUint32(0, 0x06054b50, true)
  edv.setUint16(8, files.length, true)
  edv.setUint16(10, files.length, true)
  edv.setUint32(12, cenSize, true)
  edv.setUint32(16, offset, true)

  const total = offset + cenSize + eocd.length
  const out = new Uint8Array(total)
  let p = 0
  for (const b of locals) { out.set(b, p); p += b.length }
  for (const b of centrals) { out.set(b, p); p += b.length }
  out.set(eocd, p)
  return out
}

test('zipReader 被 docxImport 与 epubImport 共享复用，无重复实现', async () => {
  const docxSrc = fs.readFileSync(path.resolve('src/lib/storage/docxImport.ts'), 'utf8')
  const epubSrc = fs.readFileSync(path.resolve('src/lib/storage/epubImport.ts'), 'utf8')
  assert.match(docxSrc, /from '@\/lib\/storage\/zipReader'/)
  assert.match(epubSrc, /from '@\/lib\/storage\/zipReader'/)
  assert.doesNotMatch(docxSrc, /function listEntries\(/, 'docxImport 不应再保留重复 listEntries')

  const zip = buildStoredZip([{ name: 'hello.txt', content: '你好世界' }])
  const entries = listZipEntries(zip)
  assert.equal(entries.length, 1)
  assert.equal(await readZipEntryText(zip, entries[0]), '你好世界')
})

test('htmlToMarkdown 剥离 script/style/nav 且不含 dangerouslySetInnerHTML / innerHTML', () => {
  const src = fs.readFileSync(path.resolve('src/lib/storage/htmlToMarkdown.ts'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
  assert.doesNotMatch(src, /dangerouslySetInnerHTML/)
  assert.doesNotMatch(src, /\.innerHTML\s*=/)

  const dirty = `
    <nav>菜单链接</nav>
    <script>alert('xss')</script>
    <style>.a{color:red}</style>
    <svg/>
    <h1>设定总纲</h1>
    <p>主角是<strong>林晚</strong>。</p>
    <ul><li>能力一</li><li>能力二</li></ul>
    <script>unclosedAlert(2)
  `
  assert.equal(isRichHtmlFragment(dirty), true)
  const md = htmlToMarkdown(dirty)
  assert.match(md, /# 设定总纲/)
  assert.match(md, /\*\*林晚\*\*/)
  assert.match(md, /- 能力一/)
  assert.doesNotMatch(md, /alert\('xss'\)/)
  assert.doesNotMatch(md, /unclosedAlert/)
  assert.doesNotMatch(md, /color:red/)
  assert.doesNotMatch(md, /菜单链接/)
})

test('readEpubText 按 spine 顺序抽取章节并拒绝 DRM 加密包', async () => {
  const epub = buildStoredZip([
    {
      name: 'META-INF/container.xml',
      content: '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>',
    },
    {
      name: 'OEBPS/content.opf',
      content: `
        <package><metadata><dc:title>测试设定书</dc:title></metadata>
        <manifest>
          <item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
          <item id="c2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
        </manifest>
        <spine><itemref idref="c2"/><itemref idref="c1"/></spine></package>
      `,
    },
    { name: 'OEBPS/ch1.xhtml', content: '<html><body><h1>第一章</h1><p>世界诞生。</p></body></html>' },
    { name: 'OEBPS/ch2.xhtml', content: '<html><body><h1>序章</h1><p>星海纪元。</p></body></html>' },
  ])
  const parsed = await readEpubText(epub)
  assert.equal(parsed.title, '测试设定书')
  assert.equal(parsed.chapters, 2)
  assert.ok(parsed.text.indexOf('序章') < parsed.text.indexOf('第一章'), '必须遵循 spine 顺序')

  const drmEpub = buildStoredZip([
    { name: 'META-INF/encryption.xml', content: '<encryption><EncryptedData><EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/></EncryptedData><EncryptedData><EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/></EncryptedData></encryption>' },
    { name: 'META-INF/container.xml', content: '<container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>' },
  ])
  await assert.rejects(() => readEpubText(drmEpub), /DRM/)

  // 4.0.6 审计回归：XML 实体解码与含非法 % 字符路径不得崩
  const entityEpub = buildStoredZip([
    { name: 'META-INF/container.xml', content: '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>' },
    {
      name: 'OEBPS/content.opf',
      content: '<package><metadata><dc:title>A &amp; B</dc:title></metadata><manifest><item id="c1" href="100%&amp;.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>',
    },
    { name: 'OEBPS/100%&.xhtml', content: '<html><body><p>正文成功</p></body></html>' },
  ])
  const entRes = await readEpubText(entityEpub)
  assert.equal(entRes.title, 'A & B')
  assert.match(entRes.text, /正文成功/)
})

test('splitByHeadings 识别 Markdown 与中文章节标题并忽略代码块内井号', () => {
  const md = [
    '# 世界观 ##',
    '这里有魔法。',
    '```',
    '# 不是标题',
    '```',
    '## 势力格局',
    '### 帝国',
    '两大帝国对峙。',
    '第一章 序幕',
    '故事开始于雨夜。',
  ].join('\n')
  const chunks = splitByHeadings(md, '默认')
  assert.equal(chunks.length, 3)
  assert.equal(chunks[0].title, '世界观')
  assert.equal(chunks[1].title, '帝国')
  assert.equal(chunks[2].title, '第一章 序幕')
  assert.ok(chunks[0].chars > 0)
})
