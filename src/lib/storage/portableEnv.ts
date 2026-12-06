// ============ 便携版 · 运行环境判定 ============
//
// 3.8.4 · 第 15 批 F1/F5：自 `storage/fileBackend.ts` 抽出。
// 🔴 `fileBackend.ts` 仍 re-export `PORTABLE`，既有导入路径不变。
import { WEB_CLOUD } from '@/lib/app/platform'

/** 服务注入到 window 的便携标记（见 portable-server.mjs 的注入注释） */
declare global {
  interface Window {
    __YFE_PORTABLE__?: { apiBase?: string } | true
  }
}

/**
 * 是否为便携版：由服务注入的标记决定。纯浏览器 dev（无注入）与桌面版都为 false。
 * ⚠️ 与 `desktop.ts` 的 `DESKTOP` 同口径：两个常量**互斥**，不会同时为 true
 * （桌面版 preload 不注入 __YFE_PORTABLE__；便携服务不注入 electronStore）。
 */
export const PORTABLE: boolean =
  typeof window !== 'undefined' && !!window.__YFE_PORTABLE__

/** 数据 API 基址（默认同源；服务注入 apiBase 时用它，便于将来反代） */
export function apiBase(): string {
  const m = typeof window !== 'undefined' ? window.__YFE_PORTABLE__ : null
  if (m && typeof m === 'object' && typeof m.apiBase === 'string' && m.apiBase) return m.apiBase
  return ''
}

export const validRevision = (value: string | null): value is string => !!value && /^"yfe-[a-f0-9]{64}"$/.test(value)
export const cloudOwnerId = () => (window as unknown as { __YFE_USER__?: { id?: string } }).__YFE_USER__?.id
/** 冲突发生在谁身上：云端有账号概念，便携版只有"数据文件" */
export const conflictWhere = () => (WEB_CLOUD ? '云端' : '数据文件')
