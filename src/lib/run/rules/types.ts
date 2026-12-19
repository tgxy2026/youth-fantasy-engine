/**
 * 跑团互动 · 规则包接口（4.0 · Phase C）
 *
 * 【为什么抽规则包】3.9.5 的检定模型硬编码在 `kp.ts`（固定四类行动 + 1–100 难度 + 四档结果）。
 *   保留它作为**默认规则包 `d20-lite`**（逐字复刻，回归基线），把「怎么归类 / 怎么算难度 /
 *   怎么判结果 / 怎么给提示词层」收进一个可替换的 `RulePack` 接口 —— 以后要加「属性检定」
 *   之类的扩展包，只增规则包、不动回合与界面。
 *
 * 【边界】纯类型与接口：不依赖 React / db / AI。
 */
import type { RunActionKind, RunOutcome, RunCompanion } from '@/lib/run/runTypes'

/** KP 主持层上下文（与 3.9.5 的 `buildKpLayer(opts)` 逐项一致） */
export interface KpLayerOpts {
  /** 同伴（各自知晓边界要写进提示词，防越界） */
  companions?: RunCompanion[]
  /** 已埋但**未揭晓**的秘密文案：只给 KP 看，用于「不到时机不许说破」的约束 */
  pendingSecrets?: string[]
  /** 已获线索条数（让 KP 知道玩家现在掌握多少） */
  clueCount?: number
}

export interface RuleCheckInput {
  /** 玩家这一轮的行动文本 */
  text: string
  /** 指定难度（省略 = 按归类取默认难度） */
  difficulty?: number
  /** 指定归类（省略 = 按文本归类） */
  kind?: RunActionKind
  /** 注入随机源（测试固定序列；省略 = Math.random） */
  rng?: () => number
}

export interface RuleCheckResult {
  kind: RunActionKind
  /** 钳在 1–100 的难度 */
  difficulty: number
  /** 1–100 的掷值 */
  roll: number
  outcome: RunOutcome
  /** 掷值 − 难度（原值，未钳；单调性判据用） */
  margin: number
  /** 可展示的一行结论（界面 / 战报可用） */
  label: string
}

export interface RuleOutcomeTier {
  outcome: RunOutcome
  /** 该档的最小 margin（含）；`-Infinity` 表示兜底档 */
  minMargin: number
}

export interface RulePack {
  id: string
  label: string
  description: string
  kinds: readonly RunActionKind[]
  defaultDifficulty: Record<RunActionKind, number>
  outcomeTiers: readonly RuleOutcomeTier[]
  kindOf(text: string): RunActionKind
  difficultyFor(kind: RunActionKind): number
  judgeOutcome(roll: number, difficulty: number): RunOutcome
  rollCheck(difficulty: number, rng?: () => number): { roll: number; outcome: RunOutcome }
  checkAction(input: RuleCheckInput): RuleCheckResult
  /** 规则包的「KP 主持层」提示词（默认包与 3.9.5 的 buildKpLayer 逐字一致） */
  promptLayer(ctx?: KpLayerOpts): string
  /** 规则口径说明（供界面 / 设置说明展示，不拼接进 system prompt） */
  schemaNotes(): string
}
