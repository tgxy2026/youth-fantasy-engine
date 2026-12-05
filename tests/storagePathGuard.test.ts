// 数据目录网盘识别（3.8.2 深查）—— 纯函数，只做提示，不阻断
import { detectCloudSyncDir, cloudSyncWarning } from '@/lib/app/storagePathGuard'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const cases: Array<[string | null, string | null]> = [
  ['C:\\Users\\a\\OneDrive\\文档\\youth-fantasy-engine-data.json', 'OneDrive'],
  ['D:\\BaiduNetdiskDownload\\yfe\\data.json', '百度网盘'],
  ['D:\\WPS Cloud Files\\yfe\\data.json', 'WPS 云'],
  ['C:\\Users\\a\\Nutstore\\我的坚果云\\yfe', '坚果云'],
  ['/Users/a/Dropbox/yfe/data.json', 'Dropbox'],
  ['C:\\Users\\a\\iCloudDrive\\yfe', 'iCloud Drive'],
  ['D:\\阿里云盘\\小说\\yfe', '阿里云盘'],
  ['C:\\Users\\a\\Documents\\youth-fantasy-engine-data.json', null],
  ['D:\\WORK\\青春幻想引擎\\本机存储\\data.json', null],
  ['', null],
  [null, null],
]
for (const [p, expect] of cases) {
  const got = detectCloudSyncDir(p)
  ok(`识别 ${String(p).slice(0, 42) || '(空)'} ⇒ ${String(expect)}`, got === expect, `实际 ${String(got)}`)
}

const warn = cloudSyncWarning('OneDrive')
ok('警示文案同时说明「整库覆盖」和「换设备先关闭」',
  warn.includes('整文件') && warn.includes('整库覆盖') && warn.includes('关闭软件'))

console.log(`\nstoragePathGuard: ${pass} passed, ${fail} failed`)
if (fail) process.exitCode = 1
