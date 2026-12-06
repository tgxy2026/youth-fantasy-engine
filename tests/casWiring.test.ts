/**
 * 桌面端 CAS 接线闸（3.8.0 · Phase S3）
 *
 * 与 `v3DesktopWiring` 同理：本机 Electron 二进制没装成功，桌面端跑不了真机走查，
 * 那就把「接线必须长什么样」钉在源码上。这里错任何一处，作者看到的是
 * 「备份列表在、点恢复说载荷缺失」或「磁盘越用越大但清不掉」。
 *
 * 覆盖：
 *   ① 主进程 `payload:*` 全部转到内容寻址仓（不再直接写单文件）；
 *   ② 缺块必须回错误码，**不许**伪装成「还没有这份载荷」（否则会被当空记录覆盖）；
 *   ③ 删载荷只删清单，块留给 GC；
 *   ④ GC 两阶段 + 写锁 + 宽限期；
 *   ⑤ 备份演练用块级校验定位缺失；
 *   ⑥ 孤儿清理后会回收悬空块。
 */
import fs from 'node:fs'

const read = (p: string) => fs.readFileSync(p, 'utf8')

let pass = 0, fail = 0
function ok(name: string, cond: boolean) {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}`) }
}

const main = read('electron/main.cjs') + read('electron/payloadIpc.cjs')
const preload = read('electron/preload.cjs')
const bridges = read('src/lib/app/desktopBridges.ts')
const drill = read('src/lib/db/backupDrill.ts')
const backups = read('src/lib/db/backups.ts')
const sidecarTypes = read('src/lib/storage/sidecar.ts')

// ---------- ① 主进程接线 ----------
ok('① 主进程引入内容寻址仓', /require\('\.\.\/shared\/casStore\.cjs'\)/.test(main))
ok('① payload:read 走 CAS', /payload:read'[\s\S]{0,400}casOf\(\)\.read\(/.test(main))
ok('① payload:write 走 CAS', /payload:write'[\s\S]{0,400}casOf\(\)\.write\(/.test(main))
ok('① payload:del 走 CAS 的 remove', /payload:del'[\s\S]{0,400}casOf\(\)\.remove\(/.test(main))
ok('① payload:list 同时列清单与老位置', /payload:list'[\s\S]{0,300}casOf\(\)\.listIds\(/.test(main))

// ---------- ② 缺块不得伪装成缺失 ----------
ok('② 缺块/篡改回错误码', /if \(!r\.ok\)[\s\S]{0,200}ok: false, error: r\.error/.test(main))
ok('② 🔴 代码里明确写了"绝不当成还没有"的理由', /绝不当成「还没有这份载荷」/.test(main))

// ---------- ③ 删载荷不删块 ----------
ok('③ 只删清单，块留给 GC', /只删清单（块留给 GC/.test(main))

// ---------- ④ 两阶段回收 ----------
ok('④ 主进程有 payload:gc-plan', main.includes("ipcMain.handle('payload:gc-plan'"))
ok('④ 主进程有 payload:gc-run', main.includes("ipcMain.handle('payload:gc-run'"))
ok('④ 两个 GC 入口都校验数据目录独占权', /payload:gc-plan'[\s\S]{0,200}ownsCurrentData/.test(main)
  && /payload:gc-run'[\s\S]{0,200}ownsCurrentData/.test(main))
ok('④ 引擎里清扫会重新标记再删', /重新标记/.test(read('shared/casStore.cjs')))
ok('④ 引擎默认宽限期 24h', /DEFAULT_GRACE_MS = 24 \* 60 \* 60 \* 1000/.test(read('shared/casStore.cjs')))

// ---------- ⑤ 桥与类型 ----------
ok('⑤ preload 暴露 payloadVerify', /payloadVerify:[\s\S]{0,120}payload:verify/.test(preload))
ok('⑤ preload 暴露 payloadGcPlan / payloadGcRun',
  /payloadGcPlan:/.test(preload) && /payloadGcRun:/.test(preload))
ok('⑤ 类型契约已同步', /payloadVerify\?/.test(bridges) && /payloadGcPlan\?/.test(bridges))

// ---------- ⑥ 演练与清理 ----------
ok('⑥ 备份演练先用块级校验', /verifier\.verify\('backupPayloads'/.test(drill))
ok('⑥ 校验不可用时静默回退（不误判）', /if \(v && v\.ok === false && !v\.legacy\)/.test(drill))
ok('⑥ 删孤儿载荷后会回收悬空块', /deleteOrphanPayloads[\s\S]{0,400}sweepUnusedChunks\(\)/.test(backups))
ok('⑥ 回收走两阶段（先 plan 再 run）', /gcPlan[\s\S]{0,400}gcRun/.test(backups))
ok('⑥ 通道没有回收能力时如实返回 unsupported', /supported: false, deleted: 0/.test(backups))

// ---------- ⑦ 便携端同构 ----------
// 3.8.4：/api/blob 路由拆到同目录模块，静态文本检查须同时读两份
const portable = read('scripts/portable-server.mjs') + read('scripts/portable-blob-routes.mjs')
const casRoutes = read('scripts/storage/casRoutes.mjs')
ok('⑦ 便携服务用同一份引擎', /createCasStore\(\{ root: CAS_ROOT \}\)/.test(portable))
ok('⑦ 便携 /api/blob 的 CAS 表交给独立模块', /casRoutes\.handleBlob\(req, res, store, id\)/.test(portable))
ok('⑦ 便携有 /api/cas/verify 与 gc 两阶段', /handleCas/.test(casRoutes) && /gc\/plan/.test(casRoutes) && /gc\/run/.test(casRoutes))
ok('⑦ 便携清扫持写锁', /withWriteLock\(async \(\) => \{\s*sendJson\(res, 200, await cas\.gcRun/.test(casRoutes))
ok('⑦ 便携 CAS 表清单只含按条读写的 cold-cas 表',
  /BLOB_CAS_STORES = new Set\(\['backupPayloads', 'snapshots', 'revisionPayloads'\]\)/.test(portable))
ok('⑦ 侧车类型声明了两阶段能力', /gcPlan\?/.test(sidecarTypes) && /gcRun\?/.test(sidecarTypes))

console.log(`\n———— casWiring：${pass} 通过 / ${fail} 失败 ————`)
if (fail > 0) process.exit(1)
