/**
 * 桌面 IPC 存取口（从 `desktop.ts` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 只做一件事：把 preload 注入的 `window.electronStore` 取出来并**断言非空**。
 * 拆分后 `desktop.ts` 与外置数据模块都要用它，单独成文件是为了避免循环依赖。
 */
import type { ElectronStoreAPI } from './desktopBridges'

export function desktopIpcApi(): ElectronStoreAPI {
  return window.electronStore as ElectronStoreAPI
}
