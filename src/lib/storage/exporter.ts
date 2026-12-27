/**
 * 导出增强（v1.3）
 * - TXT 整书 / 单卷 / 单章（原有，参考橙瓜码字）
 * - Markdown 整书
 * - 平台粘贴版（干净纯文本，适配起点 / 番茄等网文平台粘贴）
 * - 设定集导出（汇总全部世界观 / 人物 / 设定表为一份 Markdown）
 * - EPUB / DOCX（依赖零依赖的极简 ZIP 打包器，见 zip.ts）
 */
import type { Volume, Chapter } from '@/lib/types'
import * as db from '@/lib/db'
import { TABS } from '@/lib/schema'
import { isInternalFieldKey, isWorldSetTab, isParallelSetTab, splitActive } from '@/lib/world/worldSets'
import { ZipBuilder, downloadBlob } from '@/lib/storage/zip'
import { flattenAll } from '@/lib/outline/chapterSeq'
import { runComputeTask } from '@/lib/workers/computeBridge'
import {
  renderBookToMarkdown, renderBookToPlatformText, renderChaptersToTxt,
  splitExportParagraphs as splitParagraphs,
} from '@/lib/workers/computeKernel'
import { isAtlasTab } from '@/lib/atlas/schema'
import { loadAtlasSchema } from '@/lib/atlas/persistence'
import { formatCustomValue } from '@/lib/atlas/values'
import { resolveModuleCustomFields, supportsModuleCustomFields } from '@/lib/forms/customFields'
import { loadAliasesFor } from '@/lib/settings/fieldAlias'
import { isTemplateTab } from '@/lib/templates/eligible'
import { loadTemplateDef } from '@/lib/templates/store'
import { resolveTemplateForTab } from '@/lib/templates/resolve'
import { tableFieldsOf } from '@/lib/templates/consumers'

/** 文本下载（带 UTF-8 BOM，Windows 记事本/Excel 打开不乱码）；仅本模块内部使用 */
function downloadFile(filename: string, content: string) {
  downloadBlob(filename, new Blob(['\uFEFF' + content], { type: 'text/plain;charset=utf-8' }))
}

function sanitize(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_')
}

// ============ TXT（原有） ============
export function chaptersToTxt(chapters: Chapter[], volumes: Volume[]): string {
  return renderChaptersToTxt(chapters, volumes)
}

export function exportWholeBook(projectName: string, volumes: Volume[], chapters: Chapter[]) {
  const head = `${projectName}\n\n`
  downloadFile(sanitize(`${projectName}-全书.txt`), head + chaptersToTxt(chapters, volumes))
}

export function exportVolume(projectName: string, vol: Volume, chapters: Chapter[]) {
  const chs = chapters.filter(c => c.volumeId === vol.id).sort((a, b) => a.order - b.order)
  downloadFile(sanitize(`${projectName}-${vol.title}.txt`), `${projectName} · ${vol.title}\n\n` + chaptersToTxt(chs, [vol]))
}

export function exportChapter(projectName: string, ch: Chapter) {
  downloadFile(sanitize(`${projectName}-${ch.title}.txt`), `${ch.title}\n\n${ch.content || '（本章暂无内容）'}\n`)
}

// ============ Markdown 整书 ============

/** 整书 Markdown 正文（纯计算、不触发下载 —— 导出便于单测断言缩进等格式约定） */
export interface MarkdownOptions {
  /** 标题层级整体下移：0（默认）= # 书 / ## 卷 / ### 章；1 = ## 书 / ### 卷 / #### 章，上限 3。用于把导出稿并进别的文档时避免层级冲突 */
  headingOffset?: 0 | 1 | 2 | 3
  /** 4.1.0 合集：小节标题与所属篇目同名时省去重复的小节标题（默认 false，普通项目零变化） */
  dedupeTitleAcrossVolume?: boolean
}

export function bookToMarkdown(projectName: string, volumes: Volume[], chapters: Chapter[], opts: MarkdownOptions = {}): string {
  return renderBookToMarkdown(projectName, volumes, chapters, opts)
}

export async function exportBookMDAsync(projectName: string, volumes: Volume[], chapters: Chapter[], opts: MarkdownOptions = {}): Promise<void> {
  const md = await runComputeTask('export:renderBook', {
    format: 'md',
    projectName,
    volumes,
    chapters,
    headingOffset: opts.headingOffset,
    dedupeTitleAcrossVolume: opts.dedupeTitleAcrossVolume,
  })
  downloadFile(sanitize(`${projectName}-全书.md`), md)
}

/** Markdown → 可读纯文本（给「粘贴版附设定集」用）：去掉行首 # 与加粗星号，其余原样 */
function markdownToPlain(md: string): string {
  return md
    .split('\n')
    .map(l => l.replace(/^#{1,6}\s+/, '').replace(/\*\*/g, ''))
    .join('\n')
}

// ============ 段落切分（TXT / MD / 平台粘贴 / EPUB / DOCX 共用口径） ============

/**
 * EPUB 专用：HTML 会把**连续半角空格**折叠成一个、Tab 直接吃掉，
 * 行首缩进得靠 `&nbsp;` 才能如实呈现（全角空格「　」不折叠，原样即可）。
 */
function indentToNbsp(line: string): string {
  return line.replace(/^[ \t]+/, m => m.replace(/\t/g, '    ').replace(/ /g, '&nbsp;'))
}

// ============ 平台粘贴版（干净纯文本 · C6 · 2.4.2 可配置格式） ============

/**
 * 平台粘贴版格式选项。全都有默认值 —— 不传时行为与 2.4.1 完全一致（老调用零回归）。
 */
export interface PlatformTextOptions {
  chapterTitle?: 'as-is' | 'numbered' | 'none'
  paragraphGap?: 'blank' | 'compact'
  includeVolumeTitle?: boolean
  /** 4.1.0 合集：小节标题与所属篇目同名时省去重复标题（需同时保留篇目标题；默认 false） */
  dedupeTitleAcrossVolume?: boolean
}

/** 平台粘贴版正文（纯计算、不触发下载 —— 同样为了可单测） */
export function bookToPlatformText(volumes: Volume[], chapters: Chapter[], opts: PlatformTextOptions = {}): string {
  return renderBookToPlatformText(volumes, chapters, opts)
}

export async function exportBookPlatformText(
  projectName: string,
  volumes: Volume[],
  chapters: Chapter[],
  opts: PlatformTextOptions = {},
  includeAppendix = false,
): Promise<void> {
  let text = await runComputeTask('export:renderBook', {
    format: 'platform',
    projectName,
    volumes,
    chapters,
    platformOpts: opts,
  })
  if (includeAppendix) {
    const compendium = markdownToPlain(await buildSettingCompendium(projectName))
    text += `\n\n${'═'.repeat(20)}\n附录 · 设定集\n${'═'.repeat(20)}\n\n${compendium}`
  }
  downloadFile(sanitize(`${projectName}-粘贴版.txt`), text)
}

// ============ EPUB ============
function escapeXml(s: string): string {
  return s.replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]!))
}
function contentToXhtml(text: string): string {
  const paras = splitParagraphs(text)
  if (paras.length === 0) return '<p>（本章暂无内容）</p>'
  // 行首半角空白转 &nbsp;，否则 HTML 会把缩进折叠掉、导出后看不出来（A5）
  return paras.map(p => `<p>${escapeXml(indentToNbsp(p))}</p>`).join('')
}

/** 生成符合 urn:uuid: 规范的版本 4 UUID（EPUB 的 dc:identifier 必须是真 UUID，不能拿书名硬塞） */
function uuidV4(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0
    const v = c === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

/**
 * 3.7.0 · W8·F1：EPUB 的章节平铺顺序（含未分卷章兜底）。
 * 🔴 原先 exportEPUB 只遍历 volumes，未分卷章会被**静默丢掉**（TXT/MD 早有兜底）。
 */
export function epubChapterOrder(volumes: Volume[], chapters: Chapter[]): Chapter[] {
  // 🔴 结构闸：禁止手写「全书平铺 / 孤儿章判定」—— 一律走 chapterSeq.flattenAll（含孤儿垫底）
  return flattenAll(volumes, chapters)
}

export function exportEPUB(projectName: string, volumes: Volume[], chapters: Chapter[]) {
  const zip = new ZipBuilder()
  zip.add('mimetype', 'application/epub+zip')
  zip.add('META-INF/container.xml',
    '<?xml version="1.0"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">\n<rootfiles>\n<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>\n</rootfiles>\n</container>')

  let manifest = ''
  let spine = ''
  let nav = ''
  let order = 1
  /**
   * 3.7.0 · W8·F1：EPUB 的章节顺序真源 —— 卷内按卷序/章序，**未分卷章垫底**。
   * 与 TXT/MD 的兜底口径一致；导出与单测共用这一个函数，避免两处各写一套又漂。
   */
  for (const ch of epubChapterOrder(volumes, chapters)) {
    const id = `c${order}`
    const xhtml = `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${escapeXml(ch.title)}</title></head><body><h1>${escapeXml(ch.title)}</h1>${contentToXhtml(ch.content)}</body></html>`
    zip.add(`OEBPS/${id}.xhtml`, xhtml)
    manifest += `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>\n`
    spine += `<itemref idref="${id}"/>\n`
    nav += `<li><a href="${id}.xhtml">${escapeXml(ch.title)}</a></li>\n`
    order++
  }

  const opf = `<?xml version="1.0" encoding="utf-8"?>\n<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">\n<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">\n<dc:identifier id="bookid">urn:uuid:${uuidV4()}</dc:identifier>\n<dc:title>${escapeXml(projectName)}</dc:title>\n<dc:language>zh</dc:language>\n</metadata>\n<manifest>\n<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>\n${manifest}</manifest>\n<spine>\n${spine}</spine>\n</package>`
  zip.add('OEBPS/content.opf', opf)
  zip.add('OEBPS/nav.xhtml',
    `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${escapeXml(projectName)}</title></head><body><nav epub:type="toc"><ol>${nav}</ol></nav></body></html>`)

  const blob = new Blob([zip.build() as BlobPart], { type: 'application/epub+zip' })
  downloadBlob(sanitize(`${projectName}.epub`), blob)
}

// ============ DOCX ============

/**
 * DOCX 排版选项（E2 · 2.6.2）。
 *
 * 🔴 **零变化红线**：`layout` 为 undefined 时，exportDOCX 走与旧版**完全相同**的渲染路径
 *    （标题只有加粗、正文无任何 rPr / pPr）——这是结构性保证（空 opts 不生成节点），
 *    不是「默认值恰好等于现状」。传了 layout 才开始附加样式。
 */
/** 4.1.0 合集：DOCX 导出附加选项（不影响默认排版行为） */
export interface DocxExportOptions {
  /** 小节标题与所属篇目同名时省去重复的小节标题 */
  dedupeTitleAcrossVolume?: boolean
}

export interface DocxLayoutOptions {
  /** 正文字号（pt）：12 = 小四（投稿默认），10.5 = 五号，14 = 四号 */
  fontSizePt: number
  /** 正文对齐：'left'（不写 jc，Word 默认即左对齐）| 'justify'（两端对齐） */
  align: 'left' | 'justify'
  /** 首行缩进字符数：2 = 缩进两字，0 = 不缩进 */
  firstLineChars: number
  /** 行距倍数：1 = 单倍（不写 spacing，与现状一致），1.5 = 1.5 倍 */
  lineSpacing: 1 | 1.5
  /** 正文中文字体（标题恒黑体） */
  bodyFont: string
}

interface DocxRunOpts { bold?: boolean; halfPt?: number; font?: string }
interface DocxParaOpts { align?: 'left' | 'justify' | 'center'; firstLineChars?: number; fontSizePt?: number; lineSpacing?: 1 | 1.5 }

/** rPr 子元素顺序按 OOXML schema（CT_RPr）：rFonts → b → sz → szCs。全空不生成节点（零变化红线）。 */
function docxRPr(o: DocxRunOpts): string {
  if (!o.bold && !o.halfPt && !o.font) return ''
  const parts: string[] = []
  if (o.font) parts.push(`<w:rFonts w:ascii="${o.font}" w:eastAsia="${o.font}" w:hAnsi="${o.font}"/>`)
  if (o.bold) parts.push('<w:b/>')
  if (o.halfPt) {
    parts.push(`<w:sz w:val="${o.halfPt}"/>`)
    parts.push(`<w:szCs w:val="${o.halfPt}"/>`)
  }
  return `<w:rPr>${parts.join('')}</w:rPr>`
}

function docxRun(text: string, opts: DocxRunOpts = {}): string {
  const t = escapeXml(text)
  const rPr = docxRPr(opts)
  return rPr
    ? `<w:r>${rPr}<w:t xml:space="preserve">${t}</w:t></w:r>`
    : `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`
}

/**
 * pPr 子元素顺序按 OOXML schema（CT_PPrBase）：spacing → ind → jc。全空不生成节点（零变化红线）。
 * - 行距：w:line = 240 × 倍数 + lineRule="auto"（倍数行距）；单倍**不写**（与现状一致）
 * - 首行缩进**双写**：w:firstLineChars（Word / WPS 认，单位 1/100 字符，随字号自适应）
 *   + w:firstLine（twips = pt × 20 × 字符数，给不认 Chars 的阅读器兜底）
 * - 对齐：'left' 不写（Word 默认即左对齐，与现状一致）
 */
function docxPPr(o: DocxParaOpts): string {
  const parts: string[] = []
  if (o.lineSpacing && o.lineSpacing !== 1) {
    parts.push(`<w:spacing w:line="${Math.round(240 * o.lineSpacing)}" w:lineRule="auto"/>`)
  }
  if (o.firstLineChars && o.firstLineChars > 0) {
    const twips = Math.round((o.fontSizePt ?? 12) * 20 * o.firstLineChars)
    parts.push(`<w:ind w:firstLine="${twips}" w:firstLineChars="${o.firstLineChars * 100}"/>`)
  }
  if (o.align === 'justify' || o.align === 'center') parts.push(`<w:jc w:val="${o.align}"/>`)
  return parts.length ? `<w:pPr>${parts.join('')}</w:pPr>` : ''
}

function docxPara(inner: string, opts: DocxParaOpts = {}): string {
  const pPr = docxPPr(opts)
  return pPr ? `<w:p>${pPr}${inner}</w:p>` : `<w:p>${inner}</w:p>`
}

/** DOCX 骨架四件套（Content_Types / rels / document rels / 空壳 styles）—— 全书与投稿稿共用 */
function newDocxZip(): ZipBuilder {
  const zip = new ZipBuilder()
  zip.add('[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>')
  zip.add('_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
  zip.add('word/_rels/document.xml.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>')
  zip.add('word/styles.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"></w:styles>')
  return zip
}

function docxDocumentXml(body: string[]): string {
  return `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body.join('')}<w:sectPr/></w:body></w:document>`
}

function saveDocx(zip: ZipBuilder, body: string[], filename: string) {
  zip.add('word/document.xml', docxDocumentXml(body))
  downloadBlob(filename, new Blob([zip.build() as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }))
}

/**
 * 全书 DOCX 正文段组装（纯函数，测试直接断言产物；exportDOCX 负责打包下载）。
 * 有 layout 时：书名黑体 18pt 加粗居中，卷 / 章标题黑体 14pt 加粗左对齐，正文按选项。
 */
export function buildDocxBody(projectName: string, volumes: Volume[], chapters: Chapter[], layout?: DocxLayoutOptions, opts?: DocxExportOptions): string[] {
  const dedupe = opts?.dedupeTitleAcrossVolume === true
  const L = layout
  // 🔴 零变化红线：L 为 undefined 时三个样式对象全空 —— 生成的 XML 与旧版逐字节一致
  const bookRun: DocxRunOpts = L ? { bold: true, halfPt: 36, font: '黑体' } : { bold: true }   // 书名 18pt
  const headRun: DocxRunOpts = L ? { bold: true, halfPt: 28, font: '黑体' } : { bold: true }   // 卷 / 章标题 14pt
  const bodyRun: DocxRunOpts = L ? { halfPt: L.fontSizePt * 2, font: L.bodyFont } : {}
  const titlePara: DocxParaOpts = L ? { align: 'center' } : {}
  const bodyPara: DocxParaOpts = L
    ? { align: L.align, firstLineChars: L.firstLineChars, fontSizePt: L.fontSizePt, lineSpacing: L.lineSpacing }
    : {}

  const body: string[] = []
  body.push(docxPara(docxRun(projectName, bookRun), titlePara))
  for (const vol of volumes) {
    const chs = chapters.filter(c => c.volumeId === vol.id).sort((a, b) => a.order - b.order)
    if (chs.length === 0) continue
    body.push(docxPara(docxRun(vol.title, headRun)))
    for (const ch of chs) {
      const dup = dedupe && chs.length === 1 && (vol.title ?? '').trim() !== '' && (ch.title ?? '').trim() === (vol.title ?? '').trim()
      if (!dup) body.push(docxPara(docxRun(ch.title, headRun)))
      // 与 TXT / 平台粘贴版同一口径：保留行首缩进（2.4.0 · A5）
      const paras = splitParagraphs(ch.content)
      for (const p of paras) body.push(docxPara(docxRun(p, bodyRun), bodyPara))
    }
  }
  return body
}

export function exportDOCX(projectName: string, volumes: Volume[], chapters: Chapter[], layout?: DocxLayoutOptions, opts?: DocxExportOptions) {
  saveDocx(newDocxZip(), buildDocxBody(projectName, volumes, chapters, layout, opts), sanitize(`${projectName}.docx`))
}

/** 投稿稿件输入（E2 · 2.6.2） */
export interface SubmissionDocxInput {
  /** 书名（黑体 22pt 加粗居中） */
  bookTitle: string
  /** 简介（空串 / 纯空白则跳过简介节） */
  intro: string
  /** 选定章节 id —— 输出按全书卷章顺序重排，与选择顺序无关 */
  chapterIds: string[]
  /** 排版选项（投稿稿必须带排版，调用方一般传「投稿标准」预设） */
  layout: DocxLayoutOptions
}

/**
 * 投稿稿件正文段组装（纯函数）：书名（大号居中）→ 简介 → 选定章节正文。
 * 结构约定：书名黑体二号（22pt）加粗居中；「简介」与各章标题黑体四号（14pt）加粗左对齐；
 * 正文按排版选项。未分卷的选定章节垫底（与 chaptersToTxt 的 orphan 口径一致）。
 */
export function buildSubmissionDocxBody(input: SubmissionDocxInput, volumes: Volume[], chapters: Chapter[]): string[] {
  const { bookTitle, intro, chapterIds, layout } = input
  const picked = new Set(chapterIds)
  // 🔴 走唯一真源（卷序 → 章序 → 孤儿章垫底），再按用户勾选过滤：
  //    原先手写版同样**没给卷排序**（volumes 顺序不作数），与导出 TXT 的口径不一致
  const ordered = flattenAll(volumes, chapters).filter(c => picked.has(c.id))

  const L = layout
  const titleRun: DocxRunOpts = { bold: true, halfPt: 44, font: '黑体' }   // 书名 22pt
  const headRun: DocxRunOpts = { bold: true, halfPt: 28, font: '黑体' }    // 简介 / 章标题 14pt
  const bodyRun: DocxRunOpts = { halfPt: L.fontSizePt * 2, font: L.bodyFont }
  const bodyPara: DocxParaOpts = {
    align: L.align, firstLineChars: L.firstLineChars, fontSizePt: L.fontSizePt, lineSpacing: L.lineSpacing,
  }

  const body: string[] = []
  body.push(docxPara(docxRun(bookTitle, titleRun), { align: 'center' }))
  if (intro.trim()) {
    body.push(docxPara(docxRun('简介', headRun)))
    for (const p of splitParagraphs(intro)) body.push(docxPara(docxRun(p, bodyRun), bodyPara))
  }
  for (const ch of ordered) {
    body.push(docxPara(docxRun(ch.title, headRun)))
    const paras = splitParagraphs(ch.content)
    for (const p of paras) body.push(docxPara(docxRun(p, bodyRun), bodyPara))
  }
  return body
}

export function exportSubmissionDocx(input: SubmissionDocxInput, volumes: Volume[], chapters: Chapter[]) {
  saveDocx(newDocxZip(), buildSubmissionDocxBody(input, volumes, chapters), sanitize(`${input.bookTitle}-投稿稿.docx`))
}

// ============ 设定集导出（汇总全部世界观 / 人物 / 设定） ============
function hasContent(data: Record<string, string>): boolean {
  return Object.values(data).some(v => v && v.trim())
}

export async function buildSettingCompendium(projectName: string): Promise<string> {
  const pid = db.getCurrentProjectId()
  const lines: string[] = [`# ${projectName} · 设定集`, '']

  for (const tab of TABS) {
    if (tab.type === 'form') {
      const [aliases, atlasLoaded] = await Promise.all([
        loadAliasesFor(pid, tab.id).catch(() => ({} as Record<string, string>)),
        supportsModuleCustomFields(tab) ? loadAtlasSchema(pid, tab.id).catch(() => null) : Promise.resolve(null),
      ])
      const customFields = atlasLoaded && !atlasLoaded.error
        ? resolveModuleCustomFields(atlasLoaded.config, { purpose: 'detail' })
        : []
      const modNames = new Set((tab.modules ?? []).map(m => m.name))

      if (isParallelSetTab(tab.id)) {
        const subs = await (pid ? db.getSubSetsFor(pid, tab.id) : db.getSubSets(tab.id)).catch(() => [])
        if (subs.length === 0) continue
        const { active } = splitActive(subs, await (pid ? db.getActiveSubIdsFor(pid, tab.id) : db.getActiveSubIds(tab.id)).catch(() => []))
        const isActive = new Set(active.map(s => s.id))
        lines.push(`## ${tab.name}`, '')
        for (const s of subs) {
          lines.push(`### ${s.name || '未命名'}（${isActive.has(s.id) ? '活跃' : '已完结'}）`, '')
          const d = s.data ?? {}
          for (const mod of tab.modules ?? []) {
            lines.push(`#### ${mod.name}`, '')
            for (const f of mod.fields) {
              const key = `${mod.name}::${f.name}`
              const v = d[key]
              if (v && v.trim()) lines.push(`- **${aliases[key] ?? f.name}**：${v}`)
            }
            for (const cf of customFields.filter(c => c.groupId === mod.name)) {
              const v = d[cf.key]
              const shown = v ? formatCustomValue(cf.customType ?? 'text', v, cf.unit) : ''
              if (shown) lines.push(`- **${cf.label}**：${shown}`)
            }
            lines.push('')
          }
          const extras = customFields.filter(c => !modNames.has(c.groupId))
          if (extras.some(cf => (d[cf.key] ?? '').trim())) {
            lines.push('#### 自定义字段', '')
            for (const cf of extras) {
              const v = d[cf.key]
              const shown = v ? formatCustomValue(cf.customType ?? 'text', v, cf.unit) : ''
              if (shown) lines.push(`- **${cf.label}**：${shown}`)
            }
            lines.push('')
          }
        }
        continue
      }
      const data = await (pid ? db.getFormDataFor(pid, tab.id) : db.getFormData(tab.id))
      const subs = isWorldSetTab(tab.id) ? await (pid ? db.getSubSetsFor(pid, tab.id) : db.getSubSets(tab.id)).catch(() => []) : []
      if (!hasContent(data) && subs.length === 0) continue
      const formSection = (d: Record<string, string>) => {
        for (const mod of tab.modules ?? []) {
          lines.push(`### ${mod.name}`, '')
          for (const f of mod.fields) {
            const key = `${mod.name}::${f.name}`
            const v = d[key]
            if (v && v.trim()) lines.push(`- **${aliases[key] ?? f.name}**：${v}`)
          }
          for (const cf of customFields.filter(c => c.groupId === mod.name)) {
            const v = d[cf.key]
            const shown = v ? formatCustomValue(cf.customType ?? 'text', v, cf.unit) : ''
            if (shown) lines.push(`- **${cf.label}**：${shown}`)
          }
          lines.push('')
        }
        const extras = customFields.filter(c => !modNames.has(c.groupId))
        if (extras.some(cf => (d[cf.key] ?? '').trim())) {
          lines.push('### 自定义字段', '')
          for (const cf of extras) {
            const v = d[cf.key]
            const shown = v ? formatCustomValue(cf.customType ?? 'text', v, cf.unit) : ''
            if (shown) lines.push(`- **${cf.label}**：${shown}`)
          }
          lines.push('')
        }
      }
      lines.push(`## ${tab.name}`, '')
      if (subs.length === 0) {
        formSection(data)
      } else {
        const { active } = splitActive(subs, await (pid ? db.getActiveSubIdsFor(pid, tab.id) : db.getActiveSubIds(tab.id)).catch(() => []))
        const isActive = new Set(active.map(s => s.id))
        lines.push('### 全书统一（母级）', '')
        formSection(data)
        for (const s of subs) {
          lines.push(`### 子世界 · ${s.name || '未命名'}（${isActive.has(s.id) ? '活跃' : '已完结'}）`, '')
          formSection(s.data ?? {})
        }
      }
    } else if (tab.type === 'table') {
      const rows = await (pid ? db.getTableRowsFor(pid, tab.id) : db.getTableRows(tab.id))
      if (!rows.length) continue
      const [aliases, def, atlasLoaded] = await Promise.all([
        loadAliasesFor(pid, tab.id).catch(() => ({} as Record<string, string>)),
        isTemplateTab(tab.id) ? loadTemplateDef(pid, tab.id).catch(() => null) : Promise.resolve(null),
        isAtlasTab(tab.id) ? loadAtlasSchema(pid, tab.id).catch(() => null) : Promise.resolve(null),
      ])
      const tpl = (def || isAtlasTab(tab.id))
        ? resolveTemplateForTab(tab, {
          ...(def ? { def } : {}),
          config: atlasLoaded && !atlasLoaded.error ? atlasLoaded.config : null,
          aliases,
          purpose: 'export',
          ignoreAppliesTo: true,
        })
        : null
      const projections = tpl ? tableFieldsOf(tpl) : null
      lines.push(`## ${tab.name}`, '')
      for (const r of rows) {
        const parts = projections
          ? projections.map(p => {
            const raw = r.data[p.key]
            if (!raw || !raw.trim()) return ''
            const shown = p.kind ? formatCustomValue(p.kind, raw, p.unit) : raw.trim()
            return shown ? `${p.label}：${shown}` : ''
          }).filter(Boolean)
          : Object.entries(r.data)
            .filter(([k, v]) => !k.startsWith('cf_') && v && v.trim())
            .map(([k, v]) => `${aliases[k] ?? k}：${v}`)
        if (parts.length) lines.push(`- ${parts.join('；')}`)
      }
      lines.push('')
    } else if (tab.type === 'card') {
      const records = await (pid ? db.getCardRecordsFor(pid, tab.id) : db.getCardRecords(tab.id))
      if (!records.length) continue
      const [aliases, def, atlasLoaded] = await Promise.all([
        loadAliasesFor(pid, tab.id).catch(() => ({} as Record<string, string>)),
        isTemplateTab(tab.id) ? loadTemplateDef(pid, tab.id).catch(() => null) : Promise.resolve(null),
        supportsModuleCustomFields(tab) ? loadAtlasSchema(pid, tab.id).catch(() => null) : Promise.resolve(null),
      ])
      const tpl = def
        ? resolveTemplateForTab(tab, { def, aliases, purpose: 'export', ignoreAppliesTo: true })
        : null
      const projections = tpl ? tableFieldsOf(tpl) : null
      const modCustoms = !tpl && atlasLoaded && !atlasLoaded.error
        ? resolveModuleCustomFields(atlasLoaded.config, { purpose: 'detail' })
        : []
      lines.push(`## ${tab.name}`, '')
      for (const rec of records) {
        lines.push(`### ${rec.name}`, '')
        if (projections) {
          for (const p of projections) {
            const raw = rec.data[p.key]
            if (!raw || !raw.trim()) continue
            const shown = p.kind ? formatCustomValue(p.kind, raw, p.unit) : raw.trim()
            if (shown) lines.push(`- **${p.label}**：${shown}`)
          }
        } else {
          for (const [k, v] of Object.entries(rec.data)) {
            // 🔴 3.8.1：设定草稿箱（`__` 前缀）是作者明确标注「不进设定集导出」的落档区，
            //    与表单分支只按模块枚举不同，这里是**遍历全部键**的兜底 ⇒ 必须显式挡掉。
            if (!k.startsWith('cf_') && !isInternalFieldKey(k) && v && v.trim()) {
              lines.push(`- **${aliases[k] ?? k.split('::').pop()}**：${v}`)
            }
          }
          for (const cf of modCustoms) {
            const raw = rec.data[cf.key]
            const shown = raw ? formatCustomValue(cf.customType ?? 'text', raw, cf.unit) : ''
            if (shown) lines.push(`- **${cf.label}**：${shown}`)
          }
        }
        lines.push('')
      }
    }
  }
  return lines.join('\n')
}

export async function exportSettingCompendium(projectName: string) {
  const md = await buildSettingCompendium(projectName)
  downloadFile(sanitize(`${projectName}-设定集.md`), md)
}
