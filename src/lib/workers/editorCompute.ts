/**
 * 正文编辑器 Web Worker 纯计算入口（3.9.2 · Stage 0 / S0-3）。
 *
 * 将长文引用名区间扫描与实时文体遥测从 `computeKernel.ts` 拆出，
 * 避免 `computeKernel.ts` 逼近 800 行红线，同时复用 `computeBridge` 的 Worker 调度与透明降级。
 */
import { scanRefRanges, type RefRangeScanResult } from '@/lib/editor/decorations'
import { computeProseTelemetry, type ProseTelemetryResult } from '@/lib/editor/proseTelemetry'

export interface EditorScanRefsInput {
  text: string
  names: string[]
  ignore?: string[]
  caseSensitive?: boolean
  toneByName?: Record<string, string>
}

export interface EditorProseTelemetryInput {
  text: string
  longParaLimit?: number
  badHabits?: string[]
}

export function runEditorScanRefs(payload: EditorScanRefsInput): RefRangeScanResult {
  return scanRefRanges(payload.text, payload.names, {
    ignore: payload.ignore,
    caseSensitive: payload.caseSensitive,
    toneByName: payload.toneByName,
  })
}

export function runEditorProseTelemetry(payload: EditorProseTelemetryInput): ProseTelemetryResult {
  return computeProseTelemetry(payload.text, {
    longParaLimit: payload.longParaLimit,
    badHabits: payload.badHabits,
  })
}
