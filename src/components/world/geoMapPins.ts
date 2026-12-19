/**
 * 地图编辑 · 图钉纯函数（4.0 · Phase B）
 *
 * 数据存于《地图》表隐藏列「地点图钉」（JSON 字符串）：
 *   { "v": 1, "pins": [{ "id": "pin_...", "geoId": "G0003", "name": "青云观", "x": 123.5, "y": 88.2, "kind": "default" }] }
 *
 * · x/y 为**该地图自身的世界坐标**（与「地图格子」同一坐标系；缩放/平移后不漂移）；
 * · geoId 可空（自由图钉）；关联地点被删除后**不猜测式自动清理**，由界面标「关联地点已不存在」，
 *   让作者自行选择重绑或删除（与项目"不猜测式自动修复"一致）；
 * · 坏数据容错：非 JSON / 缺 pins 数组 / 条目坐标非有限 / 缺 id 均不抛异常，返回可用的部分并标 corrupted。
 */
export const GEO_MAP_PINS_FIELD = '地点图钉'
export const GEO_MAP_PINS_VERSION = 1
export const MAX_PINS_PER_MAP = 500
export const MAX_PIN_NAME_LEN = 80

export interface GeoMapPin {
  id: string
  /** 关联《地理风物》行 id；缺省 = 自由图钉 */
  geoId?: string
  name: string
  x: number
  y: number
  kind?: string
}

export interface ParsedGeoMapPins {
  pins: GeoMapPin[]
  /** 原始文本存在但无法完整解析（已丢弃坏条目 / 截断超限）；不阻断读取与后续保存 */
  corrupted: boolean
}

function normalizePin(pin: GeoMapPin): GeoMapPin {
  const x = Number(pin.x)
  const y = Number(pin.y)
  return {
    id: String(pin.id || '').trim(),
    ...(pin.geoId && String(pin.geoId).trim() ? { geoId: String(pin.geoId).trim() } : {}),
    name: (String(pin.name || '').trim() || '未命名图钉').slice(0, MAX_PIN_NAME_LEN),
    x: Number.isFinite(x) ? x : 0,
    y: Number.isFinite(y) ? y : 0,
    kind: String(pin.kind || 'default').trim() || 'default',
  }
}

/** 解析原始列值（容错，永不抛异常） */
export function parseGeoMapPins(raw: string | undefined | null): ParsedGeoMapPins {
  if (typeof raw !== 'string' || !raw.trim()) return { pins: [], corrupted: false }
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return { pins: [], corrupted: true }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { pins: [], corrupted: true }
  const rec = data as Record<string, unknown>
  const list = rec.pins
  if (!Array.isArray(list)) return { pins: [], corrupted: true }

  const seen = new Set<string>()
  const pins: GeoMapPin[] = []
  let dropped = 0
  for (const item of list) {
    if (!item || typeof item !== 'object') { dropped++; continue }
    const r = item as Record<string, unknown>
    const id = typeof r.id === 'string' ? r.id.trim() : ''
    if (!id || seen.has(id)) { dropped++; continue }
    const x = typeof r.x === 'number' ? r.x : Number(r.x)
    const y = typeof r.y === 'number' ? r.y : Number(r.y)
    if (!Number.isFinite(x) || !Number.isFinite(y)) { dropped++; continue }
    seen.add(id)
    pins.push(normalizePin({
      id,
      geoId: typeof r.geoId === 'string' ? r.geoId : undefined,
      name: typeof r.name === 'string' ? r.name : '',
      x,
      y,
      kind: typeof r.kind === 'string' ? r.kind : undefined,
    }))
  }
  if (pins.length > MAX_PINS_PER_MAP) {
    return { pins: pins.slice(0, MAX_PINS_PER_MAP), corrupted: true }
  }
  return { pins, corrupted: dropped > 0 }
}

export function serializeGeoMapPins(pins: readonly GeoMapPin[]): string {
  return JSON.stringify({
    v: GEO_MAP_PINS_VERSION,
    pins: pins.slice(0, MAX_PINS_PER_MAP).map(p => {
      const n = normalizePin(p)
      return n.geoId
        ? { id: n.id, geoId: n.geoId, name: n.name, x: n.x, y: n.y, kind: n.kind }
        : { id: n.id, name: n.name, x: n.x, y: n.y, kind: n.kind }
    }),
  })
}

/** 新增图钉（返回新数组，不改传入） */
export function addGeoMapPin(pins: readonly GeoMapPin[], pin: GeoMapPin): GeoMapPin[] {
  if (pins.length >= MAX_PINS_PER_MAP) return [...pins]
  return [...pins, normalizePin(pin)]
}

/** 更新图钉字段（geoId 传空串 / undefined 表示解除关联），返回新数组 */
export function updateGeoMapPin(
  pins: readonly GeoMapPin[],
  id: string,
  patch: Partial<Pick<GeoMapPin, 'name' | 'geoId' | 'x' | 'y' | 'kind'>>,
): GeoMapPin[] {
  return pins.map(p => {
    if (p.id !== id) return p
    const next: GeoMapPin = { ...p, ...patch, id: p.id }
    if ('geoId' in patch) {
      const gid = (patch.geoId ?? '').trim()
      if (gid) next.geoId = gid
      else delete next.geoId
    }
    return normalizePin(next)
  })
}

export function removeGeoMapPin(pins: readonly GeoMapPin[], id: string): GeoMapPin[] {
  return pins.filter(p => p.id !== id)
}

/** 关联的地点是否已不存在（保留图钉、只做提示） */
export function isPinDangling(pin: GeoMapPin, markerIds: ReadonlySet<string>): boolean {
  return !!pin.geoId && !markerIds.has(pin.geoId)
}

/** 自动命名：图钉 1 / 图钉 2 …（跳过已占用编号） */
export function nextPinName(pins: readonly GeoMapPin[]): string {
  const used = new Set(pins.map(p => p.name))
  for (let i = 1; i <= pins.length + 1; i++) {
    const name = `图钉 ${i}`
    if (!used.has(name)) return name
  }
  return '新图钉'
}
