// 桌面主进程 · 本地数据文件 IPC（store:load / v3 增量写 / checkpoint / save / 安全副本）
// 3.8.4 批 16：从 main.cjs 拆出。通道名、返回结构与语义保持不变。
'use strict'

const { classifyLegacy } = require('./legacyClockGuard.cjs')

/**
 * @param {object} deps
 * @param {import('electron').IpcMain} deps.ipcMain
 * @param {string} deps.dataFile 当前数据文件路径（随自定义位置变化）
 * @param {() => boolean} deps.ownsCurrentData 是否持有该数据目录的独占权
 * @param {() => object} deps.v3Of 按目录取 data-v3 引擎
 * @param {() => object} deps.readDataFileSync 三态读取老库
 * @param {() => object} deps.desktopIndex 可重建本地索引管理器
 * @param {(file: string, text: string) => Promise<void>} deps.writeAtomic
 * @param {(file: string, text: string) => void} deps.writeAtomicSync
 */
function registerStoreIpc(deps) {
  const { ipcMain, fs, fsp, path, shell, dataFile, ownsCurrentData, v3Of, readDataFileSync, writeAtomic, writeAtomicSync, desktopIndex } = deps

  /**
   * 启动装载：v3 已存在就直接装配（分片 + WAL 回放）；
   * 否则读老库并**一次性升级**（老文件原样留盘当回滚副本，绝不再写它）。
   * 升级失败不影响启动 —— 退回老库整文件模式，由渲染层按老路径读写。
   */
  ipcMain.handle('store:load', async () => {
    if (!ownsCurrentData()) return { text: null, path: dataFile(), missing: false, error: '数据目录正在被其他实例使用，当前实例已禁止写入。' }
    const store = v3Of(dataFile())
    if (store.exists()) {
      /**
       * 🔴 3.8.2 深查：版本回退检测。
       * 用户降级到旧版（旧版不认识 data-v3，只会写整库 data.json）后再升级回来时，
       * 旧实现只认 v3 ⇒ 降级期间写的新内容被静默忽略。这里比较「旧文件的 savedAt」
       * 与「v3 最近一次写入时间」：旧文件明显更新 ⇒ **不加载 v3**，明确让作者导入那份旧文件
       * （导入会先给 v3 写 safety 副本，不会两头丢）。
       */
      {
        const legacy0 = readDataFileSync()
        if (!legacy0.error && legacy0.text) {
          try {
            const o = JSON.parse(legacy0.text)
            const v2Saved = Number(o?.savedAt) || 0
            const hasStores = !!(o?.stores && Object.keys(o.stores).length)
            // 🔴 3.8.2：时钟判定抽成纯函数（electron/legacyClockGuard.cjs），极端值可单测。
            const verdict = classifyLegacy({ legacySavedAt: v2Saved, v3Latest: store.latestWriteTime(), now: Date.now(), hasStores })
            if (verdict === 'clock-uncertain') {
              return {
                text: null, path: dataFile(), missing: false, v3: true, revision: null, walSeq: 0, legacyNewer: true,
                error: '检测到旧版数据文件的时间在未来（系统时钟可能被回拨或修改过），无法可靠判断哪份更新。为免用错版本覆盖，已暂停写入：请先把系统时间校正，再重新打开；本机分域库没有被改动。',
              }
            }
            if (verdict === 'prefer-legacy') {
              return {
                text: null, path: dataFile(), missing: false, v3: true, revision: null, walSeq: 0, legacyNewer: true,
                error: '检测到旧版程序写入的、比当前分域库更新的数据文件（可能是降级使用后又升级回来）。为免用旧库覆盖新内容，已暂停写入；请用「导入数据文件」导入该文件——导入前会自动备份当前库。',
              }
            }
          } catch { /* 旧文件损坏：交给正常读取流程判断 */ }
        }
      }
      /**
       * 🔴 3.8.2 修复（线上丢稿事故）：空清单不能当「空库」放行。
       *   历史 bug 会在没有项目时切换数据位置，把 `stores:{}` 写进 manifest；
       *   此后所有保存都会被 active() 过滤掉却返回成功，项目只活在内存里。
       *   这里按「能救就救、救不了就锁」处理：
       *     ① 分片还在 → 从分片重建清单（数据没丢，只是索引丢了）；
       *     ② 分片也没有 → 退回非空老库 JSON 重建（可能是升级前的整库）；
       *     ③ 都没有 → 明确报错，渲染层锁写盘，绝不再展示"空库"让人继续写。
       */
      let r = store.readAll()
      if (store.info().stores === 0) {
        const heal = store.rebuildManifest()
        console.warn('[v3] 数据索引为空，尝试从分片重建：', heal)
        if (!heal.ok) {
          const legacy = readDataFileSync()
          // 🔴 只有「确实没有任何分片文件」才用老库 force 重建；
          //    分片文件存在但读不出来（权限/损坏）时绝不能 force —— 那会先删分片。
          if (store.info().shardFiles === 0 && !legacy.error && legacy.text) {
            try {
              const parsed = JSON.parse(legacy.text)
              if (parsed?.stores && Object.keys(parsed.stores).length) {
                const m2 = await store.migrateFromV2(legacy.text, { force: true })
                console.warn('[v3] 已用老库 JSON 重建分域索引：', m2)
              }
            } catch { /* 老库也坏了：落到下面的明确报错 */ }
          }
        }
        r = store.readAll()
      }
      if (store.info().stores === 0) {
        // 走到这里：分片不可重建、老库也没能补上。再判一次老库是否真的「空」——
        // 真空库没有可丢的数据，按空库放行（首次写入会自动登记表，见 appendOps 自愈）；
        // 老库非空却读不出来 ⇒ 明确报错锁写盘，绝不用空库覆盖。
        const legacy2 = readDataFileSync()
        let legacyHasData = false
        if (!legacy2.error && legacy2.text) {
          try { const o = JSON.parse(legacy2.text); legacyHasData = !!(o?.stores && Object.keys(o.stores).length) } catch { legacyHasData = true }
        }
        if (legacy2.error || legacyHasData) {
          return {
            text: null, path: dataFile(), missing: false, error: '本地数据索引为空（manifest 没有登记任何表），且分片与老库都无法恢复。为免覆盖原文件，已暂停写入。',
            v3: true, revision: null, walSeq: 0,
          }
        }
      }
      let parsedForCheck = null
      if (r.text) {
        try {
          parsedForCheck = JSON.parse(r.text)
        } catch (err) {
          return {
            text: null, path: dataFile(), missing: false, v3: true, revision: null, walSeq: 0,
            error: `本地数据 JSON 解析失败（${err && err.message ? err.message : String(err)}）。为免覆盖原文件，已暂停写入；请从自动备份恢复后重试。`,
          }
        }
      }
      const integrity = store.integrityCheck(parsedForCheck)
      if (!integrity.ok) {
        const detail = (integrity.missing || []).slice(0, 4)
          .map(x => `${x.store}（清单 ${x.expected} 行 / 实际 ${x.actual} 行）`).join('；')
        return {
          text: null, path: dataFile(), missing: false, v3: true, revision: null, walSeq: 0,
          error: `本地数据分片缺失或损坏${detail ? `：${detail}` : ''}。为免用空表覆盖，已暂停写入；请从自动备份恢复，或把 data-v3 的 shards 目录找回后重试。`,
        }
      }
      if (!r.error && !r.missing && r.text) desktopIndex.ensureSynced({ dataFilePath: dataFile(), revision: r.revision ?? null, text: r.text })
      return {
        text: r.text, path: dataFile(), missing: r.missing === true,
        error: r.error ?? null, v3: r.v3, revision: r.revision ?? null, walSeq: r.walSeq ?? 0,
      }
    }
    const r = readDataFileSync()
    if (!r.error && !r.missing && r.text) {
      const m = await store.migrateFromV2(r.text)
      if (m.ok) {
        const rr = store.readAll()
        if (rr.text) {
          desktopIndex.ensureSynced({ dataFilePath: dataFile(), revision: rr.revision ?? null, text: rr.text })
          return {
            text: rr.text, path: dataFile(), missing: false, error: null,
            v3: true, revision: rr.revision ?? null, walSeq: rr.walSeq ?? 0,
          }
        }
      }
      console.warn('[v3] 老库升级到 data-v3 失败，本次沿用整库 JSON：', m.error)
      desktopIndex.ensureSynced({ dataFilePath: dataFile(), revision: null, text: r.text })
    }
    return { text: r.text, path: dataFile(), missing: r.missing === true, error: r.error ?? null, v3: false, revision: null, walSeq: 0 }
  })

  /** 增量 WAL 写入（日常写盘全部走这里：一次编辑几十字节） */
  ipcMain.handle('store:v3-ops', async (_e, payload) => {
    if (!ownsCurrentData()) return { ok: false, error: '数据目录未取得独占权，已禁止写入。' }
    const store = v3Of(dataFile())
    if (!store.exists()) return { ok: false, error: 'data-v3 尚未初始化' }
    const res = await store.appendOps(payload?.ops, {
      expectRevision: payload?.expectRevision ?? null,
      savedAt: payload?.savedAt,
    })
    // 🔴 3.8.2：只有真正写了 WAL 才更新派生索引；`skipped`（没有 op）不能当成已写入
    if (res && res.ok && !res.skipped) desktopIndex.applyOpsSafe(payload?.ops, { dataFilePath: dataFile(), revision: res.revision })
    return res
  })

  /** 关窗同步写 WAL（阻塞但只写本批 op，毫秒级；这是 ≤50ms 的关键） */
  ipcMain.on('store:v3-ops-sync', (e, payload) => {
    if (!ownsCurrentData()) { e.returnValue = { ok: false, error: '数据目录未取得独占权，已禁止写入。' }; return }
    try {
      const store = v3Of(dataFile())
      if (!store.exists()) { e.returnValue = { ok: false, error: 'data-v3 尚未初始化' }; return }
      const res = store.appendOpsSync(payload?.ops, {
        expectRevision: payload?.expectRevision ?? null,
        savedAt: payload?.savedAt,
      })
      if (res && res.ok && !res.skipped) desktopIndex.applyOpsSafe(payload?.ops, { dataFilePath: dataFile(), revision: res.revision })
      e.returnValue = res
    } catch (err) {
      e.returnValue = { ok: false, error: String(err) }
    }
  })

  /** 空闲 Checkpoint：重写脏分片后回收已被覆盖的 WAL */
  ipcMain.handle('store:v3-checkpoint', async (_e, payload) => {
    if (!ownsCurrentData()) return { ok: false, error: '数据目录未取得独占权，已禁止写入。' }
    const store = v3Of(dataFile())
    if (!store.exists()) return { ok: false, error: 'data-v3 尚未初始化' }
    const r = await store.checkpoint(payload ?? {})
    if (r && r.ok && r.revision) desktopIndex.noteRevisionSafe({ dataFilePath: dataFile(), revision: r.revision })
    return r
  })

  // 防抖后的异步写盘（整库 JSON 路径）。原子写，见 writeAtomic 注释。
  // 🔴 v3 已生效时改走整库替换：否则会写出一个「比 v3 旧的 JSON」，下次启动却读 v3 —— 静默丢稿。
  ipcMain.handle('store:save', async (_e, text) => {
    if (!ownsCurrentData()) return { ok: false, error: '数据目录未取得独占权，已禁止写入。' }
    try {
      const store = v3Of(dataFile())
      if (store.exists()) {
        const r = await store.replaceAll(String(text))
        if (!r.ok) return { ok: false, error: r.error ?? '写入失败' }
        desktopIndex.rebuildAfterReplace({ dataFilePath: dataFile(), revision: r.revision ?? null, text: String(text) })
        return { ok: true, error: null, revision: r.revision }
      }
      // 3.8.2：v3 尚未接管时也不能用「空库」覆盖非空文件（会清空全部项目，且后续可能留下空索引）
      try {
        const next = JSON.parse(String(text))
        if (!next?.stores || !Object.keys(next.stores).length) {
          const prev = readDataFileSync()
          if (!prev.error && prev.text) {
            const pj = JSON.parse(prev.text)
            if (pj?.stores && Object.keys(pj.stores).length) {
              return { ok: false, error: '拒绝用空库覆盖已有数据文件（会清空全部项目）。' }
            }
          }
        }
      } catch { /* 非法 JSON 交给下面原有逻辑 */ }
      await writeAtomic(dataFile(), String(text))
      desktopIndex.rebuildAfterReplace({ dataFilePath: dataFile(), revision: null, text: String(text) })
      return { ok: true, error: null }
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  })

  /**
   * 3.8.2 深查：破坏性操作前的救援副本。
   * - v3 已接管：引擎把当前完整数据写成 data-v3/safety/<ts>.json（含 WAL 回放）；
   * - 老库模式：把 data.json 整文件复制到同目录 safety/ 下。
   * 渲染层在「导入替换」前调用；失败即中止导入（没有退路时不做破坏性操作）。
   */
  ipcMain.handle('store:safety-snapshot', async () => {
    if (!ownsCurrentData()) return { ok: false, error: '数据目录未取得独占权，已禁止写入。' }
    try {
      const store = v3Of(dataFile())
      if (store.exists()) {
        const r = await store.writeSafetySnapshot()
        return r.ok ? { ok: true, path: r.file } : { ok: false, error: r.error }
      }
      const file = dataFile()
      if (!fs.existsSync(file)) return { ok: true, path: null }
      const dir = path.join(path.dirname(file), 'safety')
      await fsp.mkdir(dir, { recursive: true })
      const to = path.join(dir, `before-import-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
      await fsp.copyFile(file, to)
      const all = (await fsp.readdir(dir)).filter(f => f.endsWith('.json')).sort()
      for (const f of all.slice(0, Math.max(0, all.length - 2))) {
        try { await fsp.unlink(path.join(dir, f)) } catch { /* 下次再收 */ }
      }
      return { ok: true, path: to }
    } catch (err) {
      return { ok: false, error: String(err?.message ?? err) }
    }
  })

  /**
   * 3.8.2：打开「安全副本」目录（导入/整库替换前自动生成的救援文件）。
   * v3 模式的副本在 `<数据目录>/data-v3/safety/`，老库模式在 `<数据目录>/safety/`。
   * 两个目录都建出来，避免用户点开发现不存在而以为功能坏了。
   */
  ipcMain.handle('store:open-safety', async () => {
    try {
      const base = path.dirname(dataFile())
      const dirs = [path.join(base, 'data-v3', 'safety'), path.join(base, 'safety')]
      for (const d of dirs) { try { await fsp.mkdir(d, { recursive: true }) } catch { /* 建不出来就跳过 */ } }
      const target = dirs.find(d => { try { return fs.readdirSync(d).some(f => f.endsWith('.json')) } catch { return false } }) ?? dirs[0]
      const err = await shell.openPath(target)
      return err ? { ok: false, error: err } : { ok: true, path: target }
    } catch (err) {
      return { ok: false, error: String(err?.message ?? err) }
    }
  })

  // 同步写盘：窗口关闭（beforeunload）时保证未保存数据落盘。同样原子写。
  ipcMain.on('store:save-sync', (e, text) => {
    if (!ownsCurrentData()) { e.returnValue = { ok: false, error: '数据目录未取得独占权，已禁止写入。' }; return }
    try {
      // 🔴 与 store:save 同一判断：v3 生效时必须写进 v3，不能只更新老 JSON
      const store = v3Of(dataFile())
      if (store.exists()) {
        const r = store.replaceAllSync(String(text))
        if (r.ok) desktopIndex.rebuildAfterReplace({ dataFilePath: dataFile(), revision: r.revision ?? null, text: String(text) })
        e.returnValue = r.ok ? { ok: true, error: null, revision: r.revision } : { ok: false, error: r.error ?? '写入失败' }
        return
      }
      // 3.8.4：与异步 store:save 保持同一空库覆盖防线
      try {
        const next = JSON.parse(String(text))
        if (!next?.stores || !Object.keys(next.stores).length) {
          const prev = readDataFileSync()
          if (!prev.error && prev.text) {
            const pj = JSON.parse(prev.text)
            if (pj?.stores && Object.keys(pj.stores).length) {
              e.returnValue = { ok: false, error: '拒绝用空库覆盖已有数据文件（会清空全部项目）。' }
              return
            }
          }
        }
      } catch { /* 非法 JSON 交给原有落盘链路 */ }
      writeAtomicSync(dataFile(), String(text))
      desktopIndex.rebuildAfterReplace({ dataFilePath: dataFile(), revision: null, text: String(text) })
      e.returnValue = { ok: true, error: null }
    } catch (err) {
      e.returnValue = { ok: false, error: String(err) }
    }
  })
}

module.exports = { registerStoreIpc }
