/** scripts/agent-host/cli-adapter.mjs 的测试用类型声明。 */
export interface CliManifest {
  id: string
  name: string
  command: string
  args: string[]
  diagnosticArgs: string[]
  env: Record<string, string>
  authMethodId: string
}
export interface CliProbeResult {
  ok: boolean
  error?: string
  command?: string
  size?: number
  version?: string
  warning?: string
}
export function normalizeCliManifest(raw: unknown): CliManifest
export function cliChildArguments(args: string[]): string
export function probeCliManifest(raw: unknown, options?: { spawnImpl?: Function; timeoutMs?: number }): Promise<CliProbeResult>
export function createCliAcpAdapter(raw: unknown, deps?: { launcher?: Function; verifyRun?: Function }): {
  id: string
  name: string
  kind: 'cli'
  manifest: CliManifest
  requiresConnection: boolean
  verifyRun: Function
  prepareLaunch(input: { cwd: string; signal?: AbortSignal }): Promise<{ binary: string; cwd: string; env: Record<string, string>; cleanup(): Promise<void> }>
  launch(input: { runId: string; cwd: string; prepared: { binary: string; env: Record<string, string> } }): unknown
  authenticate?(input: { client: { request(...args: unknown[]): Promise<unknown> }; signal?: AbortSignal }): Promise<unknown>
  configureSession?(input: { client: { request(...args: unknown[]): Promise<unknown> }; session: Record<string, unknown>; config: Record<string, string>; signal?: AbortSignal }): Promise<unknown>
}
export function createCliAcpAdapters(list: unknown[], deps?: { launcher?: Function; verifyRun?: Function }): ReturnType<typeof createCliAcpAdapter>[]
