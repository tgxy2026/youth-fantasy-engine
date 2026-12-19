/**
 * 跑团规则包 · 默认 d20-lite（4.0 · Phase C）
 *
 * 【等价性红线】本文件里的检定与 KP 主持层文本是从 3.9.5 的 `kp.ts` **逐字搬过来**的：
 *   `DEFAULT_DIFFICULTY` / `judgeOutcome` / `rollCheck` / `kindOf` / `difficultyFor` / `buildKpLayer`。
 *   默认规则包下旧测试（`runKp.test.ts` / `runTurn.test.ts`）必须**不改断言即过**。
 *
 * 【判定口径】掷值 `roll`（1–100）**越高越好**，`difficulty` 是及格线；
 *   `margin = roll − difficulty`：≥ 30 大成功 / ≥ 0 成功 / ≥ −15 擦边 / 否则失败。
 *   判据是单调函数（掷值越高结果不会更差），这是「可复现」的前提。
 */
import type { RunActionKind, RunOutcome } from '@/lib/run/runTypes'
import type { RulePack, RuleCheckInput, RuleCheckResult, KpLayerOpts } from '@/lib/run/rules/types'

// ==================== 默认难度与判定 ====================

/**
 * 默认难度：**观察最易、交谈居中、取证最难**。
 * 语义：掷值 `roll`（1–100）**越高越好**，`difficulty` 是**及格线** —— 两者都是 1–100。
 */
export const DEFAULT_DIFFICULTY: Record<RunActionKind, number> = {
  观察: 30,
  交谈: 45,
  取证: 60,
  其他: 45,
}

function clamp(v: number): number {
  if (!Number.isFinite(v)) return 0
  return Math.max(1, Math.min(100, Math.round(v)))
}

/**
 * 四档判定（纯函数）。判据是 **margin = roll − difficulty**：
 *   · margin ≥ 30  ⇒ 大成功（远超所需）
 *   · margin ≥ 0   ⇒ 成功
 *   · margin ≥ −15 ⇒ 擦边（险败 / 部分成功 —— 得手但有代价或副作用）
 *   · 否则         ⇒ 失败
 * 🔴 判据写成单调函数：掷值越高、结果只可能更好，绝不会出现「掷 90 却比掷 80 差」这种非单调。
 */
export function judgeOutcome(roll: number, difficulty: number): RunOutcome {
  const m = clamp(roll) - clamp(difficulty)
  if (m >= 30) return '大成功'
  if (m >= 0) return '成功'
  if (m >= -15) return '擦边'
  return '失败'
}

/**
 * 掷一次检定。`rng` 可注入（测试用固定序列）—— 默认 `Math.random`。
 * 返回的 `roll` 是 1–100 的整数（掷值是**可展示、可追问**的：玩家会想知道自己掷了多少）。
 */
export function rollCheck(difficulty: number, rng: () => number = Math.random): { roll: number; outcome: RunOutcome } {
  const d = clamp(difficulty)
  const roll = Math.floor(rng() * 100) + 1   // 1–100
  return { roll, outcome: judgeOutcome(roll, d) }
}

// ==================== 行动归类 ====================

/**
 * 把玩家这一轮的输入归成四类（§10.3 #11 原文：观察 / 交谈 / 取证）。
 * 🔴 顺序＝优先级：**取证最具体**（搜 / 翻找 / 采样），先判它；再交谈，最后观察。
 *    （「我搜查桌子」里也含「查看」，若先判观察就会误归类 —— 故取证必须排最前。）
 */
const KIND_PATTERNS: { kind: RunActionKind; re: RegExp }[] = [
  { kind: '取证', re: /(取证|采样|化验|搜查|搜身|搜|翻找|撬开|撬|拾取|捡起|收集物证|拍照留证)/ },
  { kind: '交谈', re: /(交谈|对话|搭话|打听|询问|问|聊聊|喊住|叫住|说服|劝)/ },
  { kind: '观察', re: /(观察|查看|打量|环视|环顾|端详|留意|注视|看看|看一眼|检查四周|四周)/ },
]

export function kindOf(text: string): RunActionKind {
  const t = String(text ?? '')
  for (const p of KIND_PATTERNS) if (p.re.test(t)) return p.kind
  return '其他'
}

/** 这一动的默认难度（不传 kind 时按文本归类） */
export function difficultyFor(kind: RunActionKind): number {
  return DEFAULT_DIFFICULTY[kind] ?? DEFAULT_DIFFICULTY.其他
}

// ==================== 主持人格提示词 ====================

/**
 * 拼出「跑团主持」这一层 system 提示词。
 * 与酒馆既有分层（设定 / 记忆 / 身份 / 协议）并列追加，不改它们的既有语义。
 */
export function buildKpLayer(o: KpLayerOpts = {}): string {
  const parts: string[] = []

  parts.push(
    '〖跑团主持（KP）〗\n'
    + '这一场你是**守秘人（KP）**，不是陪聊的 NPC —— 你的职责是**主持、裁决、推进**：\n'
    + '· 玩家行动后，先给**结果**，再给**场面**；不替玩家做决定、不替玩家开口。\n'
    + '· 没写进「已知线索」的事，**不许当作玩家已经知道** —— 不替他全知全能。\n'
    + '· **线索要给，答案不给**：把能拼出真相的碎片摆出来，让玩家自己拼。\n'
    + '· 检定结果（大成功 / 成功 / 擦边 / 失败）**由系统给定**，你照它演 ——\n'
    + '  系统说失败，就不许写成成功；说擦边，就要给代价或副作用。\n'
    + '· 失败与擦边**也要推进**：不是「什么都没发生」，而是「发生了另一件更糟 / 更偏的事」。',
  )

  if (o.companions?.length) {
    const lines = o.companions.map(c => {
      const knows = c.knows.filter(Boolean)
      const knowsTxt = knows.length ? `知晓：${knows.join('；')}` : '知晓：（无 —— 他什么都不知道）'
      const help = c.canHelp ? '能在检定里搭把手' : '帮不上忙'
      return `· ${c.name}｜${c.stance || '立场未定'}｜${knowsTxt}｜${help}`
    })
    parts.push(
      '〖同伴（「知晓」是硬边界）〗\n'
      + lines.join('\n')
      + '\n' + '同伴只知道各自「知晓」里的事 —— **不许越界**（他们不该忽然说出自己没参与的密谈）。',
    )
  }

  if (o.pendingSecrets?.length) {
    parts.push(
      '〖待揭晓的秘密（暗牌，别提前亮）〗\n'
      + o.pendingSecrets.map(x => `· ${x}`).join('\n')
      + '\n' + '这些是**暗牌**：可以埋伏笔、可以给错觉，但**不到揭晓时机不许说破**。',
    )
  }

  if (typeof o.clueCount === 'number') {
    parts.push(`〖进度〗玩家当前已掌握线索 ${o.clueCount} 条。`)
  }

  return parts.join('\n\n')
}

// ==================== 规则包对象 ====================

/** 与 turn.ts 旧口径一致的难度钳制（非数回落 45；1–100 取整） */
function clampDifficulty(v: number): number {
  if (!Number.isFinite(v)) return 45
  return Math.max(1, Math.min(100, Math.round(v)))
}

/** 跑一轮检定并给出完整结果（归类 → 难度 → 掷值 → 结果 → margin / label） */
export function checkAction(input: RuleCheckInput): RuleCheckResult {
  const kind = input.kind ?? kindOf(input.text)
  const difficulty = clampDifficulty(input.difficulty ?? difficultyFor(kind))
  const { roll, outcome } = rollCheck(difficulty, input.rng)
  const margin = roll - difficulty
  return {
    kind,
    difficulty,
    roll,
    outcome,
    margin,
    label: `${outcome}（掷 ${roll} / 难度 ${difficulty}）`,
  }
}

/** 默认规则包：3.9.5 的检定行为逐字复刻 */
export const defaultD20Pack: RulePack = {
  id: 'd20-lite',
  label: 'd20-lite（1–100 轻检定）',
  description: '观察最易、交谈居中、取证最难；掷 1–100 对难度，四档结果（大成功 / 成功 / 擦边 / 失败），与 3.9.5 行为逐字一致。',
  kinds: ['观察', '交谈', '取证', '其他'],
  defaultDifficulty: DEFAULT_DIFFICULTY,
  outcomeTiers: [
    { outcome: '大成功', minMargin: 30 },
    { outcome: '成功', minMargin: 0 },
    { outcome: '擦边', minMargin: -15 },
    { outcome: '失败', minMargin: -Infinity },
  ],
  kindOf,
  difficultyFor,
  judgeOutcome,
  rollCheck,
  checkAction,
  promptLayer: (ctx: KpLayerOpts = {}) => buildKpLayer(ctx),
  schemaNotes: () => '检定 = 1–100 掷值对抗难度：掷值 − 难度 ≥ 30 大成功，≥ 0 成功，≥ −15 擦边，否则失败。',
}
