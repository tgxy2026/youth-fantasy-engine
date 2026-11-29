// 3.8.0 · M1-A：全模型安全闭环 · 核验闸
//
// 盯两件事：
//   ① 采样参数被拒 → 会话内记忆 → 作者确认后落 `disableSampling`（不是替作者静默改配置）；
//   ② 所有**带密钥**的出口都走统一通道（aiFetch / 主进程代理），不回退到裸 fetch；
//      转写 / 联网检索 / 线协议 / 嵌入都在其中。
import fs from 'node:fs'
import path from 'node:path'
import {
  clearSamplingRejected, isSamplingRejected, listSamplingRejected, markSamplingRejected,
  samplingGuardVersion, subscribeSamplingGuard,
} from '../src/lib/aiCore/samplingGuard'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const SRC = fs.existsSync(path.join(process.cwd(), 'src'))
  ? path.join(process.cwd(), 'src')
  : path.join(process.cwd(), '..', 'src')
const read = (rel: string) => fs.readFileSync(path.join(SRC, rel), 'utf8')

console.log('\n—— credentialLoop 用例开始 ——')

// ---------- ① 采样拒绝记忆 + 订阅 ----------
{
  const before = samplingGuardVersion()
  let hits = 0
  const off = subscribeSamplingGuard(() => { hits++ })
  markSamplingRejected('p1', 'kimi-k2')
  ok('撞到 400 后标记生效', isSamplingRejected('p1', 'kimi-k2'))
  ok('清单里带端点 + 模型', listSamplingRejected().some(r => r.providerId === 'p1' && r.model === 'kimi-k2'))
  ok('订阅者收到变化', hits === 1 && samplingGuardVersion() > before)
  markSamplingRejected('p1', 'kimi-k2')
  ok('重复标记不重复通知', hits === 1)
  clearSamplingRejected('p1', 'kimi-k2')
  ok('清除后不再阻止发送', !isSamplingRejected('p1', 'kimi-k2'))
  off()
}

// ---------- ② 确认落盘入口（源码闸）----------
{
  const notice = read('components/settings/SamplingGuardNotice.tsx')
  ok('设置页有「经作者确认才保存」的入口', notice.includes('confirmDialog(') && notice.includes('saveProviders('))
  ok('写入的是 disableSampling = true', notice.includes('disableSampling: true'))
  const settingsPage = read('components/settings/ModelSettingsPanel.tsx')
  ok('确认入口挂在「模型设置」页', /<SamplingGuardNotice\b/.test(settingsPage) && settingsPage.includes('refreshSignal='))
  ok('取消勾选会清记忆（下次真打一次）', read('components/settings/AIConfigFields.tsx').includes('clearSamplingRejected('))
}

// ---------- ③ 带密钥出口统一走 aiFetch / 代理 ----------
{
  const transcribe = read('lib/aiCore/transcribe.ts')
  ok('转写带密钥走 aiFetch + 凭证引用', transcribe.includes('aiFetch(') && transcribe.includes('vaultRequest('))
  ok('转写保存走凭证仓', transcribe.includes('stashSecret(REF_TRANSCRIBE'))

  const search = read('lib/ai/webSearch.ts')
  ok('联网检索带密钥走 aiFetch', search.includes('aiFetch(') && search.includes('vaultRequest('))

  const PROTOCOLS = ['ollama.ts', 'openaiChat.ts', 'anthropic.ts', 'gemini.ts', 'openaiResponses.ts']
  for (const f of PROTOCOLS) {
    const t = read(`lib/aiCore/protocols/${f}`)
    ok(`线协议 ${f} 走 fetchWithTimeout（内含 aiFetch）`, t.includes('fetchWithTimeout') && !/(^|[^a-zA-Z])fetch\(/m.test(t))
  }

  const transport = read('lib/aiCore/transport.ts')
  ok('传输层唯一出口是 aiFetch', transport.includes('aiFetch('))
  ok('🔴 传输层不回退到裸 fetch', !/(^|[^a-zA-Z])fetch\(/m.test(transport))

  const embed = read('components/settings/EmbeddingIndexPanel.tsx')
  ok('嵌入索引按 providerId 复用、不要求第二把钥匙', embed.includes('providerId'))
  const searchPanel = read('components/settings/SearchSettingsPanel.tsx')
  ok('检索配置读不出时给 degraded 只读态（不覆盖作者数据）', searchPanel.includes('degraded'))
}

// ---------- ④ 用量 / 账本不带密钥 ----------
{
  const usage = read('lib/aiCore/usage.ts')
  const runTypes = read('lib/ai/aiRunTypes.ts')
  ok('用量结构里没有 apiKey 字段', !/apiKey/.test(usage))
  ok('账本调用结构里没有 apiKey 字段', !/apiKey/.test(runTypes))
}

console.log(`\n${fail === 0 ? '✅' : '❌'} 共 ${pass + fail} 项，通过 ${pass}，失败 ${fail}`)
if (fail) process.exit(1)
