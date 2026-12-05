// 资料集搬迁内核：把外置目录（`<数据文件目录>/blobs`）整棵搬到新数据文件旁边。
//
// 【为什么要单独成文件】
//   3.2.2 · 审计 C2：`store:setDataPath` 原先**只写主 JSON**，而 `blobRoot()` 跟着数据文件走
//   ⇒ 换完位置后「备份列表还在、点恢复说载荷缺失」，真正的外置文件躺在旧目录。
//   修法本身不难（复制 + 校验 + 校验不过就不切配置），但埋在 `main.cjs` 里**没法单测** ——
//   要跑它就得起整个 Electron。按 `syncPath.cjs` 的先例抽出来：规则可读、可被单测审读。
//
// 【三条硬约束（改之前先看）】
//   ① **不用 `fs.cpSync`**：本项目实测它会连带杀进程（见 MEMORY 环境坑），一律手工递归。
//   ② **失败绝不抛给调用方当"部分成功"**：一律返回 `{ok:false, error}`，由调用方决定不切配置。
//   ③ **逐份校验字节数**：大小不符 = 截断，宁可中止也不切 —— 半份备份比没有更危险
//      （作者以为搬过来了，真恢复时才发现坏了）。
const path = require('path')
const fs = require('fs')
const fsp = require('fs/promises')

/** 外置目录名（与 main.cjs 的 blobRoot() 必须一致） */
const BLOB_DIR = 'blobs'
/** 分域存储目录名（与 electron/v3Store.cjs 的 V3_DIR 必须一致） */
const V3_DIR = 'data-v3'

/**
 * 把 `oldFile` 旁边的某个子目录整棵复制到 `newFile` 旁边。
 *
 * 🔴 三条铁律原样适用于**任何**子目录（blobs / data-v3）：
 *    不用 `fs.cpSync`、失败返回 ok:false 不抛、逐份比对字节数。
 *
 * @param {string} oldFile 旧数据文件绝对路径
 * @param {string} newFile 新数据文件绝对路径
 * @param {string} [subdir] 子目录名（默认 blobs）
 * @returns {Promise<{ok: boolean, copied: number, error: string|null}>}
 */
async function copyTreeAlong(oldFile, newFile, subdir = BLOB_DIR) {
  const src = path.join(path.dirname(String(oldFile)), subdir)
  const dst = path.join(path.dirname(String(newFile)), subdir)
  // 同一目录（例如从默认位置"迁移"到默认位置）：什么都不用做
  if (path.resolve(src) === path.resolve(dst)) return { ok: true, copied: 0, error: null }
  // 没有外置数据 = 无需搬（全新库 / 从未做过备份）
  if (!fs.existsSync(src)) return { ok: true, copied: 0, error: null }

  /** [相对路径, 字节数]，搬完逐一比对 */
  const expect = []
  try {
    const walk = async (rel) => {
      const abs = rel ? path.join(src, rel) : src
      const entries = await fsp.readdir(abs, { withFileTypes: true })
      for (const ent of entries) {
        const r = rel ? path.join(rel, ent.name) : ent.name
        if (ent.isDirectory()) { await walk(r); continue }
        if (!ent.isFile()) continue
        const from = path.join(src, r)
        const to = path.join(dst, r)
        await fsp.mkdir(path.dirname(to), { recursive: true })
        await fsp.copyFile(from, to)
        expect.push([r, (await fsp.stat(from)).size])
      }
    }
    await walk('')
  } catch (e) {
    return { ok: false, copied: 0, error: String(e && e.message ? e.message : e) }
  }

  // 校验：每份搬过去的文件大小必须与源一致（大小不符 = 截断，宁可中止也不切配置）
  try {
    for (const [rel, size] of expect) {
      const st = await fsp.stat(path.join(dst, rel))
      if (st.size !== size) {
        return {
          ok: false, copied: 0,
          error: `外置文件校验失败：${rel}（应为 ${size} 字节，实际 ${st.size}）`,
        }
      }
    }
  } catch (e) {
    return { ok: false, copied: 0, error: '外置文件校验失败：' + String(e && e.message ? e.message : e) }
  }

  return { ok: true, copied: expect.length, error: null }
}

/**
 * 把 `oldFile` 旁边的 blobs 目录整棵复制到 `newFile` 旁边。
 * @returns {Promise<{ok: boolean, copied: number, error: string|null}>}
 *   `copied` = 实际复制的文件数（0 表示本来就没有外置数据）。
 *   `ok:false` 时**调用方不许切配置**，原位置一律保持可用。
 */
function copyBlobsAlong(oldFile, newFile) {
  return copyTreeAlong(oldFile, newFile, BLOB_DIR)
}

/** data-v3（清单 + 分片 + WAL）整棵搬迁；同一套校验与失败语义 */
function copyV3Along(oldFile, newFile) {
  return copyTreeAlong(oldFile, newFile, V3_DIR)
}

/**
 * 搬迁前把目标位置**已存在的** blobs / data-v3 目录挪到旁边（不删除）。
 *
 * 🔴 为什么必须挪走：`copyTreeAlong` 是「复制进目标」，目标若有上一次留下的分片，
 *    会与新库的分片混在同一个 store 目录里；`assemble()` 读的是目录下**所有**分片文件，
 *    ⇒ 旧库里已删除的记录会以"幽灵行"身份复活（移动位置来回切时最容易发生）。
 *    挪走（改名）而不是删除：目标里可能是作者另一份资料，改名可随时找回。
 *
 * @returns {{ok:boolean, parked:string[], error:string|null}}
 */
function parkTargetTrees(newFile) {
  const base = path.dirname(String(newFile))
  const parked = []
  for (const sub of [BLOB_DIR, V3_DIR]) {
    const abs = path.join(base, sub)
    if (!fs.existsSync(abs)) continue
    const to = `${abs}.old-${Date.now()}`
    try {
      fs.renameSync(abs, to)
      parked.push(to)
    } catch (e) {
      return { ok: false, parked, error: `目标目录 ${sub} 无法挪开（可能被占用）：${e && e.message ? e.message : e}` }
    }
  }
  return { ok: true, parked, error: null }
}

module.exports = { copyBlobsAlong, copyTreeAlong, copyV3Along, parkTargetTrees, BLOB_DIR, V3_DIR }
