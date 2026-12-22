// ============ 4.0.3 · 按设备分文件目录同步 & 网盘冲突副本匹配 ============
import path from 'node:path'
import { createRequire } from 'node:module'
import { createSyncCodec } from '../src/lib/sync/syncCodec'
import { CLOUD_FILE_NAME } from '../src/lib/sync/syncTransport'
import type { DeviceDirFs, DeviceDirEntry } from '../src/lib/sync/deviceDirTransport'

const mem = new Map<string, string>()
;(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
  setItem: (k: string, v: string) => { mem.set(k, v) },
  removeItem: (k: string) => { mem.delete(k) },
  clear: () => mem.clear(),
  key: () => null,
  length: 0,
}

const { createDeviceDirTransport, mergeDeviceSnapshots } = await import('../src/lib/sync/deviceDirTransport')
const { markDeleted, resetTombs, isDeleted } = await import('../src/lib/sync/syncTombstone')

const nodeRequire = createRequire(import.meta.url)
const { CONFLICT_COPY_RE } = nodeRequire(path.join(process.cwd(), 'electron/syncIpc.cjs')) as { CONFLICT_COPY_RE: RegExp }

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

function makeMemFs() {
  const store = new Map<string, { text: string; mtimeMs: number }>()
  let legacyText: string | null = null
  const key = (dir: string, sub: string, name: string) => `${dir}/${sub}/${name}`
  const fs: DeviceDirFs = {
    async listDir(dir, sub) {
      const prefix = `${dir}/${sub}/`
      const files: DeviceDirEntry[] = []
      for (const [k, v] of store) {
        if (k.startsWith(prefix)) {
          files.push({ name: k.slice(prefix.length), size: v.text.length, mtimeMs: v.mtimeMs })
        }
      }
      return { ok: true, files }
    },
    async readSubfile(dir, sub, name) {
      const hit = store.get(key(dir, sub, name))
      return { ok: true, text: hit ? hit.text : null }
    },
    async writeSubfile(dir, sub, name, text) {
      store.set(key(dir, sub, name), { text, mtimeMs: Date.now() })
      return { ok: true, error: null }
    },
    async readLegacyFile() {
      return { ok: true, text: legacyText }
    },
  }
  return { fs, store, setLegacy: (t: string | null) => { legacyText = t } }
}

async function main() {
  const KEY = 'test-dev-key'
  const codec = createSyncCodec(KEY)
  const DIR = '/sync'

  // ① 双设备离线各自写入不同章节与同一设定卡不同字段 → 物理零冲突合并
  {
    resetTombs(); mem.clear()
    const { fs, store } = makeMemFs()
    const devA = createDeviceDirTransport(DIR, 'dev-a', fs)
    const devB = createDeviceDirTransport(DIR, 'dev-b', fs)
    devA.setCode(KEY); devB.setCode(KEY)

    const encA = await codec.encryptObj({
      chapters: [{ id: 'ch1', title: '第一章', content: 'A写', updatedAt: 100 }],
      cardRecords: [{ id: 'card1', name: '主角', data: { 境界: '筑基' }, updatedAt: 100 }],
    })
    const encB = await codec.encryptObj({
      chapters: [{ id: 'ch2', title: '第二章', content: 'B写', updatedAt: 200 }],
      cardRecords: [{ id: 'card1', name: '主角', data: { 外貌: '黑发' }, updatedAt: 200 }],
    })
    const pA = await devA.push(0, encA)
    const pB = await devB.push(0, encB)
    ok('① 双设备各自写入独立文件均直接成功（无 409）', pA.status === 200 && pB.status === 200)
    ok('① 同步目录生成两个独立设备文件',
      store.has(`${DIR}/devices/dev-a.yfe`) && store.has(`${DIR}/devices/dev-b.yfe`))

    const pulled = await devA.pull()
    ok('① pull 返回合并快照', pulled.status === 200 && !!pulled.enc)
    const merged = await codec.decryptObj(pulled.enc!)
    ok('① 两台设备的新增章节全部保留',
      merged.chapters?.length === 2, JSON.stringify(merged.chapters))
    const cardData = (merged.cardRecords?.[0]?.data || {}) as Record<string, string>
    ok('① 同一设定卡不同字段自动合并',
      cardData['境界'] === '筑基' && cardData['外貌'] === '黑发', JSON.stringify(cardData))
  }

  // ② 跨设备墓碑传播：A 删除 ch1 → 写入 tombstones/dev-a.json → B 拉取后 ch1 删除生效
  {
    resetTombs(); mem.clear()
    const { fs, store } = makeMemFs()
    const devA = createDeviceDirTransport(DIR, 'dev-a', fs)
    const devB = createDeviceDirTransport(DIR, 'dev-b', fs)
    devA.setCode(KEY); devB.setCode(KEY)

    const encB = await codec.encryptObj({
      chapters: [{ id: 'ch1', title: '旧章', content: '旧内容', updatedAt: 100 }],
    })
    await devB.push(0, encB)
    // A 明确删除 ch1（删除时间晚于 100）
    markDeleted('chapters', ['ch1'])
    const encA = await codec.encryptObj({ chapters: [] })
    await devA.push(0, encA)
    ok('② A 设备写出独立墓碑文件', store.has(`${DIR}/tombstones/dev-a.json`))

    // 模拟 B 机重启（清空本机墓碑），拉取时从共享墓碑目录读回
    resetTombs()
    const pulled = await devB.pull()
    const merged = await codec.decryptObj(pulled.enc!)
    ok('② 共享墓碑生效：ch1 被跨设备删除', (merged.chapters ?? []).length === 0, JSON.stringify(merged.chapters))
    ok('② 远端墓碑被合入本机墓碑表', isDeleted('chapters', 'ch1'))
  }

  // ③ 兼容旧版单文件平滑迁入
  {
    resetTombs(); mem.clear()
    const { fs, setLegacy } = makeMemFs()
    const legacyEnc = await codec.encryptObj({ projects: [{ id: 'p_old', name: '老书' }] })
    setLegacy(JSON.stringify({ rev: 5, version: 'old-v5', enc: legacyEnc }))
    const dev = createDeviceDirTransport(DIR, 'dev-new', fs)
    dev.setCode(KEY)
    const pulled = await dev.pull()
    const decoded = await codec.decryptObj(pulled.enc!)
    ok('③ devices/ 为空时自动兼容读取旧版单文件',
      pulled.status === 200 && decoded.projects?.[0]?.id === 'p_old', JSON.stringify(decoded.projects))
  }

  // ④ mergeDeviceSnapshots 纯函数边界
  {
    const out = mergeDeviceSnapshots([
      { deviceId: 'a', ts: 100, stores: { chapters: [{ id: 'c1', content: 'old', updatedAt: 100 }] } },
      { deviceId: 'b', ts: 200, stores: { chapters: [{ id: 'c1', content: 'new', updatedAt: 200 }] } },
    ], { chapters: { c1: 150 } })
    ok('④ 记录修改时间晚于墓碑（删后重建）时保留新记录',
      out.chapters?.[0]?.content === 'new', JSON.stringify(out.chapters))
  }

  // ⑤ 冲突副本正则覆盖常见第三方网盘命名，且不误伤正文件名
  {
    const hits = [
      '青春幻想引擎-同步数据 (冲突副本 2026-12-22).yfe',
      '青春幻想引擎-同步数据 (DESKTOP-ABC 的冲突副本).yfe',
      '青春幻想引擎-同步数据 (conflicted copy).yfe',
      '青春幻想引擎-同步数据 (1).yfe',
      '青春幻想引擎-同步数据-20261222-183000.yfe',
    ]
    ok('⑤ 冲突副本正则命中常见网盘副本命名', hits.every(n => CONFLICT_COPY_RE.test(n)))
    ok('⑤ 冲突副本正则不误伤标准同步文件名', !CONFLICT_COPY_RE.test(CLOUD_FILE_NAME))
  }

  console.log(`\n———— deviceDirSync：${pass} 通过 / ${fail} 失败 ————`)
  if (fail) process.exit(1)
}

main().catch(e => { console.log('FAIL 异常:', e); process.exit(1) })
