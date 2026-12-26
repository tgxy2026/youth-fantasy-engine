// ============ 语料库 · 渲染侧桥（4.1.1 · Phase 1）============
//
// 只认 preload 注入的 `window.electronProseLibrary`（仅 Electron 桌面版存在；网页 / 便携版为 null → 设置卡隐藏）。
// 所有调用收成永不抛的 Promise：IPC 失败 / 桥缺失一律 { ok:false, error }，调用方按「本次无参考」处理。
import type {
  ProseCard, ProseCardSummary, ProseRecallResult, ProseSettings, ProseCandidate, ProseDuplicatePair,
} from '../../../shared/proseLibrary.mjs'

export interface ProseStatus {
  ok: boolean
  exists?: boolean
  dir?: string
  cardCount?: number
  enabledCount?: number
  indexBuiltAt?: number
  error?: string | null
  parseErrors?: string[]
  stale?: boolean
  unsupported?: boolean
}

export interface ProseDraftItem {
  id: string
  updatedAt: number
  size: number
}

export interface ProseDraftCandidate extends ProseCandidate {
  uid: string
  ok: boolean
  errors: string[]
  warnings: string[]
  card?: ProseCandidate & {
    body: string
    quote: string
    replacements: { from: string; to: string }[]
    sourceKind?: string
    sourceName?: string
    note?: string
    deviated?: boolean
  }
  status?: 'pending' | 'approved' | 'discarded'
}

export interface ProseDraft {
  schema: 1
  batchId: string
  createdAt: number
  sourceKind: string
  sourceName: string
  modelLabel: string
  modelId: string
  tone: string
  candidates: ProseDraftCandidate[]
}

export interface ProseLibraryBridge {
  status(p: { dir: string }): Promise<ProseStatus>
  chooseDir(): Promise<{ ok: boolean; cancelled?: boolean; dir?: string; status?: ProseStatus; error?: string | null }>
  pickTextFile(): Promise<{ ok: boolean; cancelled?: boolean; name?: string; text?: string; error?: string | null }>
  list(p: { dir: string; query?: string; filter?: Record<string, unknown>; offset?: number; limit?: number; withBody?: boolean }):
    Promise<{ ok: boolean; total?: number; limit?: number; offset?: number; cards?: ProseCardSummary[]; error?: string }>
  readCard(p: { dir: string; id: string }): Promise<{ ok: boolean; card?: ProseCard; updatedAt?: number; error?: string }>
  saveCard(p: { dir: string; card: Partial<ProseCard>; expectedUpdatedAt?: number }): Promise<{
    ok: boolean; card?: ProseCard; created?: boolean; updatedAt?: number; conflict?: boolean
    error?: string; errors?: string[]; warnings?: string[]
  }>
  deleteCard(p: { dir: string; id: string }): Promise<{ ok: boolean; trashedTo?: string; error?: string }>
  reindex(p: { dir: string }): Promise<{ ok: boolean; count?: number; status?: ProseStatus; error?: string }>
  recall(p: {
    dir: string; action: string; query: string; requirement?: string
    maxCards?: number; maxChars?: number; local: boolean; projectHash?: string
  }): Promise<ProseRecallResult>
  markUsed(p: { dir: string; projectHash: string; cardIds: string[] }): Promise<{ ok: boolean; error?: string }>
  saveDraft(p: { dir: string; id: string; draft: ProseDraft }): Promise<{ ok: boolean; id?: string; error?: string }>
  listDrafts(p: { dir: string }): Promise<{ ok: boolean; drafts?: ProseDraftItem[]; error?: string }>
  readDraft(p: { dir: string; id: string }): Promise<{ ok: boolean; draft?: ProseDraft; error?: string }>
  deleteDraft(p: { dir: string; id: string }): Promise<{ ok: boolean; error?: string }>
  duplicates(p: { dir: string }): Promise<{ ok: boolean; scanned?: number; pairs?: ProseDuplicatePair[]; error?: string }>
  exportPack(p: { dir: string }): Promise<{ ok: boolean; cancelled?: boolean; path?: string; count?: number; error?: string | null }>
  importPack(p: { dir: string }): Promise<{
    ok: boolean; cancelled?: boolean; source?: string; total?: number; imported?: number
    skippedDup?: number; skippedInvalid?: number; errors?: string[]; error?: string | null
  }>
}

declare global {
  interface Window {
    electronProseLibrary?: ProseLibraryBridge
  }
}

export function getProseBridge(): ProseLibraryBridge | null {
  if (typeof window === 'undefined') return null
  return window.electronProseLibrary ?? null
}

/** 桌面版（Electron）才有语料库桥；网页 / 便携版无此能力，设置卡不渲染 */
export function hasProseLibraryBridge(): boolean {
  return getProseBridge() !== null
}

async function safeCall<T extends { ok: boolean }>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    const r = await fn()
    return r && typeof r === 'object' ? r : fallback
  } catch (e) {
    return { ...fallback, error: e instanceof Error ? e.message : String(e) }
  }
}

/** 渲染侧 API：桥缺失时统一返回 { ok:false } —— 调用方不必到处判空 */
export const proseApi = {
  async status(dir: string): Promise<ProseStatus> {
    const b = getProseBridge()
    if (!b) return { ok: false, exists: false, error: '当前形态不支持语料库' }
    return safeCall(() => b.status({ dir }), { ok: false, exists: false, error: '' })
  },
  async chooseDir(): Promise<{ ok: boolean; cancelled?: boolean; dir?: string; status?: ProseStatus; error?: string | null }> {
    const b = getProseBridge()
    if (!b) return { ok: false, error: '当前形态不支持语料库' }
    return safeCall(() => b.chooseDir(), { ok: false, error: '' })
  },
  async pickTextFile(): Promise<{ ok: boolean; cancelled?: boolean; name?: string; text?: string; error?: string | null }> {
    const b = getProseBridge()
    if (!b) return { ok: false, error: '当前形态不支持语料库' }
    return safeCall(() => b.pickTextFile(), { ok: false, error: '' })
  },
  async list(p: Parameters<ProseLibraryBridge['list']>[0]) {
    const b = getProseBridge()
    if (!b) return { ok: false, error: '当前形态不支持语料库' }
    return safeCall(() => b.list(p), { ok: false, error: '' })
  },
  async readCard(dir: string, id: string) {
    const b = getProseBridge()
    if (!b) return { ok: false, error: '当前形态不支持语料库' }
    return safeCall(() => b.readCard({ dir, id }), { ok: false, error: '' })
  },
  async saveCard(dir: string, card: Partial<ProseCard>, expectedUpdatedAt?: number) {
    const b = getProseBridge()
    if (!b) return { ok: false, error: '当前形态不支持语料库' }
    return safeCall(() => b.saveCard({ dir, card, expectedUpdatedAt }), { ok: false, error: '' })
  },
  async deleteCard(dir: string, id: string) {
    const b = getProseBridge()
    if (!b) return { ok: false, error: '当前形态不支持语料库' }
    return safeCall(() => b.deleteCard({ dir, id }), { ok: false, error: '' })
  },
  async reindex(dir: string) {
    const b = getProseBridge()
    if (!b) return { ok: false, error: '当前形态不支持语料库' }
    return safeCall(() => b.reindex({ dir }), { ok: false, error: '' })
  },
  async recall(p: Parameters<ProseLibraryBridge['recall']>[0]): Promise<ProseRecallResult> {
    const b = getProseBridge()
    if (!b) return { ok: false, error: '当前形态不支持语料库' }
    return safeCall(() => b.recall(p), { ok: false, error: '' })
  },
  async markUsed(dir: string, projectHash: string, cardIds: string[]) {
    const b = getProseBridge()
    if (!b) return { ok: false, error: '当前形态不支持语料库' }
    return safeCall(() => b.markUsed({ dir, projectHash, cardIds }), { ok: false, error: '' })
  },
  async saveDraft(dir: string, id: string, draft: ProseDraft) {
    const b = getProseBridge()
    if (!b) return { ok: false, error: '当前形态不支持语料库' }
    return safeCall(() => b.saveDraft({ dir, id, draft }), { ok: false, error: '' })
  },
  async listDrafts(dir: string) {
    const b = getProseBridge()
    if (!b) return { ok: false, error: '当前形态不支持语料库' }
    return safeCall(() => b.listDrafts({ dir }), { ok: false, error: '' })
  },
  async readDraft(dir: string, id: string) {
    const b = getProseBridge()
    if (!b) return { ok: false, error: '当前形态不支持语料库' }
    return safeCall(() => b.readDraft({ dir, id }), { ok: false, error: '' })
  },
  async deleteDraft(dir: string, id: string) {
    const b = getProseBridge()
    if (!b) return { ok: false, error: '当前形态不支持语料库' }
    return safeCall(() => b.deleteDraft({ dir, id }), { ok: false, error: '' })
  },
  async duplicates(dir: string) {
    const b = getProseBridge()
    if (!b) return { ok: false, error: '当前形态不支持语料库' }
    return safeCall(() => b.duplicates({ dir }), { ok: false, error: '' })
  },
  async exportPack(dir: string) {
    const b = getProseBridge()
    if (!b) return { ok: false, error: '当前形态不支持语料库' }
    return safeCall(() => b.exportPack({ dir }), { ok: false, error: '' })
  },
  async importPack(dir: string) {
    const b = getProseBridge()
    if (!b) return { ok: false, error: '当前形态不支持语料库' }
    return safeCall(() => b.importPack({ dir }), { ok: false, error: '' })
  },
}

export type { ProseCard, ProseCardSummary, ProseRecallResult, ProseSettings, ProseCandidate, ProseDuplicatePair }