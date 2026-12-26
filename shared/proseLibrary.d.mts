// 描写素材库共享纯逻辑的类型声明（真源：shared/proseLibrary.mjs + shared/proseLibrary.json）
export interface ProseActionBudget {
  enabled: boolean
  maxCards?: number
  maxChars?: number
}
export interface ProseContract {
  version: number
  schema: number
  defaults: { enabled: boolean; dir: string; maxCards: number; maxChars: number; localOnly: boolean }
  settingKeys: string[]
  dirs: { cards: string; inbox: string; data: string; trash: string }
  indexFile: string
  cardTypes: string[]
  cardActions: string[]
  povs: string[]
  strengths: string[]
  sourceKinds: string[]
  techniqueVocabulary: string[]
  sceneVocabulary: string[]
  moodVocabulary: string[]
  limits: Record<string, number>
  actionBudgets: Record<string, ProseActionBudget>
  actionWeights: Record<string, { techniques: string[]; types: string[] }>
  extract: Record<string, number>
}
export interface ProseCard {
  schema?: number
  id?: string
  title: string
  type: string
  techniques: string[]
  scene: string[]
  mood: string[]
  actions: string[]
  genres: string[]
  pov: string
  strength: string
  source: string
  allowExternal: boolean
  enabled: boolean
  body: string
}
export interface ProseCardSummary extends Omit<ProseCard, 'body'> {
  id: string
  words: number
  relPath: string
  updatedAt: number
  excerpt: string
  /** 仅在 list 传 withBody:true 时返回完整正文（整理页全库查重用） */
  body?: string
  /** 累计被带入写作的次数与最近一次使用时间（来自 usage 记录，无记录时省略） */
  usedCount?: number
  lastUsedAt?: number
}
export interface ProseSettings {
  enabled: boolean
  dir: string
  maxCards: number
  maxChars: number
  localOnly: boolean
}
export interface ProseRecallCard {
  id: string
  title: string
  type: string
  techniques: string[]
  scene: string[]
  mood: string[]
  strength: string
  words: number
  body: string
  score: number
}
export interface ProseRecallResult {
  ok: boolean
  cards?: ProseRecallCard[]
  totalWords?: number
  considered?: number
  error?: string
  skipped?: string
  unsupported?: boolean
}
export interface ProseCandidate {
  title: string
  type: string
  quote: string
  replacements: { from: string; to: string }[]
  techniques: string[]
  scene: string[]
  mood: string[]
  actions: string[]
  genres: string[]
  pov?: string
  strength?: string
  note?: string
}

export declare const CONTRACT: ProseContract
export declare const LIMITS: Record<string, number>
export declare const DEFAULTS: ProseContract['defaults']
export declare const SCHEMA_VERSION: number
export declare const CARD_ID_RE: RegExp
export declare const FIELD_ORDER: string[]
export declare function countWords(text: string): number
export declare function clampInt(v: unknown, min: number, max: number, def: number): number
export declare function normalizeSettings(raw: unknown): ProseSettings
export declare function normalizeText(s: unknown): string
export declare function parseCard(text: string): { ok: boolean; card?: ProseCard & { body: string }; error?: string }
export declare function serializeCard(card: ProseCard): string
export declare function validateCard(card: Partial<ProseCard> & Record<string, unknown>): {
  ok: boolean; errors: string[]; warnings: string[]; card?: ProseCard
}
export declare function checkQuoteInSource(quote: string, sourceText: string): { ok: boolean; offset: number }
export declare function applyReplacements(quote: string, replacements: ProseCandidate['replacements']): {
  ok: boolean; text: string; words: number; errors: string[]
}
export declare function validateCandidateShape(c: unknown): { ok: boolean; errors: string[]; warnings: string[] }
export declare function similarity(a: string, b: string): number
export declare function fingerprint(text: string): string
export declare function nextCardId(existingIds: string[], dateStr: string): string
export declare function resolveInsideDir(root: string, rel: string): string | null
export declare function checkDirAllowed(dir: string, forbiddenRoots: string[]): { ok: boolean; error?: string }
export declare function cardRelPath(card: ProseCard): string
export declare function extractTerms(text: string): string[]
export declare function selectForRecall(p: {
  cards: ProseCard[]
  action: string
  query: string
  requirement?: string
  maxCards: number
  maxChars: number
  local: boolean
  ftsScores?: Record<string, number>
  recentIds?: string[]
  useCounts?: Record<string, number>
}): { cards: { card: ProseCard; score: number; words: number }[]; totalWords: number; considered: number }
export declare function longestCommonCjkRun(a: string, b: string): number
export interface ProseDuplicatePair {
  aId: string
  aTitle: string
  bId: string
  bTitle: string
  similarity: number
}
export declare function findDuplicates(cards: { id: string; title?: string; body?: string }[], threshold?: number): ProseDuplicatePair[]
export declare const CORPUS_PACK_FORMAT: string
export interface ProseCorpusPack {
  format: string
  schema: number
  exportedAt: number
  count: number
  cards: ProseCard[]
}
export declare function buildCorpusPack(cards: ProseCard[], now?: number): ProseCorpusPack
export declare function parseCorpusPack(input: unknown): { ok: boolean; pack?: { schema: number; exportedAt: number; cards: unknown[] }; error?: string }
declare const _default: Record<string, unknown>
export default _default