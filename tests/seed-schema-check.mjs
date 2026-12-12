/**
 * 示范项目种子数据 ↔ schema 对账检查
 * 运行：node tests/seed-schema-check.mjs
 *
 * 把 `src/data/seedBase.json`、`seedVol3.json`、`seedInstitutions.json` 中全部卡片键
 * （「模块名::字段名」）、角色卡覆盖字段与表格列名逐一对账 `TABS` schema。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import esbuild from 'esbuild'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

if (typeof globalThis.localStorage === 'undefined') {
  const mem = new Map()
  globalThis.localStorage = {
    getItem: k => (mem.has(String(k)) ? mem.get(String(k)) : null),
    setItem: (k, v) => { mem.set(String(k), String(v)) },
    removeItem: k => { mem.delete(String(k)) },
    clear: () => { mem.clear() },
    key: i => [...mem.keys()][i] ?? null,
    get length() { return mem.size },
  }
}

const stubDb = {
  name: 'stub-db',
  setup(build) {
    build.onResolve({ filter: /\.\/db$/ }, () => ({ path: 'db', namespace: 'stub' }))
    build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents: 'export function getAllVolumes(){return Promise.resolve([])}',
      loader: 'js',
    }))
  },
}

const tmp = path.join(os.tmpdir(), `yfe-schema-${Date.now()}.mjs`)
await esbuild.build({
  entryPoints: [path.join(ROOT, 'src', 'lib', 'schema.ts')],
  bundle: true, format: 'esm', outfile: tmp, platform: 'node', plugins: [stubDb], logLevel: 'silent',
})
const { TABS } = await import(pathToFileURL(tmp).href)
fs.rmSync(tmp, { force: true })

const schemaTabs = {}
for (const t of TABS) {
  schemaTabs[t.id] = {
    modules: (t.modules || []).map(m => ({ name: m.name, fields: m.fields.map(f => f.name) })),
    columns: (t.columns || []).map(c => c.name),
  }
}

const readJson = rel => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'))
const seedBase = readJson('src/data/seedBase.json')
const seedVol3 = readJson('src/data/seedVol3.json')
const seedInst = readJson('src/data/seedInstitutions.json')

const errors = []
const warns = []
let checked = 0

function checkCardKeys(tabId, keys, warnMissing = false) {
  const def = schemaTabs[tabId]
  if (!def) { errors.push(`未知页签(卡片): ${tabId}`); return }
  if (!def.modules.length) return
  const valid = new Set()
  def.modules.forEach(mo => mo.fields.forEach(f => valid.add(`${mo.name}::${f}`)))
  for (const k of keys) {
    if (!k.includes('::')) continue
    checked++
    if (!valid.has(k)) errors.push(`[${tabId}] 无效卡片键「${k}」——界面上会显示为空白`)
  }
  if (warnMissing) {
    const missing = [...valid].filter(v => !keys.includes(v))
    if (missing.length) warns.push(`[${tabId}] 未填字段 ${missing.length} 个: ${missing.slice(0, 4).join(' / ')}${missing.length > 4 ? ' …' : ''}`)
  }
}

// ---- A) 大纲卡片与制度并列子集：校验 '模块名::字段名' ----
const seenOutlineKeys = new Map()
for (const [tabId, , , data] of seedBase.OUTLINE_CARDS) {
  const keys = Object.keys(data)
  if (!seenOutlineKeys.has(tabId)) seenOutlineKeys.set(tabId, new Set())
  for (const k of keys) seenOutlineKeys.get(tabId).add(k)
  checkCardKeys(tabId, keys, false)
}
for (const co of seedVol3.VOL3_CHAPTER_OUTLINES) {
  const keys = Object.keys(co.data)
  for (const k of keys) seenOutlineKeys.get('chapter-outline').add(k)
  checkCardKeys('chapter-outline', keys, false)
}
for (const [tabId, keySet] of seenOutlineKeys) {
  const def = schemaTabs[tabId]
  const valid = def.modules.flatMap(mo => mo.fields.map(f => `${mo.name}::${f}`))
  const missing = valid.filter(v => !keySet.has(v))
  if (missing.length) warns.push(`[${tabId}] 未填字段 ${missing.length} 个: ${missing.slice(0, 4).join(' / ')}${missing.length > 4 ? ' …' : ''}`)
}
for (const [tabId, , data] of seedInst.INSTITUTION_SEED) {
  checkCardKeys(tabId, Object.keys(data), false)
}

// ---- B) 角色卡覆盖键：必须在目标页签字段表存在 ----
for (const [tabId, , , overrides] of seedBase.CHAR_CARDS) {
  const def = schemaTabs[tabId]
  if (!def) { errors.push(`未知页签(角色): ${tabId}`); continue }
  const fieldNames = new Set(def.modules.flatMap(mo => mo.fields))
  for (const k of Object.keys(overrides)) {
    checked++
    if (!fieldNames.has(k)) errors.push(`[${tabId}] 无效角色字段「${k}」`)
  }
}

// ---- C) 表格型：校验列名（「上级」为通用树形列）----
const EXTRA_OK = new Set(['上级'])
for (const [tabId, data] of [...seedBase.BASE_TABLE_ROWS, ...seedVol3.VOL3_TABLE_ROWS]) {
  const def = schemaTabs[tabId]
  if (!def) { errors.push(`未知页签(表格): ${tabId}`); continue }
  if (!def.columns.length) continue
  const valid = new Set(def.columns)
  for (const k of Object.keys(data)) {
    checked++
    if (!valid.has(k) && !EXTRA_OK.has(k)) errors.push(`[${tabId}] 无效列名「${k}」`)
  }
}

for (const w of warns) console.log('· ' + w)
if (warns.length) console.log('---')
if (errors.length) {
  for (const e of errors) console.error('✗ ' + e)
  console.error(`\n❌ ${errors.length} 处问题（校验 ${checked} 个键）`)
  process.exit(1)
}
console.log(`✅ 种子数据与 schema 完全一致（校验 ${checked} 个键${warns.length ? `，${warns.length} 条未填提示` : ''}）`)
