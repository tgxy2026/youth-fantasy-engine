/** Agent 执行器公共参数读取与输入校验工具 */

export class AgentInputError extends Error {}

export function str(args: Record<string, unknown>, key: string, max: number, required = true): string {
  const raw = args[key]
  if (raw === undefined || raw === null) {
    if (required) throw new AgentInputError(`参数 ${key} 必填（非空字符串）`)
    return ''
  }
  if (typeof raw !== 'string') throw new AgentInputError(`参数 ${key} 必须是字符串`)
  const value = raw
  if (required && !value.trim()) throw new AgentInputError(`参数 ${key} 必填（非空字符串）`)
  if (value.length > max) throw new AgentInputError(`参数 ${key} 超过上限（${max} 字符，实际 ${value.length}）`)
  return value
}

export function num(args: Record<string, unknown>, key: string): number {
  const raw = args[key]
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0) {
    throw new AgentInputError(`参数 ${key} 必填（非负整数时间戳）`)
  }
  return raw
}
