/** ACP 运行层的测试用类型声明（只声明测试与调用方实际使用的入口）。 */
export interface AcpRuntimeBudget {
  agentId: string | null
  windowTokens: number | null
  windowSource: 'user' | 'adapter' | 'unknown'
  effectiveWindow: number
  sendBudgetTokens: number
  outputReserveTokens: number
  fallbackUsed: boolean
}
export interface AcpRuntimeStatus {
  adapters: { id: string; name: string; available: boolean; componentVersion: string | null; kind?: 'builtin' | 'cli'; command?: string }[]
  selected: string | null
  generation: string
  options?: unknown
  ready?: boolean
  live?: boolean
  config?: { binary?: string; model?: string; thinking?: string } | null
  runAs?: 'current-user' | 'isolated' | null
  budget?: AcpRuntimeBudget | null
}
export interface AcpRuntime {
  status(): Promise<AcpRuntimeStatus>
  configure(service: unknown, patch: Record<string, string>): Promise<void>
  configureBudget(patch: Record<string, string>): Promise<void>
  verifyQuiescent(): Promise<void>
  connect(input: { service: unknown; owner: string; id: string }, authenticate?: boolean): Promise<void>
  warm(): Promise<void>
  stop(): Promise<void>
  probeAdapter(raw: unknown): Promise<{ ok: boolean; error?: string; version?: string; warning?: string }>
  saveAdapter(raw: unknown): Promise<void>
  removeAdapter(id: string): Promise<void>
  prepareSelection(id: string): Promise<() => Promise<void>>
  generate(input: {
    service: unknown
    owner: unknown
    id: string
    text: string
    expectedGeneration: string
    reuseKey?: string
    onChunk?: (delta: string) => void
  }): Promise<string>
}
export function createAcpRuntime(options: {
  root: string
  adapters: { id: string; name: string; [key: string]: unknown }[]
  appVersion?: string
  adapterDeps?: { launcher?: Function; verifyRun?: Function }
}): AcpRuntime
