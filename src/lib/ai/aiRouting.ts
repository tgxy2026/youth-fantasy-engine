/**
 * AI 用途路由（2.8.0 · 台账 #014）。
 *
 * 【要解决的问题】全应用只有一个「当前模型」，于是「创作用好模型」与「整理用便宜模型」
 * 只能二选一：要么为了省钱让正文写得差，要么为了正文质量让几十次批量调用都烧最好的模型。
 *
 * 【设计】三类用途各存一个 providerId **引用**（照酒馆 `TavernModelRef` 的既有做法，**不复制配置**）：
 *   · 留空 = 跟随当前模型 —— 三格全空时行为与改造前**逐字一致**（升级零行为变化）；
 *   · 指定的模型被删除 / 配置被改动 ⇒ 回落到当前模型，且**不弹错**
 *     （宁可退回当前模型，也不让按钮变灰 —— 与酒馆链路的兜底口径一致）。
 *
 * 🔴 存储走 `db.meta` 的**全局**键（模型是这台机器的能力，不随小说项目切换 —— 与 `aiProviders` 同理）。
 * 🔴 本模块**绝不 import `./ai` 门面** —— 门面会再导出本模块，反向引用立刻成环。
 *    依赖方向固定为 `aiRouting → aiCore/session → aiCore/core`（DAG，无环）。
 */
import * as db from '@/lib/db'
import { getActiveProvider, isProviderUsable, loadProviders } from '@/lib/aiCore/session'
import { isLocalModelBlocked, WEB_LOCAL_MODEL_NOTICE } from '@/lib/aiCore/localModelAccess'
import { tagTaskRole } from '@/lib/aiCore/roleTag'
import type { AIProvider } from '@/lib/aiCore/core'

export type TaskRole = 'create' | 'review' | 'utility'

/** 三用途的固定顺序（设置页三行的显示次序、迁移与断言都按它遍历） */
export const TASK_ROLES: readonly TaskRole[] = ['create', 'review', 'utility'] as const

export const ROLE_LABEL: Record<TaskRole, string> = {
  create: '创作',
  review: '审校',
  utility: '整理',
}

export const ROLE_HINT: Record<TaskRole, string> = {
  create: '逐章连写、续写、AI 补全 —— 直接决定正文质量，建议给最好的模型',
  review: '颉文姬诊断、校对、节奏与爽点检查 —— 读的材料多、输出短，可用中等模型',
  utility: 'AI 整理、表格导入、拆书、取名、使用答疑 —— 批量重复调用，建议给便宜 / 快的模型',
}

/**
 * 三用途各存一个主模型引用；`fallbacks`（3.8.0 · M1）是可选顺位备用模型：
 * 主模型出现网络超时 / 429 / 5xx 时按序切换，`401/403/400` 等配置类错误绝不掩盖。
 */
export type FallbackMap = Partial<Record<TaskRole, string[]>>
export type RoutingMap = Record<TaskRole, string> & { fallbacks?: FallbackMap }

/** 每个用途至多 2 个顺位备用（主 + 2 = 3，链路再长就是拿作者的钱赌运气） */
export const MAX_FALLBACKS = 2

const K_ROUTING = 'aiRouting'

/** 出厂：三格全空 ⇒ 全部跟随当前模型（升级后行为与改造前一致） */
export const DEFAULT_ROUTING: RoutingMap = { create: '', review: '', utility: '' }

function pickText(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

function pickFallbacks(raw: unknown): FallbackMap {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const out: FallbackMap = {}
  for (const role of TASK_ROLES) {
    const list = src[role]
    if (!Array.isArray(list)) continue
    const ids = [...new Set(list.filter((x): x is string => typeof x === 'string' && !!x.trim()).map(x => x.trim()))]
    if (ids.length) out[role] = ids.slice(0, MAX_FALLBACKS)
  }
  return out
}

/** 读路由。空库 / 异常一律回退出厂值 —— 路由读不出来不该让任何 AI 功能挂掉 */
export async function loadRouting(): Promise<RoutingMap> {
  try {
    const raw = await db.getMeta<Partial<RoutingMap> | null>(K_ROUTING, null)
    const fallbacks = pickFallbacks((raw as { fallbacks?: unknown } | null)?.fallbacks)
    return {
      create: pickText(raw?.create),
      review: pickText(raw?.review),
      utility: pickText(raw?.utility),
      ...(Object.keys(fallbacks).length ? { fallbacks } : {}),
    }
  } catch {
    return { ...DEFAULT_ROUTING }
  }
}

/** 写路由。空值一律归一成空串（不存 undefined，免得 JSON 里出现空洞）；保留既有备用链 */
export async function saveRouting(next: RoutingMap): Promise<RoutingMap> {
  const out: RoutingMap = {
    create: next.create || '',
    review: next.review || '',
    utility: next.utility || '',
  }
  const fallbacks = pickFallbacks(next.fallbacks ?? (await loadRouting()).fallbacks)
  if (Object.keys(fallbacks).length) out.fallbacks = fallbacks
  await db.setMeta(K_ROUTING, out)
  return out
}

/** 读某用途的备用链（规范化后；最多 `MAX_FALLBACKS` 个） */
export async function loadFallbacks(role?: TaskRole): Promise<FallbackMap> {
  const all = (await loadRouting()).fallbacks ?? {}
  if (!role) return all
  return all[role]?.length ? { [role]: all[role] } : {}
}

/** 写备用链（整表覆盖；空值 / 超上限自动归一）。主模型引用不在本函数内改动。 */
export async function saveFallbacks(next: FallbackMap): Promise<FallbackMap> {
  const routing = await loadRouting()
  const fallbacks = pickFallbacks(next)
  const out: RoutingMap = { create: routing.create, review: routing.review, utility: routing.utility }
  if (Object.keys(fallbacks).length) out.fallbacks = fallbacks
  await db.setMeta(K_ROUTING, out)
  return fallbacks
}

async function resolvePrimary(role: TaskRole): Promise<AIProvider | null> {
  let want = ''
  try {
    want = (await loadRouting())[role]
  } catch {
    want = ''
  }
  if (want) {
    const list = await loadProviders()
    const hit = list.find(p => p.id === want)
    // 🔴 3.3.1 · P9：被当前形态禁掉的配置不当选（网页版里的本机模型），否则用途路由会绕过禁用
    if (hit && !isLocalModelBlocked(hit)) return hit
  }
  // 回落「当前模型」；那条路径同样已经过滤过被禁的配置
  return getActiveProvider()
}

/**
 * 解析某用途该用哪个模型。
 *  · 该用途指定了模型、且它此刻仍在模型列表里 ⇒ 用它；
 *  · 留空、或指定的那个已被删除 ⇒ 回落「当前模型」（与改造前完全一致）。
 *
 * 🔴 3.8.0 · M1：解析结果带「用途」不可枚举标记 —— `chat()` 据此启用该用途的备用链，
 *    现有 98+ 个调用点无需逐个改动。标记不会进 JSON、不会进请求载荷。
 */
export async function resolveProviderFor(role: TaskRole): Promise<AIProvider | null> {
  const hit = await resolvePrimary(role)
  return hit ? tagTaskRole(hit, role) : null
}

/**
 * 解析某用途的完整调用链：`[主模型, 备用1, 备用2]`。
 *  · 主模型口径与 `resolveProviderFor` 完全一致；
 *  · 备用链按作者配置的顺序，剔除已删除 / 被形态禁用 / 配置不全 / 与前面重复的条目；
 *  · 主模型解析不到时只返回备用里可用的（不抛错；是否可用由调用方决定）。
 */
export async function resolveProviderChainFor(role: TaskRole): Promise<AIProvider[]> {
  const [primary, all] = await Promise.all([resolvePrimary(role), loadRouting()])
  const list = await loadProviders().catch(() => [] as AIProvider[])
  const chain: AIProvider[] = []
  if (primary) chain.push(tagTaskRole(primary, role))
  for (const id of all.fallbacks?.[role] ?? []) {
    if (chain.length >= 1 + MAX_FALLBACKS) break
    if (chain.some(p => p.id === id)) continue
    const hit = list.find(p => p.id === id)
    if (!hit || isLocalModelBlocked(hit) || !isProviderUsable(hit)) continue
    chain.push(tagTaskRole(hit, role))
  }
  return chain
}

/** 取某用途的模型；一个都拿不到时抛出统一的中文提示（供必须依赖 AI 的功能使用） */
export async function requireProviderFor(role: TaskRole): Promise<AIProvider> {
  const cfg = await resolveProviderFor(role)
  if (cfg) return cfg
  // 配了但全被本形态禁掉（网页版里的本机模型）时，给的是「为什么不能用」，不是「你没配」
  const list = await loadProviders().catch(() => [] as AIProvider[])
  if (list.length > 0 && list.every(isLocalModelBlocked)) throw new Error(WEB_LOCAL_MODEL_NOTICE)
  throw new Error('尚未配置可用的模型，请先到「模型设置 → 模型配置」添加并设为当前。')
}

/** 某模型被哪些用途引用（列表行徽标、删除前提示用）；未被任何用途引用则返回空数组 */
export function rolesOf(routing: RoutingMap, providerId: string): TaskRole[] {
  return TASK_ROLES.filter(r => routing[r] === providerId)
}
