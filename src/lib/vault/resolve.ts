/**
 * 取密的**唯一渲染层入口**（Phase S1-3）
 *
 * 三端差异（必须诚实）：
 *   · 桌面：**抛错** —— 密钥不出主进程，网络请求一律走 netProxy 注入；
 *   · 便携：向本地服务取（同源页面可得，属已披露边界）；
 *   · 网页：WebCrypto 解密（同源脚本可得，属已披露边界）。
 */
import { portableVaultResolve } from './portableVault'
import { webVaultResolve } from './webVault'
import { hasPortableFlag, hasWebFlag } from '@/lib/app/platform'

export async function resolveSecretForRequest(ref: string): Promise<string> {
  if (typeof window !== 'undefined' && window.electronVault) {
    throw new Error('桌面端不允许在渲染层取密：请走主进程流式代理（secretRef）')
  }
  if (hasPortableFlag() && !hasWebFlag()) return portableVaultResolve(ref)
  return webVaultResolve(ref)
}
