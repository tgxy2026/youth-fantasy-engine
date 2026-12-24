/**
 * 应用内下载安装包（从 `desktop.ts` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 2.9.0 起：下载 / 取消 / 拉起安装器 / 定位文件 / 退出程序 / 进度订阅。
 * 🔴 全部**永不抛**：无桥或主进程失败都返回 ok:false，界面据此给出可照做的提示。
 * 🔴 文件名清洗与目标目录都在主进程；渲染层只给文件名，不给路径。
 */
import type { ElectronUpdateAPI, ManifestSignatureStatus, UpdateDownloadProgress, UpdateDownloadResult } from './desktopBridges'

/** 是否有「应用内下载安装包」桥（桌面版才有；便携版 / 纯浏览器 dev 没有） */
export const HAS_UPDATE_BRIDGE: boolean =
  typeof window !== 'undefined' && typeof window.electronUpdate === 'object' && window.electronUpdate !== null

/** 运行时取更新桥（供 helper 用 —— 不用模块级常量，测试里才能注入 mock window） */
function updateApi(): ElectronUpdateAPI | null {
  if (typeof window === 'undefined') return null
  return window.electronUpdate ?? null
}

/** 校验更新清单 Ed25519 签名（4.0.6 · T1.1）。无桥或无方法时按存在签名否降级为 unverified/invalid。 */
export async function verifyManifestSignature(manifest: unknown): Promise<ManifestSignatureStatus> {
  const api = updateApi()
  if (!api?.verifyManifest) {
    return 'unverified'
  }
  try {
    const r = await api.verifyManifest(manifest)
    if (r === 'verified' || r === 'unverified' || r === 'invalid') return r
    return 'invalid'
  } catch {
    return 'invalid'
  }
}

/**
 * 下载安装包到系统「下载」文件夹（2.9.0；3.6.2 加摘要校验；4.0.6 支持透传清单做主进程签名复核）。**永不抛**，失败走 ok:false。
 * 传 `expectedSha256`（清单摘要）才真校验；Gitee 兜底没有摘要 ⇒ 传空串，结果 `verified:false`。
 */
export async function downloadInstallerPackage(
  url: string,
  fileName: string,
  expectedSha256?: string,
  manifest?: unknown,
): Promise<UpdateDownloadResult> {
  const api = updateApi()
  if (!api) return { ok: false, error: '当前版本没有「应用内下载」能力（便携版 / 浏览器里请用夸克网盘）' }
  if (!/^https?:\/\//i.test(url)) return { ok: false, error: '只允许 http / https 链接' }
  try {
    return await api.download(url, fileName, expectedSha256 ?? '', manifest)
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** 取消进行中的下载；无桥、或当时并没有在下载 → false */
export async function cancelInstallerDownload(): Promise<boolean> {
  const api = updateApi()
  if (!api) return false
  try {
    return (await api.cancel()).ok
  } catch {
    return false
  }
}

/** 拉起安装器（closeApp=true 时主进程随后退出本程序）。**永不抛** */
export async function launchInstallerPackage(
  filePath: string,
  closeApp: boolean,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const api = updateApi()
  if (!api) return { ok: false, error: '当前版本没有「启动安装包」能力（请到「下载」文件夹手动双击）' }
  try {
    return await api.launchInstaller(filePath, closeApp)
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** 在资源管理器里定位安装包 */
export async function revealInstallerFile(filePath: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const api = updateApi()
  if (!api) return { ok: false, error: '当前版本没有「打开文件夹」能力' }
  try {
    return await api.revealFile(filePath)
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** 退出本程序（安装前腾出被占用的文件）；关不掉就算了，用户还能自己点窗口关闭 */
export async function quitAppForInstall(): Promise<void> {
  const api = updateApi()
  if (!api) return
  try {
    await api.quitApp()
  } catch {
    /* 忽略 */
  }
}

/** 订阅安装包下载进度；无桥时返回空退订函数（调用方不必判空） */
export function onUpdateDownloadProgress(cb: (p: UpdateDownloadProgress) => void): () => void {
  const api = updateApi()
  if (!api) return () => {}
  return api.onProgress(cb)
}
