/**
 * 表定义真源一致性闸（3.8.0 · Phase S1-1）
 *
 * 为什么要有它：表清单原先手工对齐在 6 处，漏一处不会报错，只会让某一端静默少一张表
 * （或把本地专属表推进云同步）。本闸把「真源 → 六处派生」逐项钉死，并禁止再写回字面量。
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  STORE_DEFS, STORE_NAMES, PORTABLE_KEY_FIELDS, DESKTOP_KEY_PATHS,
  SYNC_STORES, LOCAL_ONLY_STORES, DESKTOP_SIDECAR_STORES, PORTABLE_SIDECAR_STORES,
  storesByTier, keyPathOf, isKnownStore, isLocalOnlyStore,
} from '../src/lib/storage/schemaRegistry'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}
const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8')

// ---------- 一、JSON 结构完整性 ----------
const raw = JSON.parse(read('shared/storeSchema.json')) as { version: number; stores: unknown[] }
ok('真源存在且是 v1', raw.version === 1 && Array.isArray(raw.stores))
ok('store 名无重复', new Set(STORE_NAMES).size === STORE_NAMES.length)
ok('每个 store 四元组齐全（keyPath/tier/sync/export）',
  STORE_NAMES.every(n => {
    const d = STORE_DEFS[n]
    return !!d.keyPath && !!d.tier && !!d.syncPolicy && !!d.exportPolicy && Array.isArray(d.indexes)
  }))
ok('tier 取值合法', STORE_NAMES.every(n => ['hot', 'warm', 'cold-cas', 'ledger', 'derived'].includes(STORE_DEFS[n].tier)))
ok('syncPolicy 取值合法', STORE_NAMES.every(n => ['sync', 'local-only'].includes(STORE_DEFS[n].syncPolicy)))
ok('exportPolicy 取值合法', STORE_NAMES.every(n => ['inline', 'cas', 'strip'].includes(STORE_DEFS[n].exportPolicy)))
ok('platforms 取值合法', STORE_NAMES.every(n => ['both', 'desktop', 'portable'].includes(STORE_DEFS[n].platforms)))

// ---------- 二、派生结果与 3.8.0 基线逐项一致 ----------
const EXPECT_DESKTOP: Record<string, string> = {
  projects: 'id', volumes: 'id', chapters: 'id', tableRows: 'id',
  cardRecords: 'id', snapshots: 'id', trash: 'id', backups: 'id', backupPayloads: 'id',
  formData: 'tabId', meta: 'key', dailyStats: 'key', settingsKV: 'key',
  tavernReports: 'id', aiRuns: 'id', worlds: 'id',
  revisionJobs: 'id', revisionPayloads: 'id', taskHeads: 'id', taskUnits: 'id',
}
const EXPECT_PORTABLE = { ...EXPECT_DESKTOP, vecRows: 'id', kbDocs: 'id', kbBodies: 'id' }
const EXPECT_SYNC = [
  'projects', 'volumes', 'chapters', 'formData', 'tableRows', 'cardRecords',
  'meta', 'snapshots', 'dailyStats', 'settingsKV', 'trash', 'backups', 'backupPayloads', 'tavernReports',
  'aiRuns', 'worlds', 'revisionJobs', 'revisionPayloads', 'taskHeads', 'taskUnits',
]
const EXPECT_LOCAL_ONLY = ['snapshots', 'backups', 'backupPayloads', 'revisionPayloads', 'taskHeads', 'taskUnits']

const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
// 主键映射是对象：键顺序无意义，按稳定排序比对
const eqMap = (a: Record<string, string>, b: Record<string, string>) => {
  const norm = (m: Record<string, string>) => Object.keys(m).sort().map(k => `${k}=${m[k]}`)
  return eq(norm(a), norm(b))
}
ok('桌面主键映射与 3.8.0 逐项一致', eqMap(DESKTOP_KEY_PATHS, EXPECT_DESKTOP), JSON.stringify(DESKTOP_KEY_PATHS))
ok('便携主键映射与 3.8.0 逐项一致', eqMap(PORTABLE_KEY_FIELDS, EXPECT_PORTABLE), JSON.stringify(PORTABLE_KEY_FIELDS))
ok('SYNC_STORES 与 3.8.0 逐项一致（含顺序）', eq(SYNC_STORES, EXPECT_SYNC), JSON.stringify(SYNC_STORES))
ok('LOCAL_ONLY_STORES 与 3.8.0 逐项一致', eq(LOCAL_ONLY_STORES, EXPECT_LOCAL_ONLY))
ok('桌面外置白名单为三类 cold-cas 按条载荷',
  eq(DESKTOP_SIDECAR_STORES, ['snapshots', 'backupPayloads', 'revisionPayloads']))
ok('便携外置白名单含三类按条载荷 + 三个整表派生库',
  eq(PORTABLE_SIDECAR_STORES, ['snapshots', 'backupPayloads', 'revisionPayloads', 'vecRows', 'kbDocs', 'kbBodies']))
ok('未知 store 按 id 兜底（与旧 ?? 行为一致）', keyPathOf('__nope__') === 'id' && !isKnownStore('__nope__'))
ok('isLocalOnlyStore 与清单同源', isLocalOnlyStore('backups') && isLocalOnlyStore('snapshots') && !isLocalOnlyStore('chapters'))
ok('分层查询可用（cold-cas 含四类不可变载荷）',
  eq(storesByTier('cold-cas'), ['snapshots', 'backups', 'backupPayloads', 'revisionPayloads']))

// ---------- 三、六处调用点已改为派生，禁止回写字面量 ----------
const desktopSrc = read('src/lib/app/desktop.ts')
ok('desktop.KEY_PATHS 来自注册表', /DESKTOP_KEY_PATHS/.test(desktopSrc) && !/backupPayloads: 'id',\s*formData/.test(desktopSrc))
const opsSrc = read('src/lib/storage/storeOps.ts')
ok('storeOps.PORTABLE_KEY_FIELDS 来自注册表', /schemaRegistry/.test(opsSrc) && !/vecRows: 'id', kbDocs/.test(opsSrc))
const syncSrc = read('src/lib/sync/syncCore.ts')
ok('syncCore 三份清单来自注册表', /schemaRegistry/.test(syncSrc) && !/'projects', 'volumes', 'chapters'/.test(syncSrc))
const mainSrc = read('electron/main.cjs')
ok('主进程外置白名单来自 JSON', /STORE_SCHEMA/.test(mainSrc) && !/new Set\(\['backupPayloads'\]\)/.test(mainSrc))
const portableSrc = read('scripts/portable-server.mjs')
ok('便携服务外置白名单来自 JSON',
  /STORE_SCHEMA/.test(portableSrc) && !/new Set\(\['backupPayloads', 'vecRows', 'kbDocs', 'kbBodies'\]\)/.test(portableSrc))
const mockSrc = read('tests/mock-memory.ts')
ok('测试桩主键映射来自注册表', /DESKTOP_KEY_PATHS/.test(mockSrc) && !/tavernReports: 'id',\s*\n\s*aiRuns/.test(mockSrc))

// ---------- 四、打包清单带真源 ----------
// 3.8.0 · S2：shared/ 下多了两端共用的分域引擎（v3Store.cjs），打包改成整目录通配
const builderYml = read('electron-builder.yml')
ok('桌面打包包含 shared/（真源 + 分域引擎）',
  /shared\/\*\*\/\*/.test(builderYml) || builderYml.includes('shared/storeSchema.json'))
const portablePkgSrc = read('scripts/build-portable-pkg.mjs')
const copiesAllShared = portablePkgSrc.includes("copyTree(path.join(root, 'shared')")
ok('便携打包复制 shared/storeSchema.json',
  copiesAllShared || portablePkgSrc.includes("'shared', 'storeSchema.json'"))
ok('便携打包复制 shared/v3Store.cjs',
  copiesAllShared || portablePkgSrc.includes("'shared', 'v3Store.cjs'"))
ok('便携打包预检包含 shared 全量核心模块',
  ['shared/storeSchema.json', 'shared/v3Store.cjs', 'shared/casStore.cjs', 'shared/indexStore.cjs', 'shared/vecBinaryStore.cjs']
    .every((p) => portablePkgSrc.includes(p)))
ok('便携打包包含服务拆出的同目录子模块（漏一个包内就启动失败）',
  ['portable-static.mjs', 'portable-kb-txn.mjs', 'portable-blob-routes.mjs', 'portable-agent-routes.mjs', 'portable-data-routes.mjs']
    .every((p) => portablePkgSrc.includes(`scripts/${p}`)))

console.log(`\n———— storageSchemaRegistry：${pass} 通过 / ${fail} 失败 ————`)
if (fail > 0) process.exit(1)
