// 4.0.3 专项硬线检查（第六轮 · 云同步安全不变量 + 层级编号统一）。
//
// 把 4.0.3 修复过的几类「平时不报错、一旦回退就静默丢数据 / 撞号 / 爆流量」的契约
// 沉淀成确定性硬线：
//   1. `sync.cold-cas-local-only`  —— shared/storeSchema.json 中所有外置 cold-cas 表必须为 local-only
//   2. `sync.remote-no-cache`      —— electron/remoteSync.cjs 必须显式禁用 HTTP 缓存（cache: 'no-store'）
//   3. `sync.bak-outside-dir`      —— electron/syncIpc.cjs 必须支持将 .bak 移出网盘同步目录（backupDir）
//   4. `sync.subfile-traversal`    —— electron/syncIpc.cjs 子目录读写必须校验 ALLOWED_SUBDIRS 且拦穿越字符
//   5. `sync.base-hash-empty-guard`—— src/lib/sync/syncMerge.ts 的 bHash 删除分支必须带 !localHasContent 守卫
//   6. `autocode.shared-helper`    —— 所有 UI / AI / 导入 / MCP 建行入口禁止裸调 nextAutoCode(，须统一走 nextAutoCodeForTab(
import fs from 'node:fs'
import path from 'node:path'
import { stripComments } from './source-text.mjs'

/** 必须走 nextAutoCodeForTab() 的表格建行入口（防层级编号 父级编号-NNN 漂移） */
export const AUTOCODE_UNIFIED_FILES = [
  'src/components/sheets/useTableTree.ts',
  'src/components/sheets/useTableAiWriteback.ts',
  'src/components/sheets/useTableSheetModel.ts',
  'src/lib/storage/tableIO.ts',
  'src/lib/agentHost/batchTableOps.ts',
  'src/lib/agentHost/executorWriteOps.ts',
  'src/lib/agentHost/mapExtraOps.ts',
  'src/lib/agentHost/mapOps.ts',
]

function readText(root, rel) {
  const abs = path.join(root, rel)
  if (!fs.existsSync(abs)) return null
  return fs.readFileSync(abs, 'utf8')
}

/**
 * 扫描 4.0.3 云同步安全与层级编号统一硬线（纯文件检查，支持注入 read）。
 * @param {string} root
 * @param {{ read?: (rel: string) => string | null }} [opts]
 */
export function scanProjectChecks(root, opts = {}) {
  const read = opts.read ?? (rel => readText(root, rel))
  const findings = []
  let checked = 0

  // 1. cold-cas 外置表必须 local-only（避免冷载荷塞回 .yfe 翻倍炸 64MB 上限）
  const schemaRaw = read('shared/storeSchema.json')
  checked++
  if (!schemaRaw) {
    findings.push({ rule: 'sync.cold-cas-local-only', file: 'shared/storeSchema.json', line: 1, message: '缺失存储 schema 真源 shared/storeSchema.json' })
  } else {
    try {
      const schema = JSON.parse(schemaRaw)
      for (const s of schema.stores ?? []) {
        if (s?.tier === 'cold-cas' && s?.external?.desktop && s.syncPolicy !== 'local-only') {
          findings.push({
            rule: 'sync.cold-cas-local-only',
            file: 'shared/storeSchema.json',
            line: 1,
            message: `冷存储外置表 ${s.name} 的 syncPolicy 必须为 local-only（当前为 ${s.syncPolicy}），否则会随 .yfe 双倍同步`,
          })
        }
      }
    } catch {
      findings.push({ rule: 'sync.cold-cas-local-only', file: 'shared/storeSchema.json', line: 1, message: 'shared/storeSchema.json 无法解析为 JSON' })
    }
  }

  // 2. remoteSync.cjs 必须禁用 HTTP 缓存
  const remoteSrc = read('electron/remoteSync.cjs')
  checked++
  if (!remoteSrc || !/cache:\s*'no-store'/.test(stripComments(remoteSrc))) {
    findings.push({
      rule: 'sync.remote-no-cache',
      file: 'electron/remoteSync.cjs',
      line: 1,
      message: "electron/remoteSync.cjs 必须设置 cache: 'no-store'（防止代理/CDN 缓存制造假 409）",
    })
  }

  // 3. syncIpc.cjs 必须支持 backupDir 外迁与子目录防穿越守卫
  const ipcSrc = read('electron/syncIpc.cjs')
  checked++
  if (!ipcSrc) {
    findings.push({ rule: 'sync.bak-outside-dir', file: 'electron/syncIpc.cjs', line: 1, message: '缺失 electron/syncIpc.cjs' })
  } else {
    const clean = stripComments(ipcSrc)
    if (!/\bbackupDir\b/.test(clean) || !/copyFile\(/.test(clean)) {
      findings.push({
        rule: 'sync.bak-outside-dir',
        file: 'electron/syncIpc.cjs',
        line: 1,
        message: 'electron/syncIpc.cjs 必须支持 backupDir 外迁 .yfe.bak（用 copyFile 兼容跨盘符）',
      })
    }
    if (!/ALLOWED_SUBDIRS\.has\(/.test(clean) || !/includes\('\.\.'\)/.test(clean)) {
      findings.push({
        rule: 'sync.subfile-traversal',
        file: 'electron/syncIpc.cjs',
        line: 1,
        message: 'electron/syncIpc.cjs 的子目录读写必须校验 ALLOWED_SUBDIRS 并拦截 .. 路径穿越',
      })
    }
  }

  // 4. syncMerge.ts 的 bHash 删除分支必须守住 !localHasContent
  const mergeSrc = read('src/lib/sync/syncMerge.ts')
  checked++
  if (!mergeSrc || !/bHash === undefined \|\| !localHasContent/.test(stripComments(mergeSrc))) {
    findings.push({
      rule: 'sync.base-hash-empty-guard',
      file: 'src/lib/sync/syncMerge.ts',
      line: 1,
      message: 'src/lib/sync/syncMerge.ts 的 bHash 删除判断必须包含 !localHasContent 守卫，防空库误删云端整库',
    })
  }

  // 5. 层级编号统一：所有建行入口禁止裸调 nextAutoCode(
  for (const rel of AUTOCODE_UNIFIED_FILES) {
    checked++
    const src = read(rel)
    if (!src) {
      findings.push({ rule: 'autocode.shared-helper', file: rel, line: 1, message: `登记的自动编号入口文件不存在：${rel}` })
      continue
    }
    const lines = stripComments(src).split(/\r?\n/)
    lines.forEach((l, idx) => {
      if (/\bnextAutoCode\s*\(/.test(l)) {
        findings.push({
          rule: 'autocode.shared-helper',
          file: rel,
          line: idx + 1,
          message: `禁止直接调用裸 nextAutoCode()，请统一改用 nextAutoCodeForTab() 以兼容父级-NNN 子编号：${l.trim().slice(0, 80)}`,
        })
      }
    })
  }

  return { checks: checked, findings }
}
