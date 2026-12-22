export interface ProjectCheckFinding {
  rule: string
  file: string
  line: number
  message: string
}

export interface ProjectCheckResult {
  checks: number
  findings: ProjectCheckFinding[]
}

export const AUTOCODE_UNIFIED_FILES: readonly string[]

export function scanProjectChecks(
  root: string,
  opts?: { read?: (rel: string) => string | null },
): ProjectCheckResult
