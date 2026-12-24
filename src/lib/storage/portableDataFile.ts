// ============ 便携版 · 导入 / 导出 / JSON 报告 / 选文件 ============
//
// 3.8.4 · 第 15 批 F1/F5：自 `storage/fileBackend.ts` 抽出。
// 🔴 依赖（内存数据、锁状态、写盘动作）由 `fileBackend.ts` 注入，避免反向 import 成环。
import type { PortableData } from '@/lib/storage/storeOps'
import type { SidecarExportIssue, SidecarSpec, SidecarStoreOps } from '@/lib/storage/sidecar'
import { collectSidecarForExport } from '@/lib/storage/sidecar'
import {
  describeDataFileReject, describeFileVersionProblem, isPortableDataFile, normalizePortableData,
} from '@/lib/storage/storeOps'
import { stripLocalTaskStores, stripSensitiveMeta } from '@/lib/storage/sensitiveMeta'

interface PortableFileDeps {
  getSnapshot(): {
    portable: boolean
    inited: boolean
    saveConflict: boolean
    saving: boolean
    writeLocked: boolean
    lastError: string
    data: PortableData
    conflictWhere: string
  }
  sidecarKey: SidecarSpec
  sidecarStore: SidecarStoreOps
  setLastError(msg: string): void
  emit(): void
  replaceData(parsed: unknown): void
  migrateSidecar(): Promise<void>
  flush(): Promise<boolean>
  clearVec(): Promise<void>
}

/** 数据文件**目录**（拼给用户看；打不开就用它手动进） */
export function portableDataDirOf(filePath: string): string {
  return filePath ? filePath.replace(/[\\/][^\\/]*$/, '') : './data'
}

/** 数据文件完整路径（空串表示尚未从服务端读到） */
export function portableDataPathOf(filePath: string): string {
  return filePath
}

/**
 * 同 `portableDataJSON`，但**把缺了什么一并带回来**（3.2.2 · 审计 C1）。
 *
 * 🔴 为什么要多一个入口：导出的成功文案原先无条件写"这就是本机数据的完整副本"，
 *    而某份历史备份读不出来时那份数据根本没进包（审计实测：2 份坏 1 份 ⇒ 两份都没带走）。
 *    作者据"完整副本"把它当唯一保险，真出事才发现少了 —— 所以完整性必须回传，由界面改口径。
 */
export async function portableDataJSONReportImpl(deps: PortableFileDeps): Promise<{
  json: string
  missing: SidecarExportIssue[]
}> {
  const snap = deps.getSnapshot()
  // 🔴 外置数据必须**内联回来**：否则导出的文件会静默丢掉全部备份载荷
  //    （列表还在、看起来正常，等要恢复时才说"载荷缺失"—— 最危险的失败形态）
  const collected = await collectSidecarForExport(deps.sidecarStore, deps.sidecarKey)
  // 🔴 2026-10-13（社区反馈）：导出前剥掉敏感 meta（AI 密钥 / 检索密钥）——
  //    这份 JSON 就是给作者拷走 / 丢云盘的，与桌面版 exportDesktopData 同一取舍。
  //    ⚠️ stripSensitiveMeta 返回**新对象**，不会动内存里的 data。
  const { stores } = stripSensitiveMeta({ ...snap.data.stores, ...collected.data })
  return {
    json: JSON.stringify({ ...snap.data, savedAt: Date.now(), stores: stripLocalTaskStores(stores) }),
    missing: collected.issues,
  }
}

/**
 * 导出全部数据为一个 `.json` 文件（走浏览器下载）。
 * 🔴 锁写盘期间不导出：内存里是空库/残缺数据，导出的会是**看起来正常**的空备份，
 *    用户拿它当保险反而把真数据的位置占了（与 `exportDesktopData` 同口径）。
 */
export async function exportPortableDataImpl(deps: PortableFileDeps): Promise<{
  ok: boolean
  fileName?: string
  error?: string
  strippedSecrets?: string[]
  missingSidecar?: SidecarExportIssue[]
}> {
  const snap = deps.getSnapshot()
  if (!snap.portable) return { ok: false, error: '当前版本不支持导出数据文件（仅便携版可用）' }
  if (snap.writeLocked) {
    const msg = '数据文件读取失败期间不导出（内存里是空库/残缺数据）：请先按顶部红条提示备份原文件，或解除锁定后再导出'
    deps.setLastError(msg)
    deps.emit()
    return { ok: false, error: msg }
  }
  try {
    // await：外置数据要一份份读回来内联（见 portableDataJSON 的注释）
    const { json: text, missing } = await portableDataJSONReportImpl(deps)
    const d = new Date()
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`
    const fileName = `youth-fantasy-engine-data-${stamp}.json`
    const blob = new Blob([text], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = fileName
    document.body.appendChild(a)
    a.click()
    a.remove()
    // 稍后回收（立即 revoke 在部分浏览器会中断下载）
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
    // 剥了哪些键：只读 `data.stores`（敏感 meta 全在这里，与 portableDataJSON 的剥离同源），
    // 不重复读外置载荷 —— 只为给界面一句如实提示，不值当再跑一次全量收集。
    const { removed } = stripSensitiveMeta(deps.getSnapshot().data.stores)
    // 🔴 3.2.2（审计 C1）：有缺失就**不许**再被判成"完整导出"，由界面改说"部分导出"
    return { ok: true, fileName, strippedSecrets: removed, ...(missing.length ? { missingSidecar: missing } : {}) }
  } catch (e) {
    const msg = '导出失败：' + (e instanceof Error ? e.message : String(e))
    deps.setLastError(msg)
    deps.emit()
    return { ok: false, error: msg }
  }
}

/**
 * 从用户选择的文件导入（替换本机全部数据）。成功后调用方应刷新页面。
 * 校验口径与 `importDesktopData` 一致：空文件 / JSON 损坏 / 缺格式标识 都要挡。
 */
export async function importPortableDataImpl(
  deps: PortableFileDeps,
  text: string,
): Promise<{ ok: boolean; error?: string }> {
  const snap = deps.getSnapshot()
  if (!snap.portable || !snap.inited) return { ok: false, error: '便携存储未就绪' }
  if (snap.saveConflict) return { ok: false, error: `请先导出本窗口草稿并重新打开${snap.conflictWhere}数据，再合并导入；当前保存冲突尚未处理` }
  if (!text.trim()) return { ok: false, error: '所选文件是空文件' }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, error: '数据文件已损坏（JSON 解析失败）' }
  }
  if (!isPortableDataFile(parsed)) {
    // OPT-011：同桌面口径 —— 拿错文件（单本书备份）时给指路
    const guide = describeDataFileReject(parsed)
    return { ok: false, error: guide ?? '这不是有效的青春幻想引擎数据文件（请选择本软件导出的数据文件）' }
  }
  // 🔴 格式版本闸必须在 `replacePortableData` **之前**：一旦替换，内存已经是新文件的空壳，
  //    再拒绝就晚了（旧数据在内存里也没了，下次写盘变真丢）。
  const versionProblem = describeFileVersionProblem(parsed)
  if (versionProblem) return { ok: false, error: `${versionProblem}；已取消导入，本机数据未改动。` }
  // 旧数据文件可能包含别处的任务台账；不在本机激活，原文件不改动。
  const imported = normalizePortableData(parsed)
  // 🔴 3.8.2：空库不是可用的备份 —— 导入它会清空本机全部分片，并在旧逻辑里留下空索引，
  //    让之后所有保存被静默丢弃。直接拒绝，本机数据不动。
  if (!Object.keys(imported.stores || {}).length) {
    return { ok: false, error: '所选数据文件是空库（没有任何项目与设定），已取消导入，本机数据未改动。' }
  }
  deps.replaceData({ ...imported, stores: stripLocalTaskStores(imported.stores) })
  // 导入的文件里外置数据是**内联**的 ⇒ 拆开落盘（与老库升级同一条路径，幂等）
  await deps.migrateSidecar()
  const ok = await deps.flush()
  if (ok) {
    const vecInImport = imported.stores.vecRows
    const hasVec = Array.isArray(vecInImport) ? vecInImport.length > 0 : (!!vecInImport && typeof vecInImport === 'object' && Object.keys(vecInImport).length > 0)
    if (!hasVec) await deps.clearVec()
    return { ok: true }
  }
  const after = deps.getSnapshot()
  // 🔴 flushPortable 在「已有保存在途」时会**直接返回 false 且不设 lastError**
  //    （它不排队、也不报错）。这里若照旧回 "写入便携数据文件失败"，作者会以为文件坏了；
  //    真实原因只是「上一笔还在写」，等一下重试即可 —— 必须说准。
  return { ok: false, error: after.lastError || (after.saving ? '上一个保存还在进行，请稍等片刻再导入' : '写入便携数据文件失败') }
}

/**
 * 🔴 选文件对话框的**兜底超时**：超过这个时长仍无结果就按「取消」处理。
 *    它不是"正常路径"，而是防「Promise 永远不 resolve」的保险丝 —— 详见 `pickLocalFile`。
 *    取 10 分钟：足够作者翻遍文件夹找备份，又不至于让界面无限期卡着。
 */
const PICK_FILE_TIMEOUT_MS = 10 * 60 * 1000

/**
 * 弹原生「打开文件」对话框并读文本（浏览器版）；用户取消 / 读失败 / 超时都返回 null。
 *
 * 🔴 为什么必须显式处理「取消」（2026-10-11 审计修复）：
 *    原先只监听 `change` —— 用户**关掉**对话框不触发它，于是 Promise 永远 pending，
 *    `await pickLocalFile()` 永不返回。调用方 `Portable.tsx` 的 `doImport` 把 `setBusy(null)`
 *    写在 `finally` 里，await 不返回 ⇒ finally 永不执行 ⇒ 「导入」按钮**永久禁用**，
 *    作者只能刷新页面。原注释还写着「交给调用方按 null 处理（resolve 由 change 或超时兜底）」，
 *    但那份"超时兜底"根本不存在 —— 又是注释承诺 ≠ 实现。
 *
 *    修法两步：
 *    ① 监听 `cancel` 事件（现代浏览器在用户关闭文件对话框时触发，可靠且即时）；
 *    ② 加超时保险丝，覆盖「cancel 事件不支持 / 对话框被系统吞掉」的残余情况。
 *    两条都保证 `input.remove()`（不留隐藏 DOM）。
 */
export function pickLocalFile(accept = '.json,application/json'): Promise<string | null> {
  return new Promise((resolve) => {
    let input: HTMLInputElement | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    let settled = false

    // 所有出口都走这里：保证只 resolve 一次、且一定把隐藏 input 摘掉
    const finish = (value: string | null) => {
      if (settled) return
      settled = true
      if (timer != null) clearTimeout(timer)
      input?.remove()
      resolve(value)
    }

    try {
      input = document.createElement('input')
      input.type = 'file'
      input.accept = accept
      input.style.display = 'none'
      document.body.appendChild(input)

      input.addEventListener('change', () => {
        const f = input?.files?.[0]
        if (!f) { finish(null); return }
        const fr = new FileReader()
        fr.onload = () => finish(typeof fr.result === 'string' ? fr.result : null)
        fr.onerror = () => finish(null)
        fr.readAsText(f, 'utf-8')
      })
      // ① 用户关闭对话框：现代浏览器会发 cancel（不挂 change）
      input.addEventListener('cancel', () => finish(null))

      // ② 保险丝：任何原因导致上面两条都没触发时，也不能让 Promise 永远悬着
      timer = setTimeout(() => finish(null), PICK_FILE_TIMEOUT_MS)

      input.click()
    } catch {
      finish(null)
    }
  })
}
