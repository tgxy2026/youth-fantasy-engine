/**
 * SecretVault · 适配器选择（Phase S1-2）
 *
 * 判定与 `DESKTOP` / `PORTABLE` 同口径：桌面 preload 注入 electronVault；
 * 便携服务注入 __YFE_PORTABLE__；其余按网页兜底。
 */
import { desktopVault } from './desktopVault'
import { portableVault } from './portableVault'
import { webVault } from './webVault'
import type { VaultApi } from './types'
import { hasPortableFlag, hasWebFlag } from '@/lib/app/platform'

export function vaultApi(): VaultApi {
  if (typeof window !== 'undefined' && window.electronVault) return desktopVault
  // 网页云端账号也会注入 __YFE_PORTABLE__ 以复用 HTTP 存储，必须先判 WEB 走浏览器 WebCrypto 仓
  if (hasPortableFlag() && !hasWebFlag()) return portableVault
  return webVault
}

/** 便捷转发（每次取当前环境适配器，测试可替换 window 标记） */
export const vault: VaultApi = {
  status: () => vaultApi().status(),
  has: ref => vaultApi().has(ref),
  set: (ref, value) => vaultApi().set(ref, value),
  delete: ref => vaultApi().delete(ref),
  preview: ref => vaultApi().preview(ref),
}
