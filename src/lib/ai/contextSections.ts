/**
 * 单个页签 → 一段上下文文本（从 `aiContext.ts` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 【为什么拆】`aiContext.ts` 在 3.8.0 收官后仍有 1140 行。这里收的是「按页签类型渲染」的
 *   纯装配逻辑：表单 / 卡片 / 表格 / 母子世界 / 并列条目。它只读库、只拼字符串，
 *   与预算、召回、清单无关，独立后 aiContext 只剩「排序 + 预算 + 召回 + 收尾」。
 *
 * 🔴 搬动时逐条保住的红线：
 *   · 任一存储读取失败都只让这一段为空，绝不抛错阻断作者；
 *   · D 级任何视角都不带；S 级只在角色视角剔除（`hideSecretRows`）；
 *   · 子世界 / 并列条目「另有 N 个已完结」必须用**过滤后**的真实集合计数；
 *   · 内部字段（`__` 前缀，如设定草稿箱）绝不进提示词；含义待确认的字段同理。
 */
import * as db from '@/lib/db'
import { clipText } from '@/lib/editor/textClip'
import { isAtlasTab } from '@/lib/atlas/schema'
import { formatCustomValue } from '@/lib/atlas/values'
import { loadFormAndCardCustomMeta, loadAtlasFieldsForAI } from '@/lib/ai/atlasContext'
import { cellCap } from '@/lib/ai/fieldCap'
import {
  renderTable, AUTHOR_SIDE_FIELDS, DEFAULT_ROW_CAP, ROW_CAP, SYSTEM_META_FIELDS, type RenderOpts,
} from '@/lib/ai/tableRender'
import { isPrunedForAI, isSecretRow, sortBySecrecy } from '@/lib/ai/secrecy'
import { filterRowsInPiece } from '@/lib/collection/scope'

/** 4.1.0 合集篇目作用域：pieceScoped 时只渲染属于 pieceId 的行/卡/子项（无公共层） */
export interface SectionScope { pieceScoped: boolean; pieceId: string }

function applyRowScope<T extends { data?: Record<string, string> }>(rows: T[], scope?: SectionScope): T[] {
  if (!scope?.pieceScoped) return rows
  return filterRowsInPiece(rows, scope.pieceId)
}
import {
  composeSubSetsBlock, composeParallelSetBlock, isInternalFieldKey, isParallelSetTab, isWorldSetTab, splitActive,
} from '@/lib/world/worldSets'
import { getMergedFormDataWithSeries, getMergedTableRowsWithSeries } from '@/lib/series/seriesCodexStore'
import { getActivePack, subItemLabel } from '@/lib/schemaTemplates/index'
import { loadFieldGating } from '@/lib/templates/labels'
import type { TabDef } from '@/lib/types'

function clip(s: string, n: number): string {
  return clipText(s, n, true) // 压空白再截断 —— 见 lib/textClip.ts
}

/** 表单/卡片的存储 key 形如「模块::字段」，取字段名 */
function fieldName(key: string): string {
  const i = key.lastIndexOf('::')
  return i >= 0 ? key.slice(i + 2) : key
}

/** 按 schema 里的模块顺序渲染表单型数据，空字段跳过 */
function renderForm(tab: TabDef, data: Record<string, string>, o: RenderOpts = {}): string {
  const lines: string[] = []
  const used = new Set<string>()
  for (const mod of tab.modules ?? []) {
    for (const f of mod.fields) {
      if (SYSTEM_META_FIELDS.has(f.name)) continue
      if (o.hideAuthorFields && AUTHOR_SIDE_FIELDS.has(f.name)) continue
      const key = `${mod.name}::${f.name}`
      // T3：含义未确认的字段不进上下文（界面照常显示）
      if (o.hidePending?.has(key)) continue
      const v = data[key] ?? data[f.name] ?? ''
      used.add(key)
      // 3.2.0 · T3：模型看到作者当前的名字；存储键不变
      if (v.trim()) lines.push(`${o.labels?.[key] ?? f.name}：${clip(v, cellCap(f.name))}`)
    }
  }
  // 兼容历史遗留 key（schema 改过字段名的老项目），不丢数据
  for (const [k, v] of Object.entries(data)) {
    if (used.has(k) || !v?.trim()) continue
    // 🔴 内部字段（`__` 前缀，如「设定草稿箱」）**必须在这里挡掉**：
    //    本循环本就是「schema 里没登记过的键也照样渲染」的兜底，不挡就等于把作者
    //    标明「不发给 AI」的整段草稿塞进提示词（见 worldSets.ts 的 FREE_DRAFT_KEY）。
    if (isInternalFieldKey(k)) continue
    // T3：待确认含义的字段（含历史遗留键）同样不发送
    if (o.hidePending?.has(k)) continue
    if (o.hiddenKeys?.has(k)) continue
    const fn = fieldName(k)
    if (SYSTEM_META_FIELDS.has(fn)) continue
    if (o.hideAuthorFields && AUTHOR_SIDE_FIELDS.has(fn)) continue
    const fmt = o.customFormats?.get(k)
    const shown = fmt ? formatCustomValue(fmt.kind, v, fmt.unit) : v
    if (shown) lines.push(`${o.labels?.[k] ?? fn}：${clip(shown, cellCap(fn))}`)
  }
  return lines.join('\n')
}

/**
 * 子世界段（C10 · 2.4.2）：**只有活跃的子项才进上下文**。
 *
 * 返回 `null` 表示「这张表还没建过任何子项」⇒ 调用方按老样子只渲染母级，
 * 于是**单世界用户的上下文与改动前一字不差**（这是本次最要紧的回归保护）。
 *
 * 🔴 末尾必须写「另有 N 个已完结的子世界，未发送」—— 与 `BY_BUDGET`（按预算裁剪并注明被略过）
 *    同一个诚实口径。不写的话，作者会以为 AI 读过全部子世界，进而误判模型"怎么没记住那个副本"。
 * 🔴 子项正文复用 `renderForm`：字段键格式与母级完全相同（都是 `模块名::字段名`），
 *    所以口径天然一致，不会出现「母级按模块顺序、子级按字典序」这种偏差。
 */
async function renderActiveSubSets(tab: TabDef, o: RenderOpts = {}, pid?: string, scope?: SectionScope): Promise<string | null> {
  try {
    const projectId = pid ?? db.getCurrentProjectId()
    const allSubs = projectId ? await db.getSubSetsFor(projectId, tab.id) : await db.getSubSets(tab.id)
    if (allSubs.length === 0) return null
    const subs = applyRowScope(allSubs, scope)
    const { active, closed } = splitActive(subs, projectId ? await db.getActiveSubIdsFor(projectId, tab.id) : await db.getActiveSubIds(tab.id))
    // 角色视角：标了 S 的条目整段剔除；D 级任何视角都不带（与 renderCards / renderTable 同口径）
    // 🔴 2026-10-02 六维审计 P1：这里原来只判 S 不判 D —— 同一份过滤逻辑复制四遍时漏了一处。
    const shown = active.filter(s => !isPrunedForAI(s.data) && !(o.hideSecretRows && isSecretRow(s.data)))
    // 🔴 2026-10-02 六维审计 P1：`total` 必须用**过滤后**的真实集合。
    //    原来传过滤前的 active.length + closed.length，而 compose 内部按 `total - shown.length`
    //    算「已完结」⇒ 被 S 拦掉的活跃条目被文案的「已完结」指认。
    //    那句「另有 N 个已完结」是作者判断「AI 到底读了什么」的唯一依据，撒谎等于误导。
    return composeSubSetsBlock(
      shown.map(s => ({ name: s.name, body: renderForm(tab, s.data ?? {}, o) })),
      shown.length + closed.length,
    )
  } catch {
    // 单段读取失败就当这张表没建过子项（与 sectionOf 同口径：拿不到就少带一段，绝不报错）
    return null
  }
}

/**
 * 并列条目段（2.7.2 · 政治 / 经济 / 信仰 / 司法）：**只有活跃的条目才进上下文**。
 *
 * 与 `renderActiveSubSets` 的差别是**没有母级那一层** —— 这四个页签在 2.7.2 起改成并列结构，
 * 资料全部来自 `<tabId>-sub` 那批条目，标题也从「子世界」换成条目总称（政权 / 行业 / 教团…）。
 *
 * 返回 `''`（空串）表示「一个条目都没建」⇒ 调用方整段不带，
 * 于是**没建条目的用户上下文与改动前一字不差**（与母子版同一条回归保护）。
 */
async function renderActiveParallelSets(tab: TabDef, o: RenderOpts = {}, pid?: string, scope?: SectionScope): Promise<string | null> {
  try {
    const projectId = pid ?? db.getCurrentProjectId()
    const allSubs = projectId ? await db.getSubSetsFor(projectId, tab.id) : await db.getSubSets(tab.id)
    if (allSubs.length === 0) return null
    const subs = applyRowScope(allSubs, scope)
    const { active, closed } = splitActive(subs, projectId ? await db.getActiveSubIdsFor(projectId, tab.id) : await db.getActiveSubIds(tab.id))
    const label = subItemLabel(tab.id, getActivePack())
    // 角色视角：标了 S 的条目整段剔除；D 级任何视角都不带（与 renderCards/renderTable 同口径）
    const shown = active.filter(s => !isPrunedForAI(s.data) && !(o.hideSecretRows && isSecretRow(s.data)))
    // 🔴 total 用过滤后口径：否则被 S 拦掉的活跃条目会被「已完结」文案指认（与母子版同因，见 B7）
    return composeParallelSetBlock(
      shown.map(s => ({ name: s.name, body: renderForm(tab, s.data ?? {}, o) })),
      shown.length + closed.length,
      label,
    )
  } catch {
    // 单段读取失败就当这张表没建过条目（同口径：拿不到就少带一段，绝不报错）
    return null
  }
}

/** 卡片型（角色卡 / 分卷大纲 / 章节细纲）：每条一段 */
function renderCards(tab: TabDef, recs: { name: string; data: Record<string, string> }[], o: RenderOpts = {}): string {
  const cap = ROW_CAP[tab.id] ?? DEFAULT_ROW_CAP
  // 🔴 D 级（终结 / 弃用）先剔除：它不进正文，也不该出现在「另有 N 条未列出」的计数里
  // 🔴 D 级（任何视角）与 S 级（仅角色视角）都先剔除：都不进正文，也不该出现在「另有 N 条未列出」的计数里
  const usable = recs.filter(r => !isPrunedForAI(r.data) && !(o.hideSecretRows && isSecretRow(r.data)))
  const out: string[] = []
  // 2.2.0：先按「保密等级」排预算优先级、再截断（同等级保持录入序）。
  // 原来是纯录入序 slice —— 长篇后段会"琐碎的先占位、重要的进不来"。
  for (const r of sortBySecrecy(usable).slice(0, cap)) {
    const body = renderForm(tab, r.data, o)
    out.push(`〖${r.name || '未命名'}〗${body ? '\n' + body : ''}`)
  }
  if (usable.length > cap) out.push(`（另有 ${usable.length - cap} 条未列出）`)
  return out.join('\n')
}

/** 单个页签的资料段（空数据返回空串） */
export async function sectionOf(tab: TabDef, knowerName?: string, o: RenderOpts = {}, scope?: SectionScope): Promise<string> {
  const pid = db.getCurrentProjectId()
  // 合集不设公共表单设定：表单类页签本就不进合集可见清单，这里再兜底挡一次
  if (scope?.pieceScoped && tab.type === 'form') return ''
  try {
    const [{ labels, pending }, customMeta] = await Promise.all([
      loadFieldGating(tab),
      (tab.type === 'form' || tab.type === 'card') ? loadFormAndCardCustomMeta(pid, tab) : Promise.resolve(null),
    ])
    const ro: RenderOpts = {
      ...o,
      ...(Object.keys(labels).length || customMeta ? { labels: { ...o.labels, ...customMeta?.labels, ...labels } } : {}),
      ...(pending.size ? { hidePending: pending } : {}),
      ...(customMeta?.hiddenKeys.size ? { hiddenKeys: customMeta.hiddenKeys } : {}),
      ...(customMeta?.customFormats.size ? { customFormats: customMeta.customFormats } : {}),
    }
    if (tab.type === 'form') {
      if (isParallelSetTab(tab.id)) {
        return (await renderActiveParallelSets(tab, ro, pid, scope)) ?? ''
      }
      const rawFormData = pid ? await db.getFormDataFor(pid, tab.id) : await db.getFormData(tab.id)
      const activePid = pid || db.getCurrentProjectId()
      const formData = await getMergedFormDataWithSeries(activePid, tab.id, rawFormData)
      if (isPrunedForAI(formData)) return ''
      if (ro.hideSecretRows && isSecretRow(formData)) return ''
      const main = renderForm(tab, formData, ro)
      if (!isWorldSetTab(tab.id)) return main
      const sub = await renderActiveSubSets(tab, ro, pid, scope)
      if (sub === null) return main
      return [`〖全书统一〗${main ? '\n' + main : '\n（尚未填写）'}`, sub].join('\n\n')
    }
    if (tab.type === 'card') {
      const allCards = pid ? await db.getCardRecordsFor(pid, tab.id) : await db.getCardRecords(tab.id)
      return renderCards(tab, applyRowScope(allCards, scope), ro)
    }
    if (tab.type === 'table') {
      const rawRows = pid ? await db.getTableRowsFor(pid, tab.id) : await db.getTableRows(tab.id)
      const activePid = pid || db.getCurrentProjectId()
      const allRows = await getMergedTableRowsWithSeries(activePid, tab.id, rawRows)
      const rows = applyRowScope(allRows, scope)
      const atlasFields = isAtlasTab(tab.id) ? await loadAtlasFieldsForAI(tab, pid) : null
      // 酒馆模式：知情权限只带「该角色是知情者」的条目（方案 §6.5 事实边界的自动推断）
      // 4.0 · 可选：本次不带「未用」状态的灵感素材（只过滤 状态=未用；其余照常）
      if (tab.id === 'ideas' && ro.excludeUnusedIdeas) {
        const kept = rows.filter(r => String(r.data?.['状态'] ?? '').trim() !== '未用')
        return renderTable(tab, kept, ro, atlasFields)
      }
      if (tab.id === 'secrets' && knowerName) {
        // 🔴 2026-10-02 六维审计 P1：`knowerName` 是把多个 AI 角色用「、」拼成的**整串**，
        //    一次 `includes(整串)` 是「整串包含」而非 engine.ts 注释承诺的「任一命中」——
        //    只要 ≥2 个 AI 角色（buildMultiCharRule 明确支持），知情者列就几乎全不匹配
        //    ⇒ 整张「谁不知道什么」的事实边界被静默丢弃。改成按分隔符拆开后 some()。
        const names = knowerName.split(/[、,，;；\s]+/).map(s => s.trim()).filter(Boolean)
        const mine = names.length
          ? rows.filter(r => names.some(n => String(r.data?.['知情者'] ?? '').includes(n)))
          : rows
        return renderTable(tab, mine, ro, atlasFields)
      }
      return renderTable(tab, rows, ro, atlasFields)
    }
  } catch {
    // 单段读取失败就当这段没有，不影响其他资料
  }
  return ''
}
