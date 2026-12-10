// ============ MCP Prompts（3.9.0）============
//
// 纯文本提示词：不读取作品数据，也不经过宿主 / 模式闸。
// 提示词要求 Agent 先用 yfe_* 工具读取已保存数据，再按约束产出；
// 只在参数里拼接项目 / 章节 ID（截断到 200 字符），不拼接正文。

const ID_LIMIT = 200

const ARGUMENTS = [
  { name: 'projectId', description: '可选：目标项目 ID。只作为调用范围提示，不含作品内容。', required: false },
  { name: 'chapterId', description: '可选：目标章节 ID（配合 projectId 使用）。', required: false },
]

function contextLines(args) {
  const lines = []
  if (typeof args?.projectId === 'string' && args.projectId.trim()) lines.push(`- 目标项目 ID：${args.projectId.trim().slice(0, ID_LIMIT)}`)
  if (typeof args?.chapterId === 'string' && args.chapterId.trim()) lines.push(`- 目标章节 ID：${args.chapterId.trim().slice(0, ID_LIMIT)}`)
  if (!lines.length) return ''
  return `调用上下文：\n${lines.join('\n')}\n\n先用 yfe_get_project / yfe_read_chapter 等只读工具读取已保存数据；未授权或未打开时如实说明，不要编造。\n\n`
}

export const MCP_PROMPTS = [
  {
    name: 'yfe_polish_deai',
    description: '去 AI 味润色：在保持情节、设定、人称与伏笔不变的前提下改写指定章节。',
    arguments: ARGUMENTS,
    build: args => `${contextLines(args)}请对目标章节做「去 AI 味」润色：\n1. 先读取本章与相关设定，确认人物口吻、时间线与伏笔，不得改变事实。\n2. 主要处理：套话与排比堆砌、过度解释、每段收束句、空洞形容词、机械转折、重复句式。\n3. 保留作者原有叙事视角与节奏；不新增情节、不删关键信息。\n4. 输出改写后的正文（或逐段差异），并单列一份「改动说明」：每处改动的原因与风险。\n5. 如涉及覆盖写入，先说明将修改的章节与版本，由作者确认后再调用写工具。`,
  },
  {
    name: 'yfe_outline_deduce',
    description: '大纲推演：基于现有设定与章节进度，推演下一卷 / 下一阶段的分卷大纲与事件链。',
    arguments: ARGUMENTS,
    build: args => `${contextLines(args)}请为当前项目做一次大纲推演：\n1. 先读取项目概览、分卷、章节、主要角色与未回收伏笔。\n2. 产出一份分卷 / 阶段大纲：定位、起止点、事件链、爽点节奏、主要冲突与转折。\n3. 明确哪些伏笔在本卷埋设、推进或回收；标出依赖的前置条件。\n4. 给出 2–3 个可选走向与各自代价，不要替作者拍板。\n5. 输出为结构化清单；若写回大纲栏目，先读取旧值并征求作者确认。`,
  },
  {
    name: 'yfe_logic_audit',
    description: '逻辑审计：检查时间线、人物动机、规则一致性与伏笔回收，只报告不改稿。',
    arguments: ARGUMENTS,
    build: args => `${contextLines(args)}请对当前项目做一次逻辑审计（只读，不修改作品）：\n1. 读取设定、章节台账、角色档案、伏笔追踪与相关正文。\n2. 检查：时间线与地点冲突、人物动机与能力前后矛盾、世界规则例外、称谓与关系错位、伏笔埋设后无回收或前置不足。\n3. 每条问题给出：位置（章节 / 设定）、证据摘录、影响、修改建议与置信度。\n4. 无法确认的疑点单列「待人工核对」，不要臆断。\n5. 最后按严重度排序；如需保存报告，调用 yfe_save_check_report 前先说明。`,
  },
  {
    name: 'yfe_char_bio_extract',
    description: '角色小传提取：从角色卡、关系表与相关章节中整理指定角色的小传与证据链。',
    arguments: ARGUMENTS,
    build: args => `${contextLines(args)}请为指定角色整理一份角色小传：\n1. 读取角色卡、角色关系表、出场章节与相关伏笔。\n2. 输出：身份与外貌、性格与口吻、目标与恐惧、关键关系、成长 / 变化线、尚未回收的伏笔。\n3. 每条结论标注证据来源（章节标题或设定条目）；证据不足时明确写「待补充」。\n4. 不把推测写成事实；不泄露作者标注为 D 级（终结 / 弃用）的条目。\n5. 如需写回角色卡，先读取字段旧值并征求作者确认。`,
  },
]

export function listPrompts() {
  return MCP_PROMPTS.map(prompt => ({ name: prompt.name, description: prompt.description, arguments: prompt.arguments }))
}

/** 未知提示词返回 null（上层映射为 -32602）。 */
export function getPrompt(name, args) {
  const prompt = MCP_PROMPTS.find(item => item.name === name)
  if (!prompt) return null
  return {
    description: prompt.description,
    messages: [{ role: 'user', content: { type: 'text', text: prompt.build(args && typeof args === 'object' ? args : {}) } }],
  }
}
