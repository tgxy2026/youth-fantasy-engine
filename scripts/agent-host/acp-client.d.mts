export interface AcpClient {
  request(method: string, params?: unknown, timeout?: number, signal?: AbortSignal, timeoutMessage?: string): Promise<unknown>
  isFailed(): boolean
  initialize(signal?: AbortSignal): Promise<{ protocolVersion: number }>
  prompt(input: { sessionId: string; text: string; signal?: AbortSignal; onChunk?: (delta: string) => void }): Promise<string>
}

export function createAcpClient(options: {
  input: NodeJS.WritableStream
  output: NodeJS.ReadableStream
  exited: Promise<unknown>
  clientVersion?: string
}): AcpClient
