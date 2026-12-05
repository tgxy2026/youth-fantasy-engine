/** `recoverBackupsCore.mjs` 的类型声明（测试与调用方共用） */
export interface RecoverItem {
  id: string
  kind: string
  skipped?: string
  projectId?: string
  projectName?: string
  exportedAt?: number
  chapters?: number
  words?: number
  bundle?: unknown
}

export interface RecoverExported {
  id: string
  projectName: string
  file: string
  chapters: number
  words: number
}

export interface RecoverError {
  id: string
  reason: string
}

export interface RecoverResult {
  ok: boolean
  error?: string
  items: RecoverItem[]
  exported: RecoverExported[]
  errors: RecoverError[]
  total?: number
  selected?: number
  reportPath?: string
}

export function scanBackups(opts: {
  dataDir: string
  outDir?: string | null
  all?: boolean
}): Promise<RecoverResult>
