// ============ 主进程 · 自定义数据文件位置（3.8.4 · F1/F5 从 main.cjs 拆出）============
//
// 目的：让用户把「数据文件」指到 WPS 云盘 / OneDrive 等同步目录，由云盘客户端
// 搬运实现跨设备同步，软件里不用再单独配同步路径。
// ⚠️ 只搬数据文件本身，**不要把整个 userData 目录交给云盘** —— 里面混着
// Chromium 的 Local Storage（leveldb，带独占锁）与十几 MB 缓存，跨设备覆盖会损坏。
'use strict'

const path = require('path')
const fsp = require('fs/promises')
const blobMove = require('./blobMove.cjs')

/**
 * @param {object} deps
 * @param {import('electron').IpcMain} deps.ipcMain
 * @param {import('electron').App} deps.app
 * @param {import('electron').Dialog} deps.dialog
 * @param {() => void} deps.closeAllV3
 * @param {(file: string) => Promise<boolean>} deps.acquireDataGuard
 * @param {() => string} deps.dataFile
 * @param {(file: string, text: string) => Promise<void>} deps.writeAtomic
 * @param {() => string} deps.locationFile
 * @param {(file: string) => any} deps.v3Of
 * @param {{ ensureSynced: (payload: any) => void }} deps.desktopIndex
 * @param {() => string | null} deps.getCustomDataPath
 * @param {(next: string | null) => void} deps.setCustomDataPath
 */
function registerDataPathIpc({
  ipcMain, app, dialog, closeAllV3, acquireDataGuard, dataFile, writeAtomic,
  locationFile, v3Of, desktopIndex, getCustomDataPath, setCustomDataPath,
}) {
  ipcMain.handle('store:chooseDataDir', async () => {
    const r = await dialog.showOpenDialog({
      title: '选择数据文件的存放位置（放进 WPS 云盘 / OneDrive 等同步目录即可跨设备同步）',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (r.canceled || !r.filePaths.length) return null
    return path.join(r.filePaths[0], 'youth-fantasy-engine-data.json')
  })

  /**
   * 把外置目录（`<数据文件目录>/blobs`）整棵搬到新数据文件旁边。
   *
   * 🔴 3.2.2 · 审计 C2（P1）：`blobRoot()` 跟着 `dataFile()` 走，而 `store:setDataPath`
   *    原先**只写主 JSON**。于是换完位置后：备份列表（元数据在主 JSON 里）全在，
   *    点恢复却说"载荷缺失" —— 真正的外置文件还躺在旧目录。审计实测就是这条。
   *    ⇒ 资料集 = 主文件 + 外置文件，迁移必须**先搬齐、再校验、最后才切配置**。
   *
   * 🔴 内核已抽到 `electron/blobMove.cjs`（2026-10-23）：埋在 main.cjs 里没法单测，
   *    要跑它就得起整个 Electron。抽出去后可用真实临时目录直接验「复制 / 校验 / 失败不切」。
   */
  async function copyBlobsAlong(oldFile, newFile) {
    return blobMove.copyBlobsAlong(oldFile, newFile)
  }

  /** 迁移数据文件到新位置。目标已存在数据文件时「改用那份」（adopted），不覆盖。 */
  ipcMain.handle('store:setDataPath', async (_e, target, text) => {
    try {
      // 先把当前目录的 WAL 刷完、句柄关掉，再谈搬家（否则新目录里少最后一批 op）
      closeAllV3()
      const p = String(target || '')
      if (!p || !path.isAbsolute(p)) return { ok: false, path: null, adopted: false, error: '路径无效' }
      await fsp.mkdir(path.dirname(p), { recursive: true })
      if (!await acquireDataGuard(p)) return { ok: false, path: null, adopted: false, error: '目标数据文件正被其他实例使用或无法取得独占权。' }
      let adopted = false
      let copied = 0
      let targetExists = false
      try {
        await fsp.access(p)
        targetExists = true
      } catch {
        targetExists = false
      }
      if (targetExists) {
        adopted = true // 目标已有数据文件 → 通常是另一台设备同步过来的，改用那份
        // 🔴 接管别人的资料时**不搬外置文件**：两套备份混进同一个 blobs 目录会互相覆盖。
        //    提示口径由渲染层负责（adopted 已回传），这里只保证不静默混库。
        let targetText = ''
        try { targetText = await fsp.readFile(p, 'utf-8') } catch { targetText = '' }
        let targetStores = null
        try { const o = JSON.parse(targetText); if (o && o.stores && typeof o.stores === 'object') targetStores = o.stores } catch { /* 下面按读不出来处理 */ }
        const tStore = v3Of(p)
        // 3.8.2：目标 v3 索引为空时先自愈（分片 → 老库），再谈接管
        if (tStore.exists() && tStore.info().stores === 0) {
          const heal = tStore.rebuildManifest()
          if (!heal.ok && tStore.info().shardFiles === 0 && targetStores && Object.keys(targetStores).length) {
            await tStore.migrateFromV2(targetText, { force: true })
          }
        } else {
          await tStore.migrateFromV2(targetText)
        }
        // 🔴 3.8.2：目标是一份**空库**时不能静默接管 —— 渲染层会以为「换过去成功」，
        //    而作者看到的是一间空屋子（原位置数据虽然还在，但界面上"项目没了"）。
        if (tStore.info().stores === 0 && targetStores && !Object.keys(targetStores).length) {
          return {
            ok: false, path: null, adopted: false,
            error: '目标位置的数据文件是空库（没有项目和设定）。为免看起来像“资料消失”，已取消切换；如确实要用空库，请先在原位置新建项目再切换。',
          }
        }
      } else {
        // 🔴 3.8.2 深查：目标位置可能有上次遗留的 blobs/data-v3（数据文件已不在）。
        //    直接往里拷会把两份分片混在同一个 store 目录，装配时旧记录会「复活」；先挪到旁边（不删）。
        const parked = blobMove.parkTargetTrees(p)
        if (!parked.ok) {
          return { ok: false, path: null, adopted: false, error: `目标位置残留的分域/备份目录无法挪开，已取消迁移（原位置未改动）：${parked.error}` }
        }
        // 真正"搬家"：先把外置目录与分域目录整棵搬过去并校验，成功才动主 JSON 与配置
        const moved = await copyBlobsAlong(dataFile(), p)
        if (!moved.ok) {
          return {
            ok: false, path: null, adopted: false,
            error: `历史备份文件没能一起搬过去，已取消迁移（原位置未改动）：${moved.error}`,
          }
        }
        const movedV3 = await blobMove.copyV3Along(dataFile(), p)
        if (!movedV3.ok) {
          return {
            ok: false, path: null, adopted: false,
            error: `分域存储目录没能一起搬过去，已取消迁移（原位置未改动）：${movedV3.error}`,
          }
        }
        copied = moved.copied
        const textJson = String(text ?? '')
        let hasStores = false
        try { const o = JSON.parse(textJson); hasStores = !!(o?.stores && Object.keys(o.stores).length) } catch { hasStores = false }
        await writeAtomic(p, textJson)
        // 🔴 3.8.2：空库**不建** data-v3 —— 空索引会让之后所有保存被丢弃（线上事故根因）。
        //    首次真正有内容时（下一次整库保存或下次启动迁移）再建索引。
        if (hasStores) await v3Of(p).migrateFromV2(textJson)
      }
      await fsp.writeFile(locationFile(), JSON.stringify({ path: p }), 'utf-8')
      setCustomDataPath(p)
      const rev = v3Of(p).currentRevision()
      desktopIndex.ensureSynced({ dataFilePath: p, revision: rev })
      // 3.8.0 · S2：把目标位置的清单版本一并回传，渲染层据此重建分域运行时
      return { ok: true, path: p, adopted, copied, error: null, revision: rev, v3: v3Of(p).exists() }
    } catch (err) {
      return { ok: false, path: null, adopted: false, error: String(err) }
    }
  })

  /** 恢复默认存放位置（userData 目录）。原位置的数据文件不会被删除。 */
  ipcMain.handle('store:resetDataPath', async (_e, text) => {
    try {
      closeAllV3()
      const p = path.join(app.getPath('userData'), 'youth-fantasy-engine-data.json')
      if (!await acquireDataGuard(p)) return { ok: false, path: null, adopted: false, error: '目标数据文件正被其他实例使用或无法取得独占权。' }
      let adopted = false
      let copied = 0
      let targetExists = false
      try {
        await fsp.access(p)
        targetExists = true
      } catch {
        targetExists = false
      }
      if (targetExists) {
        adopted = true // 默认位置原本就有数据 → 沿用那份
        let targetText = ''
        try { targetText = await fsp.readFile(p, 'utf-8') } catch { targetText = '' }
        let targetStores = null
        try { const o = JSON.parse(targetText); if (o && o.stores && typeof o.stores === 'object') targetStores = o.stores } catch { /* 读不出来按空处理 */ }
        const tStore = v3Of(p)
        if (tStore.exists() && tStore.info().stores === 0) {
          const heal = tStore.rebuildManifest()
          if (!heal.ok && tStore.info().shardFiles === 0 && targetStores && Object.keys(targetStores).length) {
            await tStore.migrateFromV2(targetText, { force: true })
          }
        } else {
          await tStore.migrateFromV2(targetText)
        }
        if (tStore.info().stores === 0 && targetStores && !Object.keys(targetStores).length) {
          return {
            ok: false, path: null, adopted: false,
            error: '默认位置的数据文件是空库（没有项目和设定）。为免看起来像“资料消失”，已取消切换。',
          }
        }
      } else {
        // 🔴 同上：回迁也要先挪走默认位置可能残留的旧目录，避免两份分片混在一起
        const parked = blobMove.parkTargetTrees(p)
        if (!parked.ok) {
          return { ok: false, path: null, adopted: false, error: `默认位置残留的分域/备份目录无法挪开，已取消切换（当前位置未改动）：${parked.error}` }
        }
        // 同上：回迁也要把外置目录与分域目录带回去，否则「换了位置再换回来」备份就断链
        const moved = await copyBlobsAlong(dataFile(), p)
        if (!moved.ok) {
          return {
            ok: false, path: null, adopted: false,
            error: `历史备份文件没能一起搬回去，已取消切换（当前位置未改动）：${moved.error}`,
          }
        }
        const movedV3 = await blobMove.copyV3Along(dataFile(), p)
        if (!movedV3.ok) {
          return {
            ok: false, path: null, adopted: false,
            error: `分域存储目录没能一起搬回去，已取消切换（当前位置未改动）：${movedV3.error}`,
          }
        }
        copied = moved.copied
        const textJson = String(text ?? '')
        let hasStores = false
        try { const o = JSON.parse(textJson); hasStores = !!(o?.stores && Object.keys(o.stores).length) } catch { hasStores = false }
        await writeAtomic(p, textJson)
        // 与 setDataPath 同一条红线：空库不建 v3
        if (hasStores) await v3Of(p).migrateFromV2(textJson)
      }
      try {
        await fsp.unlink(locationFile())
      } catch {
        /* 本来就没有自定义配置 */
      }
      setCustomDataPath(null)
      const rev = v3Of(p).currentRevision()
      desktopIndex.ensureSynced({ dataFilePath: p, revision: rev })
      return { ok: true, path: p, adopted, copied, error: null, revision: rev, v3: v3Of(p).exists() }
    } catch (err) {
      return { ok: false, path: null, adopted: false, error: String(err) }
    }
  })

  ipcMain.handle('store:isCustomPath', () => !!getCustomDataPath())
}

module.exports = { registerDataPathIpc }
