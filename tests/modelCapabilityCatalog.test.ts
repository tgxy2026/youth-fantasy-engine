// 3.8.0 · M1-B：模型能力词典 · 单测
//
// 盯四件事：
//   ① 命中口径（精确 / 前缀 / 中转前缀归一）；
//   ② 优先级：手动覆盖 ＞ 实测 ＞ 词典 ＞ 保守默认；
//   ③ 🔴 词典**不得**自动改变请求形态（capabilitiesOf 仍为 unknown / 不下发结构格式）；
//   ④ 防守：未知模型给出保守值，不伪造窗口。
import {
  CATALOG_VERSION, lookupCatalog, resolveModelFacts,
} from '../src/lib/ai/modelCapabilityCatalog'
import { capabilitiesOf } from '../src/lib/ai/modelCapabilities'
import { FALLBACK_WINDOW } from '../src/lib/ai/modelCapacity'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

console.log('\n—— modelCapabilityCatalog 用例开始 ——')

// ---------- ① 命中口径 ----------
{
  const ds = lookupCatalog('deepseek-r1')
  ok('精确命中 deepseek-r1', !!ds && ds.facts.disableSampling === true && ds.facts.contextWindow === 65536)
  ok('前缀命中 gpt-5-mini', lookupCatalog('gpt-5-mini')?.label === 'GPT-5')
  ok('中转前缀归一（openai/gpt-4o）', lookupCatalog('openai/gpt-4o')?.label === 'GPT-4o')
  ok('大小写不敏感', lookupCatalog('DeepSeek-R1')?.label === 'DeepSeek R1')
  ok('未知模型不命中', lookupCatalog('some-unknown-model') === null)
  ok('空串不命中', lookupCatalog('') === null)
  ok('版本戳非空（改词典时递增）', CATALOG_VERSION.length > 4)
}

// ---------- ② 优先级 ----------
{
  const manual = resolveModelFacts('kimi-k2-0905', { override: { contextWindow: 200000, structuredOutput: 'json-schema' } })
  ok('手动覆盖优先', manual.source === 'manual' && manual.contextWindow === 200000 && manual.structuredOutput === 'json-schema')

  const tested = resolveModelFacts('kimi-k2-0905', { tested: { jsonObject: true } })
  ok('实测高于词典', tested.source === 'tested')
  ok('实测时窗口仍取词典值', tested.contextWindow === 131072)

  const catalog = resolveModelFacts('kimi-k2-0905')
  ok('无覆盖无实测 ⇒ 命中词典', catalog.source === 'catalog' && catalog.contextWindow === 131072)
  ok('词典标出固定采样', catalog.disableSampling === true)

  const unknown = resolveModelFacts('totally-unknown-model')
  ok('未知模型 ⇒ 保守默认', unknown.source === 'default' && unknown.contextWindow === FALLBACK_WINDOW)
  ok('未知模型不给结构格式建议', unknown.structuredOutput === undefined)
}

// ---------- ③ 🔴 词典不是凭据 ----------
{
  const caps = capabilitiesOf('deepseek-r1')
  ok('🔴 词典不会让 capabilitiesOf 变成 user-config', caps.source === 'unknown', String(caps.source))
  ok('🔴 词典不会自动下发结构格式', caps.structuredOutput === 'none', String(caps.structuredOutput))
}

// ---------- ④ 手动窗口的边界 ----------
{
  const tiny = resolveModelFacts('gpt-4o', { override: { contextWindow: 100 } })
  ok('手动填了也照实回显（不悄悄改数）', tiny.contextWindow === 100)
}

console.log(`\n${fail === 0 ? '✅' : '❌'} 共 ${pass + fail} 项，通过 ${pass}，失败 ${fail}`)
if (fail) process.exit(1)
