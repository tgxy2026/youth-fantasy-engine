// 3.9.0 · 三档开书预设与渐进解锁（C1）纯逻辑测试。
import {
  PROJECT_PRESETS, presetOf, presetProjectSpec, missingLockedOf,
  recommendUpgrades, mergeFeaturesForUpgrade, UPGRADE_MILESTONE_WORDS, UPGRADE_MILESTONE_CHAPTERS,
} from '../src/lib/app/projectPresets'
import { LOCKED_IDS, STRONG_DEPS, resolveFeatures } from '../src/lib/schema'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const lightweight = presetOf('lightweight')
const standard = presetOf('standard')
const full = presetOf('full')

ok('三档预设齐全', PROJECT_PRESETS.length === 3 && ['lightweight', 'standard', 'full'].every(id => PROJECT_PRESETS.some(p => p.id === id)))
ok('轻量预设映射为 custom', lightweight.projectType === 'custom')
ok('标准预设映射为 custom', standard.projectType === 'custom')
ok('完整预设映射为 full', full.projectType === 'full' && full.features.length === 0)
ok('完整预设不向 createProject 传 features', !('features' in presetProjectSpec('full')))
ok('轻量 preset 传给 createProject 带 features', (presetProjectSpec('lightweight').features ?? []).length === lightweight.features.length)

for (const preset of [lightweight, standard]) {
  ok(`${preset.name} · 覆盖全部 LOCKED_IDS`, missingLockedOf(preset).length === 0, missingLockedOf(preset).join(','))
  ok(`${preset.name} · 等于 resolveFeatures(selected) 的解析结果`,
    JSON.stringify([...preset.features].sort()) === JSON.stringify([...resolveFeatures(new Set(preset.selected))].sort()))
  const missingDeps: string[] = []
  for (const id of preset.features) {
    for (const dep of STRONG_DEPS[id] ?? []) if (!preset.features.includes(dep)) missingDeps.push(`${id}->${dep}`)
  }
  ok(`${preset.name} · STRONG_DEPS 闭合`, missingDeps.length === 0, missingDeps.join(','))
}

ok('轻量预设包含核心入口', ['positioning', 'char-main', 'chapter-outline'].every(id => lightweight.features.includes(id)))
ok('轻量预设不默认开伏笔 / 时间脉络', !lightweight.features.includes('foreshadow') && !lightweight.features.includes('timeline'))
ok('标准预设补齐世界 / 大纲 / 伏笔 / 时间脉络',
  ['worldbase', 'power', 'char-secondary', 'char-bio', 'relations', 'master', 'volume-outline', 'foreshadow', 'timeline', 'chapter-master'].every(id => standard.features.includes(id)))
ok('标准预设覆盖轻量集', lightweight.features.every(id => standard.features.includes(id)))

// 里程碑
{
  const below = { words: UPGRADE_MILESTONE_WORDS - 1, chapters: UPGRADE_MILESTONE_CHAPTERS - 1 }
  const atWords = { words: UPGRADE_MILESTONE_WORDS, chapters: 1 }
  const atChapters = { words: 10, chapters: UPGRADE_MILESTONE_CHAPTERS }
  ok('未达里程碑不建议', recommendUpgrades(lightweight.features, below).length === 0)
  ok('达到 1 万字建议缺失模块', recommendUpgrades(lightweight.features, atWords).map(i => i.id).join(',') === 'foreshadow,timeline,relations')
  ok('达到 3 章同样触发', recommendUpgrades(lightweight.features, atChapters).length === 3)
  const partial = [...lightweight.features, 'foreshadow']
  ok('已开启的模块不再建议', recommendUpgrades(partial, atWords).map(i => i.id).join(',') === 'timeline,relations')
  ok('标准预设通常没有可建议项', recommendUpgrades(standard.features, atWords).length === 0)
}

// 增量合并：只增不减
{
  const current = [...lightweight.features, 'bookbreak']
  const merged = mergeFeaturesForUpgrade(current, ['foreshadow', 'relations'])
  ok('升级合并保留用户已开模块', current.every(id => merged.includes(id)))
  ok('升级合并加入新模块与依赖', merged.includes('foreshadow') && merged.includes('relations') && merged.includes('char-main'))
  ok('升级合并不会移除锁定项', LOCKED_IDS.every(id => merged.includes(id)))
  ok('升级合并幂等', mergeFeaturesForUpgrade(merged, ['foreshadow']).length === merged.length)
}

console.log(`\nprojectPresets: ${pass} passed, ${fail} failed`)
if (fail > 0) process.exitCode = 1
