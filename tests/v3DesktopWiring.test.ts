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

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const preload = read('electron/preload.cjs')
const main = read('electron/main.cjs')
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
  /if \(store\.exists\(\)\)[\s\S]{0,400}writeAtomic\(dataFile\(\)/.test(main))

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

console.log(`\n———— v3DesktopWiring：${pass} 通过 / ${fail} 失败 ————`)
if (fail > 0) process.exit(1)
