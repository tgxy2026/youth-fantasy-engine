/**
 * 零依赖 .epub 抽取为 Markdown（4.0.6 · T1.2）
 *
 * 复用 `zipReader.ts` 解包，按 EPUB 规范：
 *   META-INF/container.xml → .opf manifest & spine 顺序 → 逐章 XHTML 转 Markdown。
 *
 * 安全上限：
 *   - 压缩包体积上限 80 MB
 *   - 总解压字节上限 50 MB（防 zip bomb）
 *   - 最多 1000 个 spine 章节
 *   - 检测到 encryption.xml（DRM/加密）给出清晰中文提示，不静默返回空串
 */
import {
  DEFAULT_MAX_TOTAL_BYTES,
  listZipEntries,
  readZipEntryBytes,
  readZipEntryText,
  type ZipEntry,
} from '@/lib/storage/zipReader'
import { decodeXmlEntities } from '@/lib/storage/docxImport'
import { htmlToMarkdown } from '@/lib/storage/htmlToMarkdown'

export interface EpubText {
  title: string
  text: string
  chapters: number
  skipped: string[]
}

const MAX_EPUB_FILE_BYTES = 80 * 1024 * 1024
const MAX_SPINE_ITEMS = 1000

const FONT_OBFUSCATION_ALGS = new Set([
  'http://www.idpf.org/2008/embedding',
  'http://ns.adobe.com/pdf/enc#RC',
])
const UTF8_DEC = new TextDecoder('utf-8')

function normalizeZipPath(baseDir: string, href: string): string {
  const rawSeg = href.split('#')[0].split('?')[0]
  let decoded = rawSeg
  try {
    decoded = decodeURIComponent(rawSeg)
  } catch {
    decoded = rawSeg
  }
  const cleanHref = decoded.replace(/\\/g, '/')
  const joined = cleanHref.startsWith('/') ? cleanHref.slice(1) : (baseDir ? `${baseDir}/${cleanHref}` : cleanHref)
  const parts = joined.split('/')
  const out: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  return out.join('/')
}

function getAttr(tag: string, name: string): string {
  const re = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i')
  const m = tag.match(re)
  return decodeXmlEntities((m?.[2] ?? m?.[3] ?? '').trim())
}

function hasNonFontEncryption(encXml: string): boolean {
  const blocks = encXml.match(/<(?:\w+:)?EncryptedData\b[\s\S]*?<\/(?:\w+:)?EncryptedData>/gi) ?? []
  if (blocks.length === 0) return /<(?:\w+:)?EncryptedData\b/i.test(encXml)
  for (const b of blocks) {
    const algMatch = b.match(/<(?:\w+:)?EncryptionMethod\b[^>]*>/i)?.[0] ?? ''
    const alg = getAttr(algMatch, 'Algorithm')
    if (!FONT_OBFUSCATION_ALGS.has(alg)) return true
  }
  return false
}

function parseOpf(opfXml: string): { title: string; manifest: Map<string, { href: string; mediaType: string }>; spine: string[] } {
  const titleMatch = opfXml.match(/<(?:\w+:)?title\b[^>]*>([\s\S]*?)<\/(?:\w+:)?title>/i)
  const title = decodeXmlEntities((titleMatch?.[1] ?? '').replace(/<[^>]+>/g, '').trim())

  const manifest = new Map<string, { href: string; mediaType: string }>()
  const itemRe = /<(?:\w+:)?item\b[^>]*>/gi
  let m: RegExpExecArray | null
  while ((m = itemRe.exec(opfXml))) {
    const id = getAttr(m[0], 'id')
    const href = getAttr(m[0], 'href')
    const mediaType = getAttr(m[0], 'media-type')
    if (id && href) manifest.set(id, { href, mediaType })
  }

  const spine: string[] = []
  const itemRefRe = /<(?:\w+:)?itemref\b[^>]*>/gi
  while ((m = itemRefRe.exec(opfXml))) {
    const idref = getAttr(m[0], 'idref')
    const linear = getAttr(m[0], 'linear')
    if (idref && linear.toLowerCase() !== 'no') spine.push(idref)
  }

  return { title, manifest, spine }
}

/** 读取 .epub 字节并抽取为 Markdown */
export async function readEpubText(data: ArrayBuffer | Uint8Array): Promise<EpubText> {
  const buf = data instanceof Uint8Array ? data : new Uint8Array(data)
  if (buf.byteLength < 22) throw new Error('文件太小，不是有效的 .epub')
  if (buf.byteLength > MAX_EPUB_FILE_BYTES) {
    throw new Error('EPUB 文件超过 80 MB 安全上限，请拆分后再导入')
  }
  if (!(buf[0] === 0x50 && buf[1] === 0x4b)) {
    throw new Error('这不是有效的 .epub 文件（缺少 ZIP 文件头）')
  }

  const entries = listZipEntries(buf).filter(e => !e.name.endsWith('/'))
  const byName = new Map<string, ZipEntry>()
  const byLower = new Map<string, ZipEntry>()
  for (const e of entries) {
    const norm = e.name.replace(/\\/g, '/')
    byName.set(norm, e)
    byLower.set(norm.toLowerCase(), e)
  }
  const findEntry = (p: string) => byName.get(p) ?? byLower.get(p.toLowerCase())

  // 严格检测 DRM 加密：仅放行标准字体混淆（IDPF / Adobe），读取失败或混有内容加密一律拒绝
  const encEntry = findEntry('META-INF/encryption.xml')
  if (encEntry) {
    const encXml = await readZipEntryText(buf, encEntry, { formatLabel: 'epub' })
    if (hasNonFontEncryption(encXml)) {
      throw new Error('该 .epub 带有 DRM 加密保护，暂不支持直接导入')
    }
  }

  const containerEntry = findEntry('META-INF/container.xml')
  if (!containerEntry) {
    throw new Error('epub 缺少 META-INF/container.xml（文件可能损坏）')
  }
  const containerXml = await readZipEntryText(buf, containerEntry, { formatLabel: 'epub' })
  const rootfileTag = containerXml.match(/<(?:\w+:)?rootfile\b[^>]*>/i)?.[0] ?? ''
  const rawOpfPath = getAttr(rootfileTag, 'full-path')
  if (!rawOpfPath) {
    throw new Error('epub 的 container.xml 中未找到 .opf 路径')
  }
  const opfPath = normalizeZipPath('', rawOpfPath)
  const opfEntry = findEntry(opfPath)
  if (!opfEntry) {
    throw new Error(`epub 找不到清单文件：${opfPath}`)
  }

  const opfXml = await readZipEntryText(buf, opfEntry, { formatLabel: 'epub' })
  const { title, manifest, spine } = parseOpf(opfXml)
  const opfDir = opfEntry.name.includes('/') ? opfEntry.name.slice(0, opfEntry.name.lastIndexOf('/')) : ''

  if (spine.length === 0) {
    throw new Error('epub 中没有可读取的正文章节（spine 为空）')
  }

  let totalBytes = 0
  let missingCount = 0
  const sections: string[] = []
  const skipped: string[] = []
  const maxItems = Math.min(spine.length, MAX_SPINE_ITEMS)
  if (spine.length > MAX_SPINE_ITEMS) skipped.push(`超出 ${MAX_SPINE_ITEMS} 章上限的部分`)

  for (let i = 0; i < maxItems; i++) {
    const item = manifest.get(spine[i])
    if (!item) { missingCount++; continue }
    const mt = item.mediaType.toLowerCase()
    if (mt && !/html|xml/.test(mt)) continue
    const targetPath = normalizeZipPath(opfDir, item.href)
    const entry = findEntry(targetPath)
    if (!entry) { missingCount++; continue }
    const remain = DEFAULT_MAX_TOTAL_BYTES - totalBytes
    if (remain <= 0) {
      skipped.push('超出 50 MB 解压上限的后续章节')
      break
    }
    const rawBytes = await readZipEntryBytes(buf, entry, { maxBytes: remain, formatLabel: 'epub' })
    totalBytes += rawBytes.byteLength
    const rawHtml = UTF8_DEC.decode(rawBytes)
    const md = htmlToMarkdown(rawHtml)
    if (md.trim()) sections.push(md.trim())
  }
  if (missingCount > 0) skipped.push(`${missingCount} 个缺失章节条目`)

  if (sections.length === 0) {
    throw new Error('epub 中未提取到有效正文内容')
  }

  if (entries.some(e => /\.(png|jpe?g|gif|webp|svg)$/i.test(e.name))) {
    skipped.push('插图/封面图片')
  }

  return {
    title,
    text: sections.join('\n\n'),
    chapters: sections.length,
    skipped,
  }
}

/** 是否为 .epub 文件名 */
export function isEpubFileName(name: string): boolean {
  return /\.epub$/i.test(name)
}
