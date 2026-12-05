#!/usr/bin/env node
/**
 * CAS 备份恢复工具（3.8.2）
 *
 * 用法：
 *   node scripts/repair/recover-backups.mjs "D:/某处/数据目录"                # 只扫描，列出能救什么
 *   node scripts/repair/recover-backups.mjs "D:/某处/数据目录" --out "D:/救援" # 每个项目导出最新一份
 *   node scripts/repair/recover-backups.mjs "D:/某处/数据目录" --out "D:/救援" --all  # 39 份全导出
 *
 * 只读源目录；导出的是可直接用「导入数据文件」（桌面整库）或「导入迁移包」（单本）打开的项目包。
 */
import { scanBackups } from './recoverBackupsCore.mjs'

function parseArgs(argv) {
  const out = { dataDir: '', outDir: null, all: false }
  const rest = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--out' || a === '-o') out.outDir = argv[++i] ?? null
    else if (a === '--all') out.all = true
    else if (a === '--help' || a === '-h') out.help = true
    else rest.push(a)
  }
  out.dataDir = rest[0] ?? ''
  return out
}

const args = parseArgs(process.argv.slice(2))
if (args.help || !args.dataDir) {
  console.log(`CAS 备份恢复工具
用法：
  node scripts/repair/recover-backups.mjs <数据文件所在目录> [--out <导出目录>] [--all]

说明：
  · 不加 --out 只扫描并列出可恢复的备份，不写任何文件；
  · 默认每个项目只导出「最新一份」，--all 导出全部（含同一本书的旧版本）；
  · 只读源目录；导出文件可直接用软件里的「导入数据文件 / 导入迁移包」打开。`)
  process.exit(args.help ? 0 : 2)
}

scanBackups({ dataDir: args.dataDir, outDir: args.outDir, all: args.all })
  .then((r) => {
    if (!r.ok) { console.error('❌ ' + r.error); process.exit(1) }
    const usable = r.items.filter(i => !i.skipped)
    console.log(`备份载荷：共 ${r.total ?? r.items.length} 份，可恢复 ${usable.length} 份`)
    for (const it of usable) {
      console.log(`  · ${it.projectName} · ${new Date(it.exportedAt || Date.now()).toLocaleString('zh-CN')} · ${it.chapters} 章 / ${it.words} 字`)
    }
    const skipped = r.items.filter(i => i.skipped)
    if (skipped.length) console.log(`跳过 ${skipped.length} 份媒体片（图片，不影响文字恢复）`)
    if (r.errors.length) {
      console.log(`⚠ 有 ${r.errors.length} 份读取失败（已跳过，未拼半份）：`)
      for (const e of r.errors.slice(0, 8)) console.log(`  - ${e.id.slice(0, 8)}：${e.reason}`)
    }
    if (r.exported.length) {
      console.log(`✅ 已导出 ${r.exported.length} 份到：${r.exported[0].file.replace(/[\\/][^\\/]*$/, '')}`)
      console.log(`   报告：${r.reportPath}`)
    } else if (!args.outDir) {
      console.log('（未加 --out，仅扫描；加 --out <目录> 才会导出）')
    }
  })
  .catch((e) => { console.error('❌ ' + (e?.stack || e)); process.exit(1) })
