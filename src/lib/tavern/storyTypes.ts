/**
 * 酒馆 · 故事 / 剧本类型（从 `types.ts` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 故事决定「这个世界什么样」，剧本决定「这一个场景发生什么事」；会话只存**快照**，
 * 作者后来改模板不会回头改写历史会话。
 */
// ==================== 剧本（自由对话专用：把「对话内容」单独拿出来做成一份可复用的戏） ====================

/**
 * 一个「故事」＝ 这个世界的基本设定（老大 2026-09-16 新增的**故事层**）。
 *
 * 【分工】故事决定「这个世界什么样」，剧本决定「这一个场景发生什么事」。
 * 【结构】故事与剧本是**父子结构**：一个故事下可挂多个剧本；故事与故事之间并列。
 *        角色卡也必须归属某个故事 —— 扮演时套用该故事的世界观。
 *
 * 【为什么从角色卡里把「世界」搬出来】
 * 原先每张卡都要写一整份世界设定，N 张卡就复制 N 份，改一处要改 N 处、还容易互相打架。
 * 现在故事层只写一份，卡片里**只保留「角色与设定的关系」**。
 *
 * 🔴 **归属：全局（meta，跨项目）** —— 与角色卡、剧本同性质，是「玩法模板」，不绑某一本书。
 * 🔴 使用自由对话前，**创建故事是必要步骤**：没有故事就没有世界观，剧本与角色无处安置。
 */
export type TavernStory = {
  id: string
  /** 故事名（列表展示用，不进上下文） */
  name: string
  /** 世界设定：这个世界的基本样貌 —— 规则、地理、势力、常识……角色卡不再重复写它 */
  setting: string
  /**
   * 世界书词条（W3，2026-10-05）：把 `setting` 这一整段拆成**条目级**，
   * 每条自己的关键词 / 概率 / 顺序 / 是否递归激活 —— 与剧情模式的 `WorldSetting.sections` 同构。
   *
   * 🔴 **可选**：老故事没有这个字段 ⇒ 由 `setting` 退化成一个「总是注入」的条目，
   *    注入结果与升级前**逐字一致**（等价性红线，见 `worldBook.ts` 文件头）。
   * 🔴 两条都写时**以 `entries` 为准**（`setting` 仍保留，便于作者切回整段模式与 AI 起草）。
   *
   * @see src/lib/tavern/worldBook.ts
   */
  entries?: import('@/lib/tavern/worldBook').WorldEntry[]
  /** 上次 AI 起草的时间（0 = 从没跑过） */
  draftedAt: number
  createdAt: number
  updatedAt: number
}

/** 故事列表项（只放列表要显示的字段，别把全文读进内存） */
export type TavernStoryIndexItem = {
  id: string
  name: string
  /** 设定的首句 —— 列表里一眼看出这个世界大概是什么 */
  settingBrief: string
  updatedAt: number
}

/**
 * 一份「简单剧本」＝ 六栏（老大 2026-09-14 定，见 docs/归档/其他资料/剧本与变量-设计方案-讨论稿.md §2）。
 *
 * 解决的是「角色卡只给了人、没给戏」：卡里有身份与性格，却没有「此刻在哪、这一场想干嘛」。
 * 与 SillyTavern 的 `scenario` + `first_mes` 同构，另加「目标 / 边界」两栏 —— 一场戏得有意图，
 * 否则模型只会描述气氛、戏不往前走。
 *
 * 🔴 **归属：全局（meta，跨项目）** —— 与角色卡同性质，是「玩法模板」，不绑某一本书。
 * 🔴 会话里存**快照**而非只存 id：剧本可编辑，只存引用的话作者改一次，所有历史会话都会被悄悄改写。
 */
export type TavernScript = {
  id: string
  /** 🔴 父故事 id —— 剧本必须挂在某个故事下（2026-09-16 故事层）。'' = 未归属 */
  storyId: string
  /** 1 · 名称（列表展示用，不进上下文） */
  name: string
  /** 2 · 情境：此刻在哪、为什么在这儿、刚发生了什么。**刻意只管此刻**，背景交给角色卡与背景设定 */
  situation: string
  /** 3 · 开场白：Ta 说的第一句。渲染成对话第一条消息，**不进 system** */
  opening: string
  /** 4 · 你的位置：你在这一场里是谁、与 Ta 的关系、你想做什么 */
  playerRole: string
  /** 5 · 这一场的目标：给方向，不锁死（是否达成由模型按剧情把握，不单独计入变量） */
  goal: string
  /** 6 · 不要发生：这一场不该出现什么 */
  taboo: string
  /** 上次 AI 起草的时间（0 = 从没跑过） */
  draftedAt: number
  createdAt: number
  updatedAt: number
}

/** 剧本列表项（只放列表要显示的字段，别把全文读进内存） */
export type TavernScriptIndexItem = {
  id: string
  /** 父故事 id —— 树状列表按它分组；'' = 未归属（正常流程下不该出现） */
  storyId: string
  name: string
  /** 目标那一栏的首句 —— 列表里一眼看出这场戏要干嘛 */
  goalBrief: string
  updatedAt: number
}

/** 会话上的剧本**快照**：加载那一刻的样子，此后与我改不改那份剧本无关 */
export type ScriptSnapshot = {
  /** 来源剧本 id（可能已被删除 —— 只是溯源用，不影响这一场） */
  scriptId: string
  name: string
  situation: string
  opening: string
  playerRole: string
  goal: string
  taboo: string
  /** 快照时间 */
  at: number
}

/** 会话上的**故事世界设定快照**（#5 / D1）—— 与 `ScriptSnapshot` 同构 */
export type StorySettingSnapshot = {
  /** 来源故事 id（可能已被删除 —— 只是溯源用，不影响这一场） */
  storyId: string
  name: string
  setting: string
  /**
   * 世界书词条快照（W3，2026-10-05）。与 `setting` 一样**拍在会话里**：
   * 作者后来改故事，老会话不跟着变（与剧本快照同一条纪律）。
   * 🔴 可选：老会话没有 ⇒ 由 `setting` 退化成一个总是注入的条目（等价性红线）。
   */
  entries?: import('@/lib/tavern/worldBook').WorldEntry[]
  /** 快照时间 */
  at: number
}
