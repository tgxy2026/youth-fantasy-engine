/**
 * 一键拆书 · 逆向生成章节细纲草稿（3.9.2 · W1-2）。
 *
 * 将拆书切分出的章节反向提炼为核心事件、出场人物、功能定位、章末钩子与情绪曲线，
 * 产出标准 `DraftRow[]`（目标页签 `chapter-outline`），统一走 `DraftBundle` 人工确认后才落库。
 */
import { requireProviderFor } from '@/lib/ai'
import { parseObjectArrayDetailed } from '@/lib/ai/aiParse'
import { authorBlock, newAuthorFence } from '@/lib/ai/promptGuard'
import { isRateLimitReason, resolveBookBreakConcurrency, runBoundedPool } from '@/lib/bookbreak/concurrency'
import { ask } from '@/lib/editor/wordRange'
import type { DraftField, DraftRow } from '@/lib/flow/types'

export interface ReverseOutlineUnit {
  index: number
  title: string
  text: string
}

const MAX_REVERSE_OUTLINE_UNITS = 60
const BATCH_SIZE = 10
const SNIPPET_CHARS = 900

function str(v: unknown, max = 200): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : ''
}

export function parseReverseOutlineRows(
  rawText: string,
  units: readonly { index: number; title: string }[],
): DraftRow[] {
  const parsed = parseObjectArrayDetailed(rawText)
  const items = Array.isArray(parsed.data) ? parsed.data : []
  const byNo = new Map<number, { index: number; title: string }>()
  for (const u of units) byNo.set(u.index, u)

  const out: DraftRow[] = []
  const usedIndex = new Set<number>()
  for (let idx = 0; idx < items.length; idx++) {
    const raw = items[idx]
    if (!raw || typeof raw !== 'object') continue
    const o = raw as Record<string, unknown>
    const chNo = Number(o.chapterIndex ?? o.chapterNo ?? o.index)
    const fallback = units[idx]
    const matched = Number.isInteger(chNo) && byNo.has(chNo) ? byNo.get(chNo)! : fallback
    if (!matched || usedIndex.has(matched.index)) continue

    const event = str(o.event ?? o.summary ?? o.oneLine, 240)
    const hook = str(o.hook ?? o.endingHook, 180)
    if (!event && !hook) continue

    usedIndex.add(matched.index)
    const chapterName = str(o.title, 80) || matched.title || `第${matched.index}章`
    const fn = str(o.function ?? o.role, 80)
    const cast = str(o.characters ?? o.cast, 120)
    const emotion = str(o.emotion ?? o.moodCurve, 100)

    const fields: DraftField[] = [
      { key: '一、本章定位::章节号/标题', label: '章节号/标题', value: chapterName },
      { key: '一、本章定位::本章一句话事件', label: '本章一句话事件', value: event },
      ...(fn ? [{ key: '一、本章定位::本章功能', label: '本章功能', value: fn }] : []),
      ...(cast ? [{ key: '一、本章定位::出场人物', label: '出场人物', value: cast }] : []),
      ...(hook ? [{ key: '三、爽点与钩子::章末钩子', label: '章末钩子', value: hook }] : []),
      ...(emotion ? [{ key: '三、爽点与钩子::情绪曲线', label: '情绪曲线', value: emotion }] : []),
    ]

    out.push({
      key: `outline:${matched.index}:${chapterName}`,
      tabId: 'chapter-outline',
      tabName: '章节细纲',
      kindLabel: '章节细纲',
      name: chapterName,
      aliases: [],
      fields,
      nameKey: '一、本章定位::章节号/标题',
      descKey: '一、本章定位::本章一句话事件',
      status: 'new',
      confidence: 0.72,
      quotes: [],
      chapters: [matched.index],
    })
  }
  return out
}

export async function buildReverseOutlineDrafts(opts: {
  units: readonly ReverseOutlineUnit[]
  signal?: AbortSignal
  acpText?: (prompt: string, call?: { signal?: AbortSignal }) => Promise<string>
  onProgress?: (ratio: number, detail: string) => void
}): Promise<DraftRow[]> {
  const scope = opts.units.slice(0, MAX_REVERSE_OUTLINE_UNITS)
  if (!scope.length) return []

  const cfg = opts.acpText ? null : await requireProviderFor('utility').catch(() => null)
  if (!cfg && !opts.acpText) return []

  const sys = '你是资深网文编辑。根据章节正文片段逆向提炼每章细纲卡片，严格输出 JSON 数组，绝不虚构未出现的情节。'
  const out: DraftRow[] = []
  const totalBatches = Math.ceil(scope.length / BATCH_SIZE)
  const batchIndices = Array.from({ length: totalBatches }, (_, b) => b)
  const concurrency = resolveBookBreakConcurrency({
    acp: Boolean(opts.acpText),
    ...(cfg?.baseUrl ? { baseUrl: cfg.baseUrl } : {}),
  })
  let doneBatches = 0

  await runBoundedPool(batchIndices, concurrency, async b => {
    if (opts.signal?.aborted) return
    const batch = scope.slice(b * BATCH_SIZE, (b + 1) * BATCH_SIZE)
    const fence = newAuthorFence()
    const blocks = batch.map(u => {
      const head = u.text.slice(0, SNIPPET_CHARS)
      const tail = u.text.length > SNIPPET_CHARS ? `\n…\n${u.text.slice(-360)}` : ''
      return `### [${u.index}] ${u.title}\n${head}${tail}`
    }).join('\n\n')
    const user = [
      '请为以下每章提取一条逆向细纲，输出 JSON 数组：',
      '[{"chapterIndex":1,"title":"章节号/标题","event":"本章一句话事件（≤100字）","function":"推进主线/铺垫/爽点/情感","characters":"出场人物","hook":"章末钩子（≤80字）","emotion":"情绪起伏曲线"}]',
      '',
      authorBlock(fence, blocks),
    ].join('\n')
    try {
      const raw = await ask(cfg, sys, user, {
        ...(opts.signal ? { signal: opts.signal } : {}),
        ...(opts.acpText ? { acpText: opts.acpText } : {}),
      })
      if (typeof raw === 'string' && raw.trim()) {
        out.push(...parseReverseOutlineRows(raw, batch))
      }
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') return
      const msg = e instanceof Error ? e.message : String(e)
      if (isRateLimitReason(msg)) return { rateLimited: true }
    } finally {
      doneBatches++
      opts.onProgress?.(0.1 + (doneBatches / totalBatches) * 0.85, `逆向提炼章节细纲 ${doneBatches}/${totalBatches} 批…`)
    }
  }, opts.signal)

  out.sort((a, b) => (a.chapters[0] ?? 0) - (b.chapters[0] ?? 0))
  opts.onProgress?.(1, out.length ? `已逆向提炼 ${out.length} 章细纲草稿` : '未能提炼出章节细纲')
  return out
}
