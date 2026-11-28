/**
 * 酒馆模式 · 类型定义
 *
 * 来源：《酒馆模式_完整落地方案.md》第 3.3 节。
 * 本文件**只有类型与常量**，不含任何逻辑（读写见 tavernStore.ts，提示词见 tavernPrompt.ts）。
 *
 * 两条线的数据归属（方案 3.1）：
 *   · 剧情模式 —— 归属当前小说项目（项目级 settingsKV）；推演报告落 `tavernReports` 表
 *   · 自由模式 —— **全局**（全局 meta），不绑任何项目，删项目也不会跟着没
 */

// 3.8.0 拆分收尾：变量类型 / 故事剧本 / 在场调度分别下沉到 varTypes.ts、storyTypes.ts、cast.ts，
// 这里原样 re-export，既有 `@/lib/tavern/types` 导入路径全部保持可用。
import type { CharVars, TavernVars } from './varTypes'
import type { ScriptSnapshot, StorySettingSnapshot } from './storyTypes'

export * from './varTypes'
export * from './storyTypes'
export * from './cast'

// ==================== 通用 ====================

export type TavernMessage = {
  id: string
  role: 'user' | 'assistant' | 'system'
  /** 自由模式多角色同场时，标记这句是谁说的（角色卡 id）；用户为 undefined */
  speakerId?: string
  content: string
  at: number
  /** 被编辑过（用于 UI 标记） */
  edited?: boolean
  /**
   * 已隐藏：**不进上下文**（组装时跳过），但界面仍显示（灰显）、可随时恢复。
   * 长对话里「这段先别让 Ta 记得」用它。
   * ⚠️ 排除的唯一出口在 prompt.ts 的 toChatMessages 与 memory.ts 的水位线，别在别处再判一次。
   */
  hidden?: boolean
  /**
   * 多候选（T3 swipe，2026-10-05）。**只在控制面板开关打开时才写**，否则恒为 undefined。
   *
   * 语义：这条回复生成过的所有版本，按生成顺序排列；`content` **始终等于**
   * `variants[variantIdx]` 的那一份（即「当前选中的候选」）。长度 ≤1 时界面不显示翻页。
   *
   * 为什么挂在消息上而不是另开一张表：候选的生命周期与它所属的消息**完全一致** ——
   * 消息被删/被分支截断/被回滚，候选就该跟着走。另存一份必然要做孤儿清理，
   * 而项目已有「迁移只走 runMigrations」的纪律，能不引入新表就不引入。
   */
  variants?: string[]
  /** 当前选中的候选下标（缺省视为 0，兼容只有单一 content 的老数据） */
  variantIdx?: number
  /**
   * 开场白（2026-10-09）：本条是剧本开场白 —— 界面按「场景引入」**独立显示**，不画成某一方的气泡。
   *
   * 🔴 **仅供界面**：组装请求时只取 `role` 与 `content`（`engine.ts` 的两处出口都是这样 map 的），
   *    所以加这个字段**不改变发给模型的任何内容**。开场白仍以 `role: 'user'` 落库
   *    （理由见 `script.ts` 的 `openingToMessage`：标成 assistant 会让模型应答自己）。
   *    老数据没有这个字段 —— 由 `isOpeningMessage()` 按「第一条 + user + 内容等于剧本快照开场白」兜底识别。
   */
  opening?: boolean
}

export type TavernModelRef = {
  /** 引用项目既有 provider 列表里的 id（见 ai.ts 的 AIProvider）——不复制一份模型配置 */
  providerId: string
}

export type TavernParams = {
  temperature?: number
  topP?: number
  topK?: number
  repeatPenalty?: number
  /**
   * 词频惩罚（2026-09-16 新增）：按「同一个词出现过几次」扣分。
   * 见 `paramGuide.ts` 的 `GUIDE_FREQUENCY_PENALTY` —— 它治的是「跨轮反复用同一个动作词」。
   */
  frequencyPenalty?: number
  /**
   * 重复/词频/存在三种惩罚**共用的回看窗口**（词元数）。
   * 出厂 512；Ollama 自带默认只有 64（≈50 个汉字），跨轮复读在射程之外，所以必须显式下发。
   * 见 `GUIDE_REPEAT_LAST_N`。
   */
  repeatLastN?: number
  presencePenalty?: number
  numCtx?: number
  /** 上下文总预算（字符） */
  contextBudget?: number
}

/**
 * 剧情推演的「设定层来源」（老大 2026-09-14 选 A 档）。
 *
 * 起因：项目资料每轮全量注入（示范项目实测 4662 字、丢 11 段），加上协议 3244 字，
 * 默认预算被吃满 → 留给对话历史的额度算出来是 0（21 条消息只剩开场一条）。
 * 而后端已经有「背景设定」（world.ts）—— 作者提炼过的精简稿（≤2400 字、可开关）。
 * 所以给出这一档开关，让作者自己决定「用原始资料还是用提炼稿」。
 *
 *   · 'both'   —— 项目原始资料 + 本场背景设定（**默认**，= 加开关之前的行为）
 *   · 'digest' —— 设定层只留骨架（作品概览 + 章节清单），世界交给背景设定
 *   · 'raw'    —— 只用项目原始资料，不注入背景设定
 */
export type PlotContextSource = 'both' | 'digest' | 'raw'

/** 协议档位：叙事向（剧情默认）/ 聊天向（自由默认）。见方案 5.3 */
export type TavernTone = 'narrative' | 'chat'

/**
 * 「客观描写」档位（自由对话）：沉浸感靠对白之外的东西撑起来 ——
 * Ta出场时的穿着与姿态、环境的光线与声音、情绪落到手上的小动作。
 *
 * 为什么做成档位而不是写死：聊天向默认要短句快节奏，硬塞描写会盖过对白；
 * 而有些场景（约会、初见、久别重逢）作者就是想要那份「看得见」的质感。
 */
export type SceneDescLevel = 'off' | 'light' | 'standard' | 'rich'

/** 记忆水位线：已总结到哪一条消息（关机/失败/中途退出都不丢不重） */
export type TavernWatermark = { messageId: string; at: number }

/**
 * 临时导演指令（B2，老大 2026-09-14 接受）。
 *
 * 与「本场补充要求」的区别：那个是设置层里的一条常驻规则（每轮都进 system，离生成点很远）；
 * 这个是**会按深度插进对话历史**的一次性指令（ST 的 depth prompt / author's note 思路）——
 * 「越靠近生成点影响越大」是实测结论，所以插历史比塞 system 管用。
 *
 * 内容按协议的 R4 元指令通道包装（`「…」`），模型照做后继续演，不当成角色说过的话。
 */
export type TavernDirectorNote = {
  /** 指令正文（不用自己加「」，注入时会包） */
  text: string
  /** 插在倒数第几条**之前**：1 = 紧贴生成点。默认 4（贴死末尾会盖过用户刚说的那句） */
  depth: number
  /** 还剩几轮生效：成功产出一次减 1，扣到 0 自动清除 */
  turnsLeft: number
}

// ==================== 剧情模式 ====================

export type CastRole = 'user' | 'ai' | 'silent'
export type TavernMode = 'immersive' | 'director'   // 沉浸 / 导演

export type TavernCast = {
  cardId: string        // 小说项目里 CardRecord 的 id
  role: CastRole
  /** 该角色所处的页签（char-main / char-secondary / char-npc），用于事实边界过滤 */
  tabId: string
  /** 冗余存角色名：卡片被删后列表仍可读 */
  name: string
}

/**
 * 检查点：场内的一个「路标」，之后无论聊成什么样都能一键回到那一刻。
 *
 * 🔴 **连记忆一起存** —— 回滚要还原的是「那一刻的完整状态」。只把消息截回去、记忆不动的话，
 *    记忆里会留着被截掉那段「未来」，模型就会引用还没发生的事（现象是"它怎么知道这个"，
 *    很难反推回原因）。
 */
export type TavernCheckpoint = {
  id: string
  /** 用户起的名字（留空则界面显示「第 N 条」） */
  label: string
  /** 存点时的消息条数：回到这里 = 截到这里 */
  messageCount: number
  watermark?: TavernWatermark
  /** 存点时的本场记忆（见上：必须一起存） */
  memory?: string
  at: number
}

/** 回滚前的自动备份（**只留一层**）—— 让「回滚」可一键撤销，而不是不可逆 */
export type TavernRollbackUndo = {
  messages: TavernMessage[]
  watermark?: TavernWatermark
  memory?: string
  at: number
}

export type TavernSession = {
  id: string
  title: string
  mode: TavernMode
  /** 叙事锚点：章节 id。之后的内容一律不带入上下文 */
  anchorChapterId: string
  /** 冗余存章标题，列表展示用（章被删也不变空白） */
  anchorChapterLabel: string
  cast: TavernCast[]
  /** 开场：轻表单 + 自由描述（两种模式共用同一套字段） */
  scene: TavernScene
  messages: TavernMessage[]
  model: TavernModelRef
  params: TavernParams
  /** 记忆总结水位线：已总结到哪一条消息 id */
  watermark?: TavernWatermark
  /** 是否继承上一次推演的记忆（见方案 5.4 / 6.9） */
  inheritMemoryFrom?: string
  /** 本场推演的六栏记忆（会话级） */
  memory?: string
  /** 场内的检查点（回到这里 = 消息截回去 + 记忆与水位线一并还原） */
  checkpoints?: TavernCheckpoint[]
  /** 回滚前的自动备份：存在就说明可以「撤销上次回滚」 */
  undoSnapshot?: TavernRollbackUndo
  /** 在场调度（A6）：健谈度与静音。语义见 CastDirection，两模式共用同一套 */
  muted?: string[]
  talkativity?: Record<string, number>
  /** 临时导演指令（B2）：按深度插进历史，只影响接下来 N 轮 */
  directorNote?: TavernDirectorNote
  createdAt: number
  updatedAt: number
}

/** 扮演设定：给 AI 演「像」用的，塞行为不塞设定（方案 6.4） */
export type CastSetting = {
  /** 口吻：Ta怎么说话 */
  voice: string
  /** 称呼你的方式 */
  address: string
  /** 知识边界：哪些事Ta不知道 */
  unknown: string
  /** 禁忌与底线：碰了会怎样 */
  taboo: string
  /** 在意的事：软肋 */
  care: string
  /** 绝不会做的事：防 OOC */
  never: string
}

/** 扮演设定的空值（UI 表单初值 / store 兜底，单一真源） */
export const EMPTY_CAST_SETTING: CastSetting = {
  voice: '', address: '', unknown: '', taboo: '', care: '', never: '',
}

/** 六栏是否填过任何内容（UI 显示「已设定」标记用） */
export function hasCastSetting(cs?: Partial<CastSetting> | null): boolean {
  return !!cs && Object.values(cs).some(v => typeof v === 'string' && v.trim())
}

export type TavernFindingLevel = '矛盾' | '漏洞' | '存疑'

export type TavernFinding = {
  id: string
  level: TavernFindingLevel
  /** 指向哪张表：'char-main' | 'relations' | 'timeline' | 'worldbase' | ... */
  targetTabId: string
  /** 指向具体行/卡片。找不到就降级成 level='存疑' 并留空 */
  targetRecordId?: string
  /** 冗余存名字，便于展示 */
  targetLabel?: string
  detail: string
  suggestion?: string
}

export type TavernReport = {
  id: string
  projectId: string
  sessionId: string
  sessionTitle: string
  anchorChapterId: string
  anchorChapterLabel: string
  cast: TavernCast[]
  mode: TavernMode
  /** 概览：这场戏成不成立，三五句话 */
  overview: string
  findings: TavernFinding[]
  createdAt: number
}

// ==================== 自由模式 ====================

export type FreeCharacter = {
  id: string
  /**
   * 归属哪个故事（空串 ＝ **自由状态**，不属于任何故事）。
   *
   * 【为什么会有自由状态】
   * 老大 2026-09-16 定：删故事**不删角色卡**（卡连着记忆与日记，删不得），
   * 只解除归属 → 这些卡必须有地方安身，于是落在列表独立的「未归属」分组里，
   * 随时能在编辑时重新挂到某个故事下。
   *
   * 🔴 判空一律用 `cardStoryId(c)`（`|| ''`），别直接比 undefined —— 老库没有这个字段。
   */
  storyId: string
  name: string
  avatar?: string          // dataURL
  // ── 角色卡正文：四章分块（第 0 章不要，协议已是内置常量）──
  /** 第 1 章 · 角色与设定的关系（世界观本身在故事层，见 story.ts） */
  world: string
  /** 第 2 章 · 人物档案 */
  profile: {
    externals: string      // 2.1 外在
    core: string           // 2.2 内核
    speech: string         // 2.3 语言特征
    relations: string      // 2.4 关系
    cannot: string         // 2.5 做不到的事
    knowledge: string      // 2.6 知识边界
  }
  /** 第 3 章 · 行为规范 */
  conduct: {
    perspective: string    // 视角与人称
    bottomLine: string     // 底线清单
    paceLock: string       // 进度锁
    rating: string         // 尺度
  }
  /** 第 4 章 · 示例对话 */
  examples: string
  /**
   * 关系状态（好感/信任/精神/心情/地点）—— **持久、跨会话累积**，存角色卡。
   *
   * 2026-09-16 老大反馈 #4：原先状态是会话级的（`session.vars`），换场清零；
   * 现在以角色卡为准，这一场处出来的好感下一场还在。模型每轮读取这里的
   * `values` + `notes` 作上下文，数值变化时把 `notes` 一并改写。
   * 界面入口有两处：角色卡编辑器的「本卡数值状态」区，与对话右栏「本场状态」。
   */
  vars?: CharVars
  /** 来自哪张小说角色卡（单向桥溯源用） */
  importedFrom?: { projectId: string; cardId: string; at: number }
  /**
   * **历史内置示范卡**的来源标记（值＝当时种子里那张卡原本的名字）。
   *
   * 🔴 2026-09-15 起项目**原生不再预填任何角色卡**（老大定）：那批示范自由卡已整批摘除
   *    （`seedCardData.ts` / `seedCards.ts` 已删）。本字段因此**已无任何读取方**，
   *    仅为兼容老库数据留在类型里 —— 别再基于它做判断：种子表都没了，
   *    按它「认内置卡」只会认出一批幽灵。
   *
   * 它当年解决的问题（留档）：原先「播种 / 格式升级 / 恢复内置版本」全按**名字**认卡，
   *    作者一改名系统就不认得（重建示范项目会再播一张原名卡，且那张卡拿不到升级）。
   *
   * 🔴 **不进导出文件**（`toCardFile` 会剔除）：本机溯源标记，别人导入后不该被当内置卡。
   */
  seededFrom?: string
  createdAt: number
  updatedAt: number
}

/**
 * 角色卡的稳定短码（4 位，取自 id 尾部）。
 *
 * 用途**只有一个**：同场出现**同名**角色卡时，让提示词里有一套模型能对照的标记
 * （`【角色卡 · 小满 #A1B2】`）。数据层从来以 `id` 为准 —— 记忆、发言归属都不依赖名字，
 * 所以同名卡彼此不会串档；会串的只有「模型读到的两段设定/记忆都叫小满」这一件事。
 *
 * ⚠️ 不要拿它当业务主键，也不要指望它对用户有含义 —— 它只是给人读的消歧标记。
 */
/**
 * 角色设定里「可被 AI 建议修改」的字段（2026-09-14，设定更新功能）。
 *
 * **不含 name**：改名会牵动索引、记忆键与会话，而且没人希望 AI 给自己改名。
 * 这里只是白名单 + 读写工具；提示词与界面**共用同一份**（见 revise.ts 与 TavernRevisionDialog）。
 */
export type CardFieldPath =
  | 'world'
  | 'profile.externals' | 'profile.core' | 'profile.speech' | 'profile.relations' | 'profile.cannot' | 'profile.knowledge'
  | 'conduct.perspective' | 'conduct.bottomLine' | 'conduct.paceLock' | 'conduct.rating'
  | 'examples'

/**
 * 字段清单。`when` 会**原样进提示词** —— 告诉模型「什么情况下才该动这一栏」，
 * 比只给字段名有效得多（否则它会把所有栏都改一遍以显得勤快）。
 */
export const CARD_FIELDS: { path: CardFieldPath; label: string; when: string }[] = [
  { path: 'profile.relations', label: '2.4 关系', when: '关系**定称**变了：在一起 / 分手 / 决裂 / 结盟 / 反目（写定义，不写经过）' },
  { path: 'profile.knowledge', label: '2.6 知识边界', when: '知道了原本不知道的事（秘密被揭开、身份暴露）' },
  { path: 'profile.core', label: '2.2 内核', when: '心境或立场被事件真正改变，Ta 已不是原来那个人' },
  { path: 'profile.externals', label: '2.1 外在', when: '外貌、穿着、身体状况变了（受伤、换发型、换常穿的衣服）' },
  { path: 'profile.speech', label: '2.3 语言特征', when: '说话方式变了（改口、不再叫昵称、不再用某种口癖）' },
  { path: 'profile.cannot', label: '2.5 做不到的事', when: '原本做不到的事做到了，或反过来做不到了' },
  { path: 'world', label: '1 角色与设定的关系', when: '身份 / 职业 / 处境 / 常去的地点发生变动（升职、失业、搬走、断亲）' },
  { path: 'conduct.paceLock', label: '3 进度锁', when: '关系阶段已经推进（或倒退），原来的锁不再适用' },
  { path: 'conduct.bottomLine', label: '3 底线清单', when: '底线被事件改写（新长出来的雷区）' },
  { path: 'conduct.rating', label: '3 尺度', when: '这段关系的尺度需要调整（很少见）' },
  { path: 'conduct.perspective', label: '3 视角与人称', when: '人称或视角需要改（极少见，多数情况别动）' },
  { path: 'examples', label: '4 示例对话', when: '口吻已变，现有示例不再代表 Ta 现在怎么说话' },
]

const FIELD_LABEL = new Map(CARD_FIELDS.map(f => [f.path as string, f.label]))

/** 字段路径 → 给人看的中文名（认不出就原样返回，别抛） */
export function fieldLabel(path: string): string {
  return FIELD_LABEL.get(path) ?? path
}

/** 这个路径是不是可改字段（解析模型输出时的白名单闸门） */
export function isCardField(path: string): path is CardFieldPath {
  return FIELD_LABEL.has(path)
}

/** 读一个字段的当前值 */
export function readCardField(c: FreeCharacter, path: CardFieldPath): string {
  switch (path) {
    case 'world': return c.world ?? ''
    case 'examples': return c.examples ?? ''
    case 'profile.externals': return c.profile?.externals ?? ''
    case 'profile.core': return c.profile?.core ?? ''
    case 'profile.speech': return c.profile?.speech ?? ''
    case 'profile.relations': return c.profile?.relations ?? ''
    case 'profile.cannot': return c.profile?.cannot ?? ''
    case 'profile.knowledge': return c.profile?.knowledge ?? ''
    case 'conduct.perspective': return c.conduct?.perspective ?? ''
    case 'conduct.bottomLine': return c.conduct?.bottomLine ?? ''
    case 'conduct.paceLock': return c.conduct?.paceLock ?? ''
    case 'conduct.rating': return c.conduct?.rating ?? ''
  }
}

/**
 * 写一个字段（返回新对象，不改原卡）。**整段替换** ——
 * AI 给出的 `after` 就是完整的新文本，不做"追加/拼接"（那会随着次数增长而累积成垃圾）。
 */
export function writeCardField(c: FreeCharacter, path: CardFieldPath, value: string): FreeCharacter {
  switch (path) {
    case 'world': return { ...c, world: value }
    case 'examples': return { ...c, examples: value }
    case 'profile.externals': return { ...c, profile: { ...c.profile, externals: value } }
    case 'profile.core': return { ...c, profile: { ...c.profile, core: value } }
    case 'profile.speech': return { ...c, profile: { ...c.profile, speech: value } }
    case 'profile.relations': return { ...c, profile: { ...c.profile, relations: value } }
    case 'profile.cannot': return { ...c, profile: { ...c.profile, cannot: value } }
    case 'profile.knowledge': return { ...c, profile: { ...c.profile, knowledge: value } }
    case 'conduct.perspective': return { ...c, conduct: { ...c.conduct, perspective: value } }
    case 'conduct.bottomLine': return { ...c, conduct: { ...c.conduct, bottomLine: value } }
    case 'conduct.paceLock': return { ...c, conduct: { ...c.conduct, paceLock: value } }
    case 'conduct.rating': return { ...c, conduct: { ...c.conduct, rating: value } }
  }
}

export function charTag(id: string): string {
  const s = String(id ?? '').replace(/[^0-9a-z]/gi, '').toUpperCase()
  return s.slice(-4).padStart(4, '0')
}

/**
 * 开场设定（轻表单 + 自由描述）。
 * 剧情模式必填（并配一个叙事锚点）；自由模式可选 —— 它没有锚点，但同样值得给第一轮一个场景。
 */
export type TavernScene = {
  place: string
  time: string
  /** 在场人物名 */
  present: string[]
  /** 自由描述 */
  description: string
}

export type FreeSession = {
  id: string
  /** 参演角色（**含**用户扮演的那个，如果有）；发言轮转与设定层会自动把他摘出去 */
  charIds: string[]
  /**
   * 这一场属于哪个故事（老大 2026-09-16 定：新建对话必须先选故事）。
   *
   * 为什么存一份而不是从角色卡反推：一场对话的**世界观**由故事提供，而「谁在场」是会变的 ——
   * 角色卡被删、被改归属之后，反推就得出另一个故事（甚至推不出来），左栏的树会自己搬家。
   * 可选是为了让旧会话仍能打开：读不到就按角色卡反推（`sessionStoryId`），推不出落「未归属」。
   */
  storyId?: string
  /**
   * 用户扮演的角色 id（可选）。不填 = 用户演他自己（旧行为）。
   *
   * 填了之后有两处变化：
   *   · AI 的身份层会写明「用户扮演：X」，于是它知道自己在**跟谁**对话，而不是跟一个默认角色；
   *   · X 由用户掌控 —— AI 不代写他的言行，也不再把他当自己的位子去轮转。
   */
  userCharId?: string
  title: string
  /**
   * 开场设定（可选）。自由模式**没有叙事锚点**，但同样值得给第一轮一个场景：
   * 新建对话时填的地点/时间/在场/描述会渲染成开场第一条消息（`buildOpeningMessage`），
   * 这里留一份原件，方便界面回看与二次编辑。旧数据没有这个字段 —— 可选，不做迁移。
   */
  scene?: TavernScene
  messages: TavernMessage[]
  model: TavernModelRef
  params: TavernParams
  watermark?: TavernWatermark
  /** 在场调度（A6）：健谈度与静音。语义见 CastDirection，两模式共用同一套 */
  muted?: string[]
  talkativity?: Record<string, number>
  /** 临时导演指令（B2）：按深度插进历史，只影响接下来 N 轮 */
  directorNote?: TavernDirectorNote
  /**
   * 本场变量（C2 第二步）：好感 / 信任 / 精神 / 心情 / 地点。
   * 由 AI 每隔 N 轮给一次增量，作者也可手改。**会话级**，见 TavernVars 的说明。
   */
  vars?: TavernVars
  /**
   * 这一场用的剧本（自由对话专用）。`scriptId` 只用于溯源与"再开一场同一剧本"，
   * 真正进上下文的是 `script` 这份**快照** —— 作者后来改了剧本，这一场不会跟着变。
   */
  scriptId?: string
  script?: ScriptSnapshot
  /**
   * 这一场的故事世界设定**快照**（2026-09-16，老大反馈 #5 / 决策 D1）。
   *
   * 与 `script` 同一个理由：故事设定是可编辑的，而「这一场当时是在哪份世界设定底下发生的」
   * 不该被后来的编辑悄悄改写。新建会话时拍一份存这儿。
   * **老会话没有这一份** → 回退实时读那份故事（见 engine 的 `loadSessionStory`），所以旧数据不迁移。
   * 回退链：快照 → 实时读 → 空（都读不到就是没有这一层，绝不因此让会话打不开）。
   */
  storySetting?: StorySettingSnapshot
  /**
   * 「结束本轮对话」的时间戳。**有值 = 本轮已归档：只读。**
   *
   * 为什么单独一个字段而不是给会话加一个 status 枚举：归档只需要「是 / 否」，
   * 加枚举会让所有读会话的地方都要处理一类永远用不上的中间态。
   */
  endedAt?: number
  /**
   * 检查点（F1 自由模式分支，2026-10-05）。**可选** ⇒ 老会话读不到就当作「没有检查点」。
   *
   * 🔴 与剧情模式（`TavernSession.checkpoints`）最大的不同：剧情模式的记忆是会话里的
   * **一份字符串**，所以检查点顺手就存下了；自由模式的记忆是**按角色分条的独立存储**
   * （`store.getMemory(charId)`），不在会话里 ⇒ 检查点必须一次快照 **N 份**，
   * 回滚也必须**把这 N 份写回存储**（不能像剧情那样只改会话对象）。
   */
  checkpoints?: FreeCheckpoint[]
  /** 回滚前的自动备份（**只留一层**）—— 让自由模式的「回滚」同样可一键撤销 */
  undoSnapshot?: FreeRollbackUndo
  lastActiveAt: number
  createdAt: number
  updatedAt: number
}

/** 自由模式的检查点：会话态 + **所有在场角色的记忆**（见 `FreeSession.checkpoints` 的说明） */
export type FreeCheckpoint = {
  id: string
  /** 用户起的名字（留空则界面显示「第 N 条」） */
  label: string
  /** 存点时的消息条数：回到这里 = 截到这里 */
  messageCount: number
  watermark?: TavernWatermark
  /** 存点时的**全部在场角色记忆**（含用户扮演那位 —— Ta 也有自己的记忆条目） */
  memories: FreeMemory[]
  /** 存点时的本场变量（会话级、也会变；不回滚它就会出现"消息退回去了、好感没退"） */
  vars?: TavernVars
  at: number
}

/** 自由模式回滚前的自动备份（只留一层） */
export type FreeRollbackUndo = {
  messages: TavernMessage[]
  watermark?: TavernWatermark
  memories: FreeMemory[]
  vars?: TavernVars
  at: number
}

/** 六栏记忆（方案 4.5）。注意六栏行为不同：会缩 / 只增 / 重写 */
export type FreeMemory = {
  charId: string
  /** 一、长期摘要（会缩，≤350 字） */
  longTerm: string
  /** 二、关键事实（只增不改） */
  facts: string
  /** 三、关系状态（每次重写；情绪并入此栏） */
  relation: string
  /** 四、未爆的雷（只增不改） */
  mines: string
  /** 五、纪念日 / 待办 */
  anniversaries: string
  /** 六、最近日记（保留最近 N 条，默认 7；一天一条，故也等于「最近 N 天」。倒序） */
  diaries: string
  updatedAt: number
}

export type DailyState = {
  charId: string
  /** 上次活跃时间：下次打开时按 (now - lastActiveAt) 推进Ta的「生活」 */
  lastActiveAt: number
  /** 最近几天的生活轨迹（生成后累积） */
  log: { date: string; text: string }[]
  /** 当前心情（并入记忆的关系状态展示，单独存原值便于 UI 显示） */
  mood?: string
}

/**
 * 日记：给**作者**回顾用的一段话，**不进 AI 上下文**。
 *
 * 与第六栏「最近日记」的区别是那条根本的区别 —— 六栏记忆每轮都要注入 system，
 * 所以只能写成干巴巴的一条行 − MM-DD：一句话；而这里的日记是给**人**读的：
 * 一场对话结束后来一段小结，作者随时能回来翻「这一场到底发生了什么」。
 * 它不参与任何提示词组装，所以写细一点也不占额度。
 */
export type CharJournalEntry = {
  id: string
  at: number
  /** 来自哪一场对话（会话删了也不影响，只是溯源用） */
  sessionId: string
  sessionTitle: string
  /** 这一场在场的人（含用户扮演的那个） */
  cast: string[]
  text: string
}

export type CharJournal = {
  charId: string
  /** 倒序（新的在前） */
  entries: CharJournalEntry[]
  updatedAt: number
}

/** 每位角色保留的日记条数（滚动，超出丢最老的） */
export const JOURNAL_KEEP = 50

/**
 * 「关键事实」栏的建议行数上限。
 *
 * 🔴 定义放在这里而不是 `summarize.ts`（2026-09-20 六维审计 P2）：`memory.ts` 的裁剪兜底
 *    也要用它，而 `summarize → memory` 是单向依赖 —— 常量留在 summarize 会逼出内存环。
 *    提示词侧（summarize）与裁剪侧（memory）从此共用这一个来源。
 */
export const FACTS_MAX_LINES = 12

// ==================== 列表索引项 ====================
// 索引与分条分开存（方案 3.2）：索引只放列表要显示的字段，避免列表页把全部会话内容读进内存。

export type TavernSessionIndexItem = {
  id: string
  title: string
  mode: TavernMode
  /** 参演角色名摘要，列表直接用（不必回读会话） */
  castBrief: string
  anchorTitle: string
  updatedAt: number
}

export type TavernCharIndexItem = {
  id: string
  name: string
  /** 归属故事 id；空串 = 自由状态（未归属） */
  storyId: string
  avatar?: string
  updatedAt: number
}

export type TavernReportIndexItem = {
  id: string
  sessionId: string
  sessionTitle: string
  anchorChapterLabel: string
  /** 三档计数，列表直接显示，不必读全量 findings */
  counts: Record<TavernFindingLevel, number>
  createdAt: number
}

/**
 * 新角色卡的空白初值（UI 新建、AI 转换草稿、导入兜底都用这一份）。
 * 放在 types 而不是 store：与 EMPTY_CAST_SETTING 同理 —— 纯默认值属类型层，
 * 放在 store 会让「只想要默认值」的纯逻辑模块（如 import.ts）反向依赖存储层。
 */
/** 取角色卡的归属故事 id：老库没有这个字段 → 一律归一成空串（＝自由状态） */
export function cardStoryId(c: { storyId?: string } | null | undefined): string {
  return (c?.storyId as string | undefined) || ''
}

/**
 * 取一场对话的归属故事 id（左栏树状分组用）。
 *
 * 优先用会话自己存的 `storyId`（新建时选定）；没有（旧会话）则**按在场角色反推** ——
 * 取第一个能查到归属的角色，因为一场对话的角色是同一个故事里的人（新建时已按故事过滤）。
 * 推不出（卡都被删了、或卡都自由状态）→ 返回空串，归到「未归属」抽屉，绝不悄悄丢出列表。
 */
export function sessionStoryId(
  s: { storyId?: string; charIds: string[] } | null | undefined,
  charIndex: { id: string; storyId?: string }[],
): string {
  const own = (s?.storyId as string | undefined) || ''
  if (own) return own
  for (const id of s?.charIds ?? []) {
    const hit = charIndex.find(c => c.id === id)
    if (hit && cardStoryId(hit)) return cardStoryId(hit)
  }
  return ''
}

export function emptyFreeCharacter(): Omit<FreeCharacter, 'id' | 'createdAt' | 'updatedAt'> {
  return {
    storyId: '',
    name: '',
    world: '',
    profile: { externals: '', core: '', speech: '', relations: '', cannot: '', knowledge: '' },
    conduct: { perspective: '', bottomLine: '', paceLock: '', rating: '' },
    examples: '',
  }
}


/** 自由模式会话索引项（按角色分组展示用） */
export type FreeSessionIndexItem = {
  id: string
  title: string
  charIds: string[]
  /** 左栏按它分组（故事 → 对话）；空 = 未归属 */
  storyId?: string
  lastActiveAt: number
  updatedAt: number
}

// ==================== 默认值 ====================

/** 模式级默认参数（方案 4.9）：继承式覆盖 —— 会话参数 → 角色参数 → 模式默认 → 全局默认 */
export const TAVERN_DEFAULTS: {
  plot: Required<Pick<TavernParams, 'temperature' | 'topP' | 'topK' | 'repeatPenalty' | 'frequencyPenalty' | 'repeatLastN' | 'presencePenalty' | 'numCtx' | 'contextBudget'>>
  free: Required<Pick<TavernParams, 'temperature' | 'topP' | 'topK' | 'repeatPenalty' | 'frequencyPenalty' | 'repeatLastN' | 'presencePenalty' | 'numCtx' | 'contextBudget'>>
} = {
  // 【2026-09-15 整体放宽一档（老大按 5090 跑本地 27B 的配置要求「给模型更大发挥空间」）】
  // contextBudget 16000 → 24000：旧值下 system（协议 3244 + 项目资料 + 背景设定 2400 + 记忆 2000）
  // 常吃掉一万出头，留给对话历史只剩两三千字（十几轮就开始"失忆"）。汉字大致一字≈一词元，
  // 24000 字约 24k 词元 —— numCtx 32768 仍留 8000+ 给回复，够用。
  // 采样面同步放宽（温度/核采样/候选词上限/新话题倾向各上移一档，仍都在 guide 的推荐段内）。
  // ⚠️ numCtx **刻意没动**：5090 跑 27B q6_K（约 22GB 权重）+ 32K KV cache（约 8GB）已逼近 32GB 上限，
  //    再往上会溢到 CPU 反而更慢。要更长的上下文窗口只能换更小量化。
  // 【2026-09-16 补两把「治复读」的旋钮（老大令：按对照实验结论落地）】
  // 起因：实测「每轮都写一个手部小动作」的根源是**惩罚射程只有 64 词元**（半句话），
  // 跨轮复读在物理上就在射程外 —— 把 repeatPenalty 拧到 1.4 不但没用，还会把（ ）括号一起压掉、
  // 输出格式直接崩（动作行从 2.08/轮 掉到 0.43/轮，括号不闭合、旁白跑出括号）。
  // 实测有效的是：射程拉到 512（≈最近两三回合）+ 打开词频惩罚 0.1 ——
  // 手部描写占比 28.9% → 13.4%（叠加协议末尾的反重复提醒），同拍复现率 7.7% → 0%，
  // 动作行只从 2.08/轮 降到 1.68/轮（可接受），格式与语感均未受损。
  // ⚠️ presencePenalty **刻意没动**：实验里把它从 0.55 降到 0.3 / 关到 0，手部占比反而更高（35.5% / 30.1%），
  //  「它在帮忙制造换个说法继续写手」这个推断被证伪，不要照着旧报告去调它。
  plot: {
    temperature: 0.9, topP: 0.92, topK: 60,
    repeatPenalty: 1.05, frequencyPenalty: 0.1, repeatLastN: 512,
    presencePenalty: 0.5,
    numCtx: 32768, contextBudget: 24000,
  },
  free: {
    temperature: 0.95, topP: 0.92, topK: 60,
    repeatPenalty: 1.05, frequencyPenalty: 0.1, repeatLastN: 512,
    presencePenalty: 0.55,
    numCtx: 32768, contextBudget: 24000,
  },
}

/** 记忆字数约束（方案 4.5）：软上限 2000，硬截断 3000（2026-09-15 各上移一档） */
export const MEMORY_SOFT_LIMIT = 2000
export const MEMORY_HARD_LIMIT = 3000
/** 「长期摘要」单独的字数上限 */
export const MEMORY_LONGTERM_LIMIT = 500
/** 「最近日记」保留天数（硬性滚动） */
export const MEMORY_DIARY_DAYS = 7

/**
 * 🚫 **2026-09-16 已废除：本项目不再有任何「自动整理」**（原 `SUMMARY_TRIGGER_MESSAGES` /
 *    `SUMMARY_MIN_INTERVAL_MS` 已删）。
 *
 * 两种模式都改成**由作者手动触发**：自由对话 = 「结束本轮对话」（一次跑完记忆 + 日记 + 数值 + 设定审查），
 * 剧情推演 = 「整理本场记忆」。理由：本地模型跑一次总结几十秒，自动触发全压在一轮对话之后，
 * 表现就是「说完一句卡半天」，而且聊得越久触发越密。
 * 老库里残留的 `free.triggerMessages` / `free.summaryMinIntervalMin` 由
 * `settings.ts` 的 `upgradeLegacyDefaults` 主动删除（mergeDeep 否则会照抄回来）。
 */

/** 日常状态推进阈值：间隔 ≥ 8 小时才生成「这几天的生活」（方案 4.7） */
export const DAILY_ADVANCE_MS = 8 * 60 * 60 * 1000
/**
 * 日常「这几天的生活」保留条数（按天一条，与记忆里「最近日记」的天数对齐）。
 * 📌 放在 types 而不是 daily.ts：settings.ts 要用它当默认值，而 daily.ts 反向依赖 engine.ts，
 *    settings 若从 daily 取常量就会形成 settings → daily → engine → settings 的循环。
 */
export const DAILY_LOG_KEEP = 7
/**
 * 总结的**防重复锁**（自动整理废除后只剩这一层）。
 *
 * 原来有三层保险（时间节流 → 跨实例锁 → 锁 TTL 兜底）；手动触发不受时间节流限制，
 * 所以那一层整层没有了意义。只留跨实例锁 + TTL：避免两个窗口同时跑一遍，
 * 以及上次跑到一半崩了之后锁永远不释放。
 */
export const SUMMARY_LOCK_TTL_MS = 1800 * 1000
