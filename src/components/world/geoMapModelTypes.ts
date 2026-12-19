/**
 * 地图编辑模型共享类型（4.0 · Phase 0 从 useGeoMapModel 原样抽出）
 *
 * 纯类型，无运行时代码；供 useGeoMapModel 与各拆分 hook 共用，保持 `MapTool` / `ViewState`
 * 等口径单一真源。
 */
import type { BrushRules } from '@/components/world/geoMapPaint'

export type MapTool = 'select' | 'paint' | 'erase' | 'pin' | 'measure'
export type ViewState = { x: number; y: number; k: number }

/** 一次可撤销的格子改动（一个范围一格前后串） */
export interface CellEdit { id: string; before: string; after: string }

/** 撤销栈条目：格子改动（geography 行）或图钉改动（geomaps 行「地点图钉」整串前后） */
export type MapUndoEntry =
  | { kind: 'cells'; edits: CellEdit[] }
  | { kind: 'pins'; mapId: string; before: string; after: string }

/** 框选笔划：按下时记下起点与对照规则，松手时一次性落库 */
export interface StrokeState {
  id: string
  action: 'paint' | 'erase'
  before: string
  base: Set<string>
  rules: BrushRules
  start: { gx: number; gy: number }
}

export type Drag =
  | { kind: 'node'; name: string; startVX: number; startVY: number; startHex: { gx: number; gy: number }; origView: ViewState; moved: boolean }
  | { kind: 'pan' | 'pan2' | 'stroke'; startVX: number; startVY: number; origView: ViewState; moved: boolean }
  | { kind: 'pin'; id: string; startVX: number; startVY: number; origView: ViewState; origX: number; origY: number; moved: boolean }

export interface HotActions {
  undo: () => Promise<void>
  redo: () => Promise<void>
  chooseTool: (t: MapTool) => void
  finishPaint: () => void
  tool: MapTool
  editing: boolean
  mapMode: '格子' | '图片'
  pickerOpen: boolean
  addPos: { x: number; y: number } | null
  setAddPos: (v: { x: number; y: number } | null) => void
  selected: string | null
  setSelected: (v: string | null) => void
}
