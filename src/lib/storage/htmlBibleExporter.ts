/**
 * 单文件静态 HTML「设定百科」导出（3.9.0 · Phase C / C3）。
 *
 * 与 Markdown 设定集（`exporter.buildSettingCompendium`）同源读取，但输出零外链依赖的
 * 单个 `.html`：内联 CSS / 原生 JS，带分类目录、锚点与即时过滤。
 *
 * 🔴 安全与过滤红线：
 *   · 排除 D 级（终结 / 弃用，`isPrunedForAI`）与 `__` 内部字段；
 *   · 所有用户文本一律 HTML 转义，含 `</script>` 也不会逃出脚本上下文；
 *   · 不引用任何外部 CSS / JS / 字体 / 图片，导出文件可离线打开；
 *   · 不改变既有 `buildSettingCompendium` 的 Markdown 输出。
 */
import * as db from '@/lib/db'
import { TABS } from '@/lib/schema'
import { isInternalFieldKey, isWorldSetTab, isParallelSetTab, splitActive } from '@/lib/world/worldSets'
import { isPrunedForAI } from '@/lib/ai/secrecy'
import { isAtlasTab } from '@/lib/atlas/schema'
import { loadAtlasSchema } from '@/lib/atlas/persistence'
import { formatCustomValue } from '@/lib/atlas/values'
import { resolveModuleCustomFields, supportsModuleCustomFields } from '@/lib/forms/customFields'
import { loadAliasesFor } from '@/lib/settings/fieldAlias'
import { isTemplateTab } from '@/lib/templates/eligible'
import { loadTemplateDef } from '@/lib/templates/store'
import { resolveTemplateForTab } from '@/lib/templates/resolve'
import { tableFieldsOf } from '@/lib/templates/consumers'
import { downloadBlob } from '@/lib/storage/zip'
import type { CardRecord, TabDef, TableRow } from '@/lib/types'

export interface BibleField { label: string; value: string }
export interface BibleItem { title?: string; note?: string; fields: BibleField[] }
export interface BibleSection { id: string; title: string; items: BibleItem[] }
export interface SettingBible { title: string; sections: BibleSection[] }

/** 🔴 唯一的 HTML 文本转义出口（含引号，属性 / 正文共用）。 */
export function escapeHtml(text: unknown): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 内嵌 JSON → `<script>` 安全文本：`<` 一律转成 `\u003c`（`</script>` 无法提前闭合）。 */
export function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

function sensitiveKey(key: string): boolean {
  const leaf = key.includes('::') ? key.slice(key.lastIndexOf('::') + 2) : key
  return /^(api_?key|secret|secretref|token|access_?token|password)$/i.test(leaf.trim())
}

function usable(key: string): boolean {
  return !isInternalFieldKey(key) && !sensitiveKey(key)
}

function clip(text: string, max = 4000): string {
  return text.length > max ? `${text.slice(0, max)}…（已截断）` : text
}

function hasContent(data: Record<string, string> | undefined): boolean {
  return !!data && Object.values(data).some(value => value && value.trim())
}

function itemOf(title: string | undefined, note: string | undefined, fields: BibleField[]): BibleItem | null {
  const cleaned = fields.filter(field => field.value && field.value.trim()).map(field => ({ label: field.label, value: clip(field.value) }))
  if (!cleaned.length) return null
  return { ...(title ? { title } : {}), ...(note ? { note } : {}), fields: cleaned }
}

function fieldOf(label: string, value: string | undefined): BibleField | null {
  return value && value.trim() ? { label, value } : null
}

interface FormMeta {
  tab: TabDef
  aliases: Record<string, string>
  customFields: ReturnType<typeof resolveModuleCustomFields>
}

async function formMetaOf(pid: string, tab: TabDef): Promise<FormMeta> {
  const [aliases, atlas] = await Promise.all([
    loadAliasesFor(pid, tab.id).catch(() => ({} as Record<string, string>)),
    supportsModuleCustomFields(tab) ? loadAtlasSchema(pid, tab.id).catch(() => null) : Promise.resolve(null),
  ])
  const customFields = atlas && !atlas.error ? resolveModuleCustomFields(atlas.config, { purpose: 'detail' }) : []
  return { tab, aliases, customFields }
}

function formFieldsOf(meta: FormMeta, data: Record<string, string>): BibleField[] {
  const { tab, aliases, customFields } = meta
  const fields: BibleField[] = []
  const seen = new Set<string>()
  for (const module of tab.modules ?? []) {
    for (const field of module.fields) {
      const key = `${module.name}::${field.name}`
      if (!usable(key)) continue
      seen.add(key)
      const item = fieldOf(aliases[key] ?? field.name, data[key])
      if (item) fields.push(item)
    }
  }
  for (const custom of customFields) {
    if (!usable(custom.key)) continue
    seen.add(custom.key)
    const raw = data[custom.key]
    if (!raw || !raw.trim()) continue
    fields.push({ label: custom.label, value: formatCustomValue(custom.customType ?? 'text', raw, custom.unit) })
  }
  // 兜底：模块 / 自定义字段之外的历史键也不丢
  for (const [key, value] of Object.entries(data)) {
    if (seen.has(key) || !usable(key) || !value || !value.trim()) continue
    fields.push({ label: aliases[key] ?? key, value })
  }
  return fields
}

type TableProjection = ReturnType<typeof tableFieldsOf>[number]

function tableFieldsOfRow(row: TableRow, aliases: Record<string, string>, projections: TableProjection[] | null, customs: ReturnType<typeof resolveModuleCustomFields>, columns: Set<string>): BibleField[] {
  const fields: BibleField[] = []
  if (projections) {
    for (const projection of projections) {
      const raw = row.data[projection.key]
      if (!raw || !raw.trim()) continue
      fields.push({ label: projection.label, value: projection.kind ? formatCustomValue(projection.kind, raw, projection.unit) : raw })
    }
    return fields
  }
  const seen = new Set<string>()
  for (const [key, value] of Object.entries(row.data)) {
    if (!usable(key) || !value || !value.trim()) continue
    if (!key.startsWith('cf_') && !columns.has(key)) continue
    seen.add(key)
    if (key.startsWith('cf_')) {
      const custom = customs.find(item => item.key === key)
      fields.push({ label: custom?.label ?? key.slice(3), value: custom ? formatCustomValue(custom.customType ?? 'text', value, custom.unit) : value })
    } else {
      fields.push({ label: aliases[key] ?? key, value })
    }
  }
  for (const custom of customs) {
    if (seen.has(custom.key)) continue
    const raw = row.data[custom.key]
    if (!raw || !raw.trim()) continue
    fields.push({ label: custom.label, value: formatCustomValue(custom.customType ?? 'text', raw, custom.unit) })
  }
  return fields
}

async function collectForms(pid: string): Promise<BibleSection[]> {
  const sections: BibleSection[] = []
  for (const tab of TABS) {
    if (tab.type !== 'form') continue
    const meta = await formMetaOf(pid, tab)
    const items: BibleItem[] = []
    if (isParallelSetTab(tab.id)) {
      const subs = await db.getSubSetsFor(pid, tab.id).catch(() => [] as CardRecord[])
      if (!subs.length) continue
      const { active } = splitActive(subs, await db.getActiveSubIdsFor(pid, tab.id).catch(() => []))
      const isActive = new Set(active.map(sub => sub.id))
      for (const sub of subs) {
        if (isPrunedForAI(sub.data)) continue
        const item = itemOf(`${sub.name || '未命名'}（${isActive.has(sub.id) ? '活跃' : '已完结'}）`, undefined, formFieldsOf(meta, sub.data ?? {}))
        if (item) items.push(item)
      }
    } else {
      const data = await db.getFormDataFor(pid, tab.id)
      const subs = isWorldSetTab(tab.id) ? await db.getSubSetsFor(pid, tab.id).catch(() => [] as CardRecord[]) : []
      if (!hasContent(data) && !subs.length) continue
      if (!isPrunedForAI(data) && hasContent(data)) {
        const item = itemOf(subs.length ? '全书统一（母级）' : undefined, undefined, formFieldsOf(meta, data))
        if (item) items.push(item)
      }
      if (subs.length) {
        const { active } = splitActive(subs, await db.getActiveSubIdsFor(pid, tab.id).catch(() => []))
        const isActive = new Set(active.map(sub => sub.id))
        for (const sub of subs) {
          if (isPrunedForAI(sub.data)) continue
          const item = itemOf(`子世界 · ${sub.name || '未命名'}（${isActive.has(sub.id) ? '活跃' : '已完结'}）`, undefined, formFieldsOf(meta, sub.data ?? {}))
          if (item) items.push(item)
        }
      }
    }
    if (items.length) sections.push({ id: `s-${tab.id}`, title: tab.name, items })
  }
  return sections
}

async function collectTables(pid: string): Promise<BibleSection[]> {
  const sections: BibleSection[] = []
  for (const tab of TABS) {
    if (tab.type !== 'table') continue
    const rows = await db.getTableRowsFor(pid, tab.id)
    if (!rows.length) continue
    const [aliases, def, atlas] = await Promise.all([
      loadAliasesFor(pid, tab.id).catch(() => ({} as Record<string, string>)),
      isTemplateTab(tab.id) ? loadTemplateDef(pid, tab.id).catch(() => null) : Promise.resolve(null),
      isAtlasTab(tab.id) ? loadAtlasSchema(pid, tab.id).catch(() => null) : Promise.resolve(null),
    ])
    const template = (def || isAtlasTab(tab.id))
      ? resolveTemplateForTab(tab, {
        ...(def ? { def } : {}),
        config: atlas && !atlas.error ? atlas.config : null,
        aliases,
        purpose: 'export',
        ignoreAppliesTo: true,
      })
      : null
    const projections = template ? tableFieldsOf(template) : null
    const customs = atlas && !atlas.error ? resolveModuleCustomFields(atlas.config, { purpose: 'detail' }) : []
    const columns = new Set((tab.columns ?? []).filter(column => !column.hidden).map(column => column.name))
    const items: BibleItem[] = []
    for (const row of rows) {
      if (isPrunedForAI(row.data)) continue
      const title = String(row.data[tab.displayCol ?? '名称'] ?? '').trim() || undefined
      const item = itemOf(title, undefined, tableFieldsOfRow(row, aliases, projections, customs, columns))
      if (item) items.push(item)
    }
    if (items.length) sections.push({ id: `s-${tab.id}`, title: tab.name, items })
  }
  return sections
}

async function collectCards(pid: string): Promise<BibleSection[]> {
  const sections: BibleSection[] = []
  for (const tab of TABS) {
    if (tab.type !== 'card') continue
    const records = await db.getCardRecordsFor(pid, tab.id)
    if (!records.length) continue
    const [aliases, def, atlas] = await Promise.all([
      loadAliasesFor(pid, tab.id).catch(() => ({} as Record<string, string>)),
      isTemplateTab(tab.id) ? loadTemplateDef(pid, tab.id).catch(() => null) : Promise.resolve(null),
      supportsModuleCustomFields(tab) ? loadAtlasSchema(pid, tab.id).catch(() => null) : Promise.resolve(null),
    ])
    const template = def ? resolveTemplateForTab(tab, { def, aliases, purpose: 'export', ignoreAppliesTo: true }) : null
    const projections = template ? tableFieldsOf(template) : null
    const customs = !template && atlas && !atlas.error ? resolveModuleCustomFields(atlas.config, { purpose: 'detail' }) : []
    const items: BibleItem[] = []
    for (const record of records) {
      if (isPrunedForAI(record.data)) continue
      const fields: BibleField[] = []
      if (projections) {
        for (const projection of projections) {
          const raw = record.data[projection.key]
          if (!raw || !raw.trim()) continue
          fields.push({ label: projection.label, value: projection.kind ? formatCustomValue(projection.kind, raw, projection.unit) : raw })
        }
      } else {
        const seen = new Set<string>()
        for (const [key, value] of Object.entries(record.data)) {
          if (!usable(key) || !value || !value.trim()) continue
          seen.add(key)
          if (key.startsWith('cf_')) {
            const custom = customs.find(item => item.key === key)
            fields.push({ label: custom?.label ?? key.slice(3), value: custom ? formatCustomValue(custom.customType ?? 'text', value, custom.unit) : value })
          } else {
            fields.push({ label: aliases[key] ?? key.split('::').pop() ?? key, value })
          }
        }
        for (const custom of customs) {
          if (seen.has(custom.key)) continue
          const raw = record.data[custom.key]
          if (!raw || !raw.trim()) continue
          fields.push({ label: custom.label, value: formatCustomValue(custom.customType ?? 'text', raw, custom.unit) })
        }
      }
      const item = itemOf(record.name, undefined, fields)
      if (item) items.push(item)
    }
    if (items.length) sections.push({ id: `s-${tab.id}`, title: tab.name, items })
  }
  return sections
}

/** 结构化设定百科（测试与二级导出共用；不做任何 HTML 输出）。 */
export async function collectSettingBible(projectName: string): Promise<SettingBible> {
  const pid = db.getCurrentProjectId()
  if (!pid) throw new Error('当前没有打开的项目')
  const sections = [
    ...await collectForms(pid),
    ...await collectTables(pid),
    ...await collectCards(pid),
  ]
  return { title: `${projectName} · 设定百科`, sections }
}

function renderItem(item: BibleItem, index: number): string {
  const search = [item.title ?? '', item.note ?? '', ...item.fields.map(field => `${field.label} ${field.value}`)].join(' ').toLowerCase()
  const heading = item.title ? `<h3>${escapeHtml(item.title)}</h3>` : ''
  const note = item.note ? `<p class="note">${escapeHtml(item.note)}</p>` : ''
  const rows = item.fields.map(field => `<div class="row"><dt>${escapeHtml(field.label)}</dt><dd>${escapeHtml(field.value)}</dd></div>`).join('')
  return `<article class="item" id="item-${index}" data-search="${escapeHtml(search)}">${heading}${note}<dl>${rows}</dl></article>`
}

function renderHtml(bible: SettingBible, exportedAt: number): string {
  let index = 0
  const nav = bible.sections.map(section => `<a href="#${escapeHtml(section.id)}">${escapeHtml(section.title)} <span>${section.items.length}</span></a>`).join('')
  const body = bible.sections.map(section => {
    const items = section.items.map(item => renderItem(item, ++index)).join('\n')
    return `<section id="${escapeHtml(section.id)}" class="section"><h2>${escapeHtml(section.title)}</h2>${items}</section>`
  }).join('\n')
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="青春幻想引擎">
<title>${escapeHtml(bible.title)}</title>
<style>
:root{color-scheme:light dark;--bg:#f7f5ef;--fg:#27231d;--muted:#6b6256;--card:#ffffff;--line:#ddd6c8;--accent:#9a6b2f}
@media (prefers-color-scheme:dark){:root{--bg:#17181c;--fg:#e9e4da;--muted:#a69d90;--card:#202228;--line:#34363d;--accent:#d9a45e}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.75 "Microsoft YaHei","PingFang SC",system-ui,sans-serif}
header{position:sticky;top:0;z-index:2;background:var(--bg);border-bottom:1px solid var(--line);padding:14px 20px 10px}
header h1{margin:0 0 8px;font-size:20px}header .meta{color:var(--muted);font-size:12px;margin-bottom:8px}
header input{width:100%;max-width:420px;padding:7px 10px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--fg)}
header .count{margin-left:10px;color:var(--muted);font-size:12px}
.layout{display:flex;gap:20px;max-width:1200px;margin:0 auto;padding:18px 20px 60px}
nav{position:sticky;top:96px;align-self:flex-start;width:210px;flex:0 0 210px;max-height:calc(100vh - 120px);--ui-zoom:1;overflow:auto;border-right:1px solid var(--line);padding-right:12px}
nav a{display:flex;justify-content:space-between;gap:8px;color:var(--fg);text-decoration:none;font-size:13px;padding:6px 4px;border-radius:6px}
nav a:hover{background:var(--card)}nav a span{color:var(--muted);font-size:11px}
main{flex:1;min-width:0}
.section{margin:0 0 30px}.section h2{font-size:17px;margin:0 0 10px;padding-bottom:6px;border-bottom:1px solid var(--line)}
.item{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px 14px;margin:0 0 10px}
.item h3{margin:0 0 8px;font-size:15px}.note{color:var(--muted);font-size:12px;margin:0 0 6px}
dl{margin:0;display:grid;gap:5px}.row{display:grid;grid-template-columns:minmax(90px,24%) 1fr;gap:10px}
dt{color:var(--muted);font-size:13px}dd{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.empty{color:var(--muted);font-size:13px}
@media (max-width:820px){.layout{display:block}nav{position:static;width:auto;max-height:none;border-right:0;border-bottom:1px solid var(--line);padding:0 0 10px;margin-bottom:14px;display:flex;flex-wrap:wrap;gap:4px}nav a{background:var(--card);padding:4px 8px}}
@media print{header{position:static}nav{display:none}.item{break-inside:avoid;border-color:#ccc}body{background:#fff;color:#000}}
</style>
</head>
<body>
<header>
<h1>${escapeHtml(bible.title)}</h1>
<div class="meta">导出时间：${escapeHtml(new Date(exportedAt).toLocaleString('zh-CN'))} · 已排除 D 级与内部草稿字段</div>
<input id="q" type="search" placeholder="输入关键词即时过滤（角色名 / 设定 / 地点…）" aria-label="搜索设定">
<span class="count" id="count"></span>
</header>
<div class="layout">
<nav aria-label="分类目录">${nav || '<span class="empty">暂无条目</span>'}</nav>
<main>${body || '<p class="empty">这个项目还没有可导出的设定内容。</p>'}</main>
</div>
<script>
(function(){
  var q=document.getElementById('q'), count=document.getElementById('count');
  var items=Array.prototype.slice.call(document.querySelectorAll('.item'));
  var sections=Array.prototype.slice.call(document.querySelectorAll('.section'));
  function apply(){
    var needle=(q.value||'').trim().toLowerCase(), shown=0;
    items.forEach(function(el){
      var hit=!needle||(el.getAttribute('data-search')||'').indexOf(needle)>=0;
      el.hidden=!hit; if(hit) shown++;
    });
    sections.forEach(function(sec){
      var any=Array.prototype.some.call(sec.querySelectorAll('.item'), function(el){ return !el.hidden; });
      sec.hidden=!any;
    });
    count.textContent=needle?(shown+' / '+items.length):(items.length+' 条');
  }
  q.addEventListener('input', apply); apply();
})();
</script>
</body>
</html>`
}

export async function buildSettingBibleHtml(projectName: string): Promise<string> {
  return renderHtml(await collectSettingBible(projectName), Date.now())
}

function sanitize(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_')
}

export async function exportSettingBibleHtml(projectName: string): Promise<void> {
  const html = await buildSettingBibleHtml(projectName)
  downloadBlob(sanitize(`${projectName}-设定百科.html`), new Blob([html], { type: 'text/html;charset=utf-8' }))
}
