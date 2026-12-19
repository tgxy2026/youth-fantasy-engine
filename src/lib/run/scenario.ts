/**
 * 跑团互动 · 场景卡与场景模板（4.0 · Phase C）
 *
 * 【它是什么】一局开始前的「这一幕是什么」：标题 / 前提 / 目标 / 幕结构（可选）。
 *   🔴 **不造第二个场景描述源**：地点 / 时间 / 在场 / 描述仍走 `RunSession.scene`（TavernScene，
 *      由既有 `sceneText()` 渲染）；本文件的 `scenario` 只放模组元信息，两者不重复、不互相覆盖。
 *
 * 【内置模板】3 个最小模板（调查 / 密室 / 追踪）只写「前提 + 目标 + 幕结构」，**不写死剧情**；
 *   作者可在新建向导里改，也可以从空白开始。
 *
 * 【边界】纯逻辑 + 常量：不碰 React / db / AI。
 */
import type { RunScenario, RunScenarioAct } from '@/lib/run/runTypes'

export interface RunScenarioTemplate {
  id: string
  name: string
  /** 一句话说明这个模板适合什么局 */
  hint: string
  scenario: RunScenario
}

/** 3 个最小场景模板（只给骨架：前提 / 目标 / 幕结构；不预设真相与结局） */
export const SCENARIO_TEMPLATES: readonly RunScenarioTemplate[] = [
  {
    id: 'investigate',
    name: '调查 · 未归的人',
    hint: '适合从一桩失踪或异常入手，靠走访与取证拼出时间线',
    scenario: {
      title: '未归的人',
      premise: '一名手艺人昨夜未归，工坊门锁完好，桌上的座钟停在三点十七分，最值钱的那件作品被砸毁在地。',
      goal: '查明失踪者去了哪里，以及他为何在离开前亲手砸毁自己的作品。',
      acts: [
        { title: '接案', purpose: '认识委托人，拿到第一手说法与可疑之处' },
        { title: '查访', purpose: '走访工坊与街坊，把零散线索拼成时间线' },
        { title: '对质', purpose: '找到当事人或知情者，面对真相的代价' },
      ],
    },
  },
  {
    id: 'locked-room',
    name: '密室 · 反锁的书房',
    hint: '适合以「不可能犯罪」为核心，靠现场取证与逻辑排除推进',
    scenario: {
      title: '反锁的书房',
      premise: '书房从里面反锁，主人倒在桌边；钥匙在屋内，窗户紧闭，雨从昨夜下到今晨。',
      goal: '在天亮之前还原密室是怎么形成的，并指出是谁、用了什么手法。',
      acts: [
        { title: '勘查', purpose: '检查门窗、家具与死者状态，记录一切反常' },
        { title: '推演', purpose: '结合证词与物证，提出并检验密室手法' },
        { title: '揭破', purpose: '当众还原手法，逼出真正的动机' },
      ],
    },
  },
  {
    id: 'pursuit',
    name: '追踪 · 雨夜骡队',
    hint: '适合节奏偏紧的追逐与抉择：追上线头，并决定怎么处置',
    scenario: {
      title: '雨夜骡队',
      premise: '一支运货骡队在雨夜离开码头，留下一串被雨水冲散的蹄印和一张没寄出的提货单。',
      goal: '在货被运出城之前追上线头，决定是拦下它，还是看清它最终到了谁手里。',
      acts: [
        { title: '寻迹', purpose: '沿着蹄印与提货单追查骡队的去向' },
        { title: '追截', purpose: '抢在交接前靠近目标，判断对手的底细' },
        { title: '抉择', purpose: '拦下货物或放长线，承担由此带来的后果' },
      ],
    },
  },
]

/** 按 id 取一份模板的深拷贝；找不到返回 null（不抛） */
export function cloneScenarioTemplate(id: string): RunScenario | null {
  const tpl = SCENARIO_TEMPLATES.find(t => t.id === id)
  if (!tpl) return null
  return cloneScenario(tpl.scenario)
}

/** 场景卡深拷贝（避免模板对象被直接引用后改坏常量） */
export function cloneScenario(s: RunScenario): RunScenario {
  const out: RunScenario = {
    title: String(s.title ?? ''),
    premise: String(s.premise ?? ''),
    goal: String(s.goal ?? ''),
  }
  if (s.acts?.length) out.acts = s.acts.map(a => ({ title: String(a.title ?? ''), purpose: String(a.purpose ?? '') }))
  return out
}

/** 把故事剧本（六栏里的名称 / 情境 / 目标）转成场景卡骨架（不自动编造幕结构） */
export function scenarioFromScript(script: { name?: string; situation?: string; goal?: string }): RunScenario {
  return {
    title: String(script.name ?? '').trim() || '未命名剧本',
    premise: String(script.situation ?? '').trim(),
    goal: String(script.goal ?? '').trim(),
  }
}

const MAX_TITLE = 60
const MAX_PREMISE = 600
const MAX_GOAL = 300
const MAX_ACTS = 6
const MAX_ACT_TITLE = 40
const MAX_ACT_PURPOSE = 200

/**
 * 校验场景卡（界面保存前 / 测试用）。返回人话错误清单；空数组 = 通过。
 * 三条必填：标题 / 前提 / 目标；幕结构可空，但每项标题非空且最多 6 幕。
 * （校验同时兜住提示词预算：字段长度都有上限，场景层不会无限膨胀。）
 */
export function validateScenario(s: RunScenario): string[] {
  const errs: string[] = []
  const title = String(s.title ?? '').trim()
  const premise = String(s.premise ?? '').trim()
  const goal = String(s.goal ?? '').trim()
  if (!title) errs.push('场景标题不能为空')
  else if (title.length > MAX_TITLE) errs.push(`场景标题最多 ${MAX_TITLE} 字`)
  if (!premise) errs.push('场景前提不能为空')
  else if (premise.length > MAX_PREMISE) errs.push(`场景前提最多 ${MAX_PREMISE} 字`)
  if (!goal) errs.push('场景目标不能为空')
  else if (goal.length > MAX_GOAL) errs.push(`场景目标最多 ${MAX_GOAL} 字`)
  const acts = s.acts ?? []
  if (acts.length > MAX_ACTS) errs.push(`幕结构最多 ${MAX_ACTS} 幕`)
  for (let i = 0; i < acts.length; i++) {
    const a = acts[i]
    const t = String(a.title ?? '').trim()
    if (!t) errs.push(`第 ${i + 1} 幕缺标题`)
    else if (t.length > MAX_ACT_TITLE) errs.push(`第 ${i + 1} 幕标题最多 ${MAX_ACT_TITLE} 字`)
    if (String(a.purpose ?? '').length > MAX_ACT_PURPOSE) errs.push(`第 ${i + 1} 幕作用最多 ${MAX_ACT_PURPOSE} 字`)
  }
  return errs
}

/** 把「每行：标题｜作用」的文本解析成幕结构（新建向导 / 场景面板用） */
export function parseActsText(text: string): RunScenarioAct[] {
  const acts: RunScenarioAct[] = []
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const [title, ...rest] = line.split(/[｜|]/)
    const purpose = rest.join('｜').trim()
    const t = title.trim()
    if (!t && !purpose) continue
    acts.push({ title: t, purpose })
  }
  return acts
}

/** 把幕结构格式化成「每行：标题｜作用」的文本（与 parseActsText 往返） */
export function actsToText(acts?: RunScenarioAct[]): string {
  return (acts ?? []).map(a => `${a.title}${a.purpose ? `｜${a.purpose}` : ''}`).join('\n')
}

/**
 * 渲染场景卡提示词层。空白 / 无内容 ⇒ 空串（整层不出现，旧 prompt 不受影响）。
 * 🔴 只渲染 scenario 字段；地点 / 时间 / 在场由 `sceneText()` 的「这一场」层负责，不重复。
 */
export function buildScenarioLayer(s?: RunScenario | null): string {
  if (!s) return ''
  const title = String(s.title ?? '').trim()
  const premise = String(s.premise ?? '').trim()
  const goal = String(s.goal ?? '').trim()
  const acts = (s.acts ?? []).filter(a => String(a.title ?? '').trim() || String(a.purpose ?? '').trim())
  if (!title && !premise && !goal && !acts.length) return ''
  const lines: string[] = ['〖这一幕（场景卡）〗']
  if (title) lines.push(`标题：${title}`)
  if (premise) lines.push(`前提：${premise}`)
  if (goal) lines.push(`目标：${goal}`)
  if (acts.length) {
    lines.push('幕结构：')
    acts.forEach((a, i) => {
      const t = String(a.title ?? '').trim()
      const p = String(a.purpose ?? '').trim()
      lines.push(`· 第 ${i + 1} 幕${t ? ` ${t}` : ''}${p ? ` —— ${p}` : ''}`)
    })
  }
  lines.push('这是模组骨架：按玩家的行动推进或改道，不替玩家做决定，也不提前揭晓未写出的真相。')
  return lines.join('\n')
}
