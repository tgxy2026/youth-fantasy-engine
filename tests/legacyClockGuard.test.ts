// 旧版整库 vs v3 的时钟判定（3.8.2 真机点验前抽出的纯函数）
import { createRequire } from 'node:module'
import path from 'node:path'

const nodeRequire = createRequire(import.meta.url)
const mod = nodeRequire(path.join(process.cwd(), 'electron', 'legacyClockGuard.cjs')) as {
  classifyLegacy: (i: { legacySavedAt: number; v3Latest: number; now: number; hasStores: boolean }) => string
}

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const NOW = Date.UTC(2026, 11, 5, 1, 0, 0)
const H = 3600_000
const D = 24 * H
const cases: Array<[string, { legacySavedAt: number; v3Latest: number; now: number; hasStores: boolean }, string]> = [
  ['正常：旧文件晚 10 秒 ⇒ 用旧文件', { legacySavedAt: NOW + 10_000, v3Latest: NOW, now: NOW, hasStores: true }, 'prefer-legacy'],
  ['边界：只晚 5 秒 ⇒ 不采用（容差内）', { legacySavedAt: NOW + 5000, v3Latest: NOW, now: NOW, hasStores: true }, 'ignore'],
  ['正常：旧文件更早 ⇒ 用 v3', { legacySavedAt: NOW - H, v3Latest: NOW, now: NOW, hasStores: true }, 'ignore'],
  ['旧文件存在但空库 ⇒ 不判', { legacySavedAt: NOW + D, v3Latest: NOW, now: NOW, hasStores: false }, 'ignore'],
  ['时钟回拨：旧文件时间在未来 1 小时 ⇒ 可疑', { legacySavedAt: NOW + H, v3Latest: NOW, now: NOW, hasStores: true }, 'clock-uncertain'],
  ['时钟回拨：未来 1 年 ⇒ 可疑（绝不静默采用/忽略）', { legacySavedAt: NOW + 365 * D, v3Latest: NOW, now: NOW, hasStores: true }, 'clock-uncertain'],
  ['系统时间被调回 2020：旧文件 2026 的时间 ⇒ 可疑', { legacySavedAt: Date.UTC(2026, 11, 5), v3Latest: Date.UTC(2020, 0, 1), now: Date.UTC(2020, 0, 2), hasStores: true }, 'clock-uncertain'],
  ['v3 来自未来（同样可疑）：旧文件晚 10 秒仍按更新处理', { legacySavedAt: NOW + 10_000, v3Latest: NOW + D, now: NOW, hasStores: true }, 'ignore'],
  ['未来 4 分钟（容差内）且晚 10 秒 ⇒ 用旧文件', { legacySavedAt: NOW + 4 * 60_000, v3Latest: NOW, now: NOW, hasStores: true }, 'prefer-legacy'],
  ['未来 6 分钟 ⇒ 可疑', { legacySavedAt: NOW + 6 * 60_000, v3Latest: NOW, now: NOW, hasStores: true }, 'clock-uncertain'],
]
for (const [name, input, expect] of cases) {
  const got = mod.classifyLegacy(input)
  ok(name, got === expect, `实际 ${got}`)
}

console.log(`\nlegacyClockGuard: ${pass} passed, ${fail} failed`)
if (fail) process.exitCode = 1
