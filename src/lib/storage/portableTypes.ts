// ============ 便携版 · 对外状态形状 ============
//
// 3.8.4 · 第 15 批 F1/F5：自 `storage/fileBackend.ts` 抽出（纯类型，零运行时）。
export interface PortableState {
  connected: boolean
  fileName: string
  dataPath: string
  dirty: boolean
  saving: boolean
  lastSavedAt: number
  lastError: string
  writeLocked: boolean
  writeLockReason: string
  saveConflict: boolean
}
