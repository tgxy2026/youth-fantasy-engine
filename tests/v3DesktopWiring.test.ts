/**
 * 桌面端分域存储接线闸（3.8.0 · Phase S2）
 *
 * 【为什么需要】本机 `node_modules/electron` 二进制没装成功，桌面端跑不了真机走查。
 *   那就把「接线必须长什么样」钉在源码上 —— 这几处任何一处漏掉，作者的表现都是
 *   「关窗后最后几段没了」或「导入之后数据变回旧的」，而单测（假 IPC）抓不到。
 *
 * 覆盖：
 *   ① preload 暴露三条桥，主进程三条 handler 都在；
 *   ② 装载返回 v3 标记与 WAL 序号（渲染层据此决定走哪条写盘路径）；
 *   ③ 整库写入口（save / save-sync）在 v3 生效时**不得**只写老 JSON；
 *   ④ 渲染层四个写原语都记 op，flush / flushSync 都分支；
 *   ⑤ 换数据目录会一并搬 data-v3 并在目标位置补建。
 */
import fs from 'node:fs'

const read = (p: string) => fs.readFileSync(p, 'utf8')
// 3.8.4：/api/data 路由拆到同目录模块，静态文本检查须同时读两份
const readPortable = () => read('scripts/portable-server.mjs') + read('scripts/portable-data-routes.mjs')
// 3.8.4：fileBackend 的外置数据文件 / 迁移逻辑拆到同目录模块，静态文本检查须合读
const readFileBackend = () =>
  read('src/lib/storage/fileBackend.ts') + read('src/lib/storage/portableDataFile.ts')

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const preload = read('electron/preload.cjs')
// 3.8.4：本地数据文件 IPC 拆到 storeIpc.cjs，静态文本检查须同时读三份
const main = read('electron/main.cjs') + read('electron/dataPathIpc.cjs') + read('electron/storeIpc.cjs')
const desktop = read('src/lib/app/desktop.ts')
const bridges = read('src/lib/app/desktopBridges.ts')

// ---------- ① 桥与 handler ----------
ok('① preload 暴露 v3Ops', /v3Ops:\s*\(payload\)\s*=>\s*ipcRenderer\.invoke\('store:v3-ops'/.test(preload))
ok('① preload 暴露同步写（关窗路径）', /v3OpsSync:\s*\(payload\)\s*=>\s*ipcRenderer\.sendSync\('store:v3-ops-sync'/.test(preload))
ok('① preload 暴露 checkpoint', /v3Checkpoint:\s*\(payload\)\s*=>\s*ipcRenderer\.invoke\('store:v3-checkpoint'/.test(preload))
ok('① 主进程有 store:v3-ops', main.includes("ipcMain.handle('store:v3-ops'"))
ok('① 主进程有 store:v3-ops-sync', main.includes("ipcMain.on('store:v3-ops-sync'"))
ok('① 主进程有 store:v3-checkpoint', main.includes("ipcMain.handle('store:v3-checkpoint'"))
ok('① 类型契约已同步（v3Ops / v3OpsSync / v3Checkpoint）',
  /v3Ops\?/.test(bridges) && /v3OpsSync\?/.test(bridges) && /v3Checkpoint\?/.test(bridges))

// ---------- ② 装载 ----------
ok('② store:load 返回 v3 标记', /v3:\s*r\.v3|v3:\s*true/.test(main))
ok('② store:load 返回 WAL 序号', /walSeq:/.test(main))
ok('② 老库首次装载会升级成 data-v3', /migrateFromV2\(r\.text\)/.test(main))
ok('② 升级失败退回整库模式（不阻断启动）', /老库升级到 data-v3 失败/.test(main))

// ---------- ③ 整库写入口不得旁路 v3 ----------
ok('③ store:save 在 v3 生效时走整库替换', /store\.exists\(\)[\s\S]{0,200}replaceAll\(/.test(main))
ok('③ store:save-sync 同样不得只写老 JSON', /replaceAllSync\(/.test(main))
ok('③ 🔴 不再出现「无条件 writeAtomic(dataFile)」的老写法（必须在 v3 判断之后）',
  // 3.8.2：v3 分支与写盘之间新增了「拒绝空库覆盖」守卫（约 400 字），窗口放宽到 1200；
  // 要钉的是「先判 v3、后整库写」这个顺序，不是两行之间隔了多少字。
  /if \(store\.exists\(\)\)[\s\S]{0,1200}writeAtomic\(dataFile\(\)/.test(main))

// ---------- ④ 渲染层写原语 ----------
const baseStore = desktop.slice(desktop.indexOf('const baseDesktopStore'), desktop.indexOf('export const desktopStore'))
for (const [name, re] of [
  ['put', /async put\([\s\S]{0,400}?v3\.notePut\(/],
  ['del', /async del\([\s\S]{0,600}?v3\.noteDel\(/],
  ['bulkPut', /async bulkPut\([\s\S]{0,400}?v3\.notePut\(/],
  ['bulkDel', /async bulkDel\([\s\S]{0,600}?v3\.noteDel\(/],
] as const) {
  ok(`④ ${name} 会记增量 op（否则 WAL 里没有这次改动）`, re.test(baseStore))
}
ok('④ flushDesktop 分支到 v3', /if \(v3\.active\(\) && !v3FullReplace\)/.test(desktop))
ok('④ flushDesktopSync 分支到 v3（关窗只刷 WAL）', /if \(v3\.active\(\)\)[\s\S]{0,200}flushSync\(\)/.test(desktop))
ok('④ 导入后必须整库替换', /if \(v3\.active\(\)\) v3FullReplace = true/.test(desktop))
ok('④ 写盘成功后调度空闲 Checkpoint', /v3\.scheduleCheckpoint\(\)/.test(desktop))

// ---------- ⑤ 换数据目录 ----------
ok('⑤ setDataPath 会搬 data-v3', /copyV3Along/.test(main))
ok('⑤ 目标位置若还是整库 JSON，会补建 v3', /v3Of\(p\)\.migrateFromV2/.test(main))
ok('⑤ 引擎实例按目录缓存（句柄复用，不然每批 op 开新文件）', /const v3Instances = new Map\(\)/.test(main))
ok('⑤ 退出前关闭 WAL 句柄', /closeAllV3\(\)/.test(main))

// ---------- ⑥ 空索引防线（3.8.2 · 线上丢稿事故）----------
// 事故链见 v3Store ⑧：空清单 → 写入被静默过滤 → 返回成功。这里钉住各入口的护栏。
ok('⑥ store:load 对空清单先自愈（从分片/老库重建）', /rebuildManifest\(\)/.test(main))
ok('⑥ store:load 救不回来就明确报错（不用空库放行）', /本地数据索引为空/.test(main))
ok('⑥ 派生索引只在真正写入后更新（skipped 不算）',
  /if \(res && res\.ok && !res\.skipped\) desktopIndex\.applyOpsSafe/.test(main))
ok('⑥ 换位置时空库不建 v3（hasStores 闸）', /let hasStores = false/.test(main) && /if \(hasStores\) await v3Of\(p\)\.migrateFromV2/.test(main))
ok('⑥ 接管空库目标会被拒绝', /目标位置的数据文件是空库/.test(main))
ok('⑥ 空库不得覆盖已有 JSON（legacy 落盘闸）', /拒绝用空库覆盖已有数据文件/.test(main))
ok('⑥ 桌面导入拒绝空库', /所选数据文件是空库/.test(desktop))
ok('⑥ 便携导入拒绝空库', /所选数据文件是空库/.test(readFileBackend()))
ok('⑥ 便携服务读取空清单先自愈、救不回则 500', /rebuildManifest\(\)/.test(readPortable()))
ok('⑥ 便携服务拒绝写入空库', /拒绝写入空库/.test(readPortable()))
ok('⑥ 换位置返回 v3 标记，渲染层据此启停运行时',
  /v3: v3Of\(p\)\.exists\(\)/.test(main) && /r\.v3 === true && typeof r\.revision === 'string'/.test(desktop))
// 3.8.2 深查：分片被外部清理时 manifest 仍写 count>0 —— 必须检出并锁写盘
ok('⑥ 启动会做分片完整性核对', /store\.integrityCheck\(/.test(main))
ok('⑥ 分片缺失时明确报错（不当空表放行）', /本地数据分片缺失或损坏/.test(main))
ok('⑥ 便携服务也做完整性核对', /\.integrityCheck\(/.test(readPortable()))
// 3.8.2 深查：搬迁前挪走目标残留目录，避免两份分片混在一起让旧记录复活
ok('⑥ 搬迁前会挪走目标残留的 blobs / data-v3', /parkTargetTrees\(p\)/.test(main))
// 3.8.2 深查：关窗同步写盘失败必须拦住关闭（否则最后一批 op 随进程消失）
ok('⑥ 关窗写盘失败会阻止关闭',
  /flushDesktopSync\(\): boolean/.test(desktop)
  && /if \(!ok\) \{[\s\S]{0,120}e\.preventDefault\(\)/.test(read('src/components/app/usePlatformRuntime.ts')))
ok('⑥ 导入前会写救援副本（v3 与老库两条路）',
  /store:safety-snapshot/.test(main) && /safetySnapshot\?/.test(bridges) && /api\(\)\.safetySnapshot/.test(desktop))
ok('⑥ 云同步开启时禁止换数据位置（否则搬的是旧快照）',
  (read('src/components/app/Desktop.tsx').match(/isDesktopCloudSyncActive\(\)/g) || []).length >= 2)
ok('⑥ 关窗拦截给出明确二选一（不静默关不掉）',
  /will-prevent-unload/.test(main) && /仍然关闭/.test(main))
// 3.8.2 深查 P1/P3：版本回退、冲突引导、删项目预备份、孤儿备份可恢复、网盘识别
ok('⑥ 旧版数据文件更新时会拦下（不静默用旧 v3 覆盖）',
  /legacyNewer/.test(main) && /latestWriteTime\(\)/.test(main) && /旧版程序写入的/.test(main))
ok('⑥ 时钟回拨/未来时间会被判为可疑并锁写盘（不静默选边）',
  /classifyLegacy/.test(main) && /clock-uncertain/.test(main) && /系统时钟可能被回拨/.test(main))
ok('⑥ 冲突后界面给出可操作出口（导出/重开，而非只提示重试）',
  /saveConflict/.test(read('src/lib/app/desktop.ts'))
  && /数据已被另一处更新/.test(read('src/components/app/Desktop.tsx')))
ok('⑥ 冲突态下禁止导入/换位置（防止把旧内存写进新地方）',
  /当前存在写入冲突/.test(read('src/lib/app/desktop.ts')))
ok('⑥ 删除项目前强制做备份，失败则取消删除',
  /createAutoBackup\(p\.id, 'manual', '删除项目前自动备份'\)/.test(read('src/components/app/ProjectHub.tsx'))
  && /已取消删除/.test(read('src/components/app/ProjectHub.tsx')))
ok('⑥ 孤儿备份可恢复为副本（不再只能清理）',
  /restoreOrphan/.test(read('src/components/app/BackupManager.tsx'))
  && /db\.importProject\(bundle\)/.test(read('src/components/app/BackupManager.tsx')))
ok('⑥ 选到网盘目录时给出整库覆盖警示',
  /detectCloudSyncDir/.test(read('src/components/app/Desktop.tsx'))
  && /cloudSyncWarning/.test(read('src/components/app/Desktop.tsx')))
// 3.8.2 P2 收尾：WAL 耐久/上限、安全副本入口、便携整库替换副本
ok('⑥ WAL 定期 fsync + 超限保护',
  /WAL_FSYNC_MS/.test(read('shared/v3Store.cjs'))
  && /WAL_MAX_BYTES/.test(read('shared/v3Store.cjs'))
  && /fsyncSync\(s\.fd\)/.test(read('shared/v3Store.cjs')))
ok('⑥ 安全副本目录可从界面打开',
  /store:open-safety/.test(main) && /openSafetyDir/.test(desktop))
ok('⑥ 便携老库整库替换前留副本（仅替换请求触发）',
  /snapshotBeforeReplace/.test(readPortable())
  && /X-YFE-Replace/.test(read('src/lib/storage/fileBackend.ts')))
ok('⑥ 网页导入前先自动导出当前数据（浏览器无目录可写）',
  /导入前自动备份/.test(read('src/components/app/Web.tsx')))

console.log(`\n———— v3DesktopWiring：${pass} 通过 / ${fail} 失败 ————`)
if (fail > 0) process.exit(1)
