/**
 * Agent 对「地图 / 地点」的扩展写入（4.0.2）：
 *   · `deleteMapPlace`：删除指定地点（带 confirm / expectedUpdatedAt / 子孙依赖阻止 / 对应地点引用提醒）
 *   · `updateMapPins`：全量设置或清空地图图钉（兼容 `geoMapPins.ts` 格式）
 *   · `batchCreateMapPlaces`：批量创建地图地点（支持批内 parent 引用，单次落盘与回读）
 */
import type { AgentExecutorDeps } from '@/lib/agentHost/executor'
import {
  agentActionAllowed, fail, MAX_FIELD_CHARS, MAX_NAME_CHARS,
  type AgentScope, type AgentToolResult,
} from '@/lib/agentHost/contract'
import { acquireAgentForm, tableLeaseKey } from '@/lib/agentHost/formLease'
import { getTab } from '@/lib/schema'
import { touchProject } from '@/lib/db'
import { guardTabWrite, isTabMigrationActive } from '@/lib/templates/migrationGuard'
import { AUTONUM_GROUPS, nextAutoCodeForTab } from '@/lib/ai/autoCode'
import { markAiRecord } from '@/lib/ai/aiOrigin'
import { validateImport } from '@/lib/storage/tableIO'
import { validateTableFields } from '@/lib/agentHost/validateTableFields'
import type { TableRow } from '@/lib/types'
import {
  GEO_MAP_PINS_FIELD, MAX_PIN_NAME_LEN, MAX_PINS_PER_MAP, serializeGeoMapPins, type GeoMapPin,
} from '@/lib/world/geoMapPins'
import {
  descendantIds, flushAndVerify, mapNameOf, readNumber, readString,
  requireOpenProject, rowUpdatedAt, writableFields,
} from '@/lib/agentHost/mapOps'

const GEOMAP_TAB = 'geomaps'
const GEOGRAPHY_TAB = 'geography'
const CELL_FIELD = '地图格子'
const MAX_BATCH_PLACES = 50

/** 删除《地理风物》中的指定地点；有子级归属时拒绝，被地图「对应地点」引用时在 warnings 中提示。 */
export async function deleteMapPlace(args: Record<string, unknown>, scope: AgentScope, deps: AgentExecutorDeps): Promise<AgentToolResult> {
  const projectId = readString(args, 'projectId', 200)
  const placeId = readString(args, 'placeId', 200)
  const expectedUpdatedAt = readNumber(args, 'expectedUpdatedAt')
  if (args.confirm !== true) return fail('BAD_REQUEST', '删除地点前必须传 confirm: true，并确认子级与引用影响。')
  if (!agentActionAllowed(scope, projectId, 'map:delete')) return fail('SCOPE_DENIED', '该项目未授权删除地点。')
  const blocked = deps.storageBlockReason()
  if (blocked) return fail('STORAGE_BLOCKED', `引擎存储当前不可写入：${blocked}`)
  if (deps.unsavedDraft()) return fail('DRAFT_DIRTY', '引擎中有未保存的编辑草稿，请先保存。')
  const projectError = await requireOpenProject(projectId, deps)
  if (projectError) return projectError
  const releaseGeo = acquireAgentForm(projectId, tableLeaseKey(GEOGRAPHY_TAB))
  if (!releaseGeo) return fail('DRAFT_DIRTY', '《地理风物》正在编辑或保存，请先保存并离开后重试。')
  try {
    const owner = deps.captureOwner(projectId)
    owner.assertCurrent()
    const row = await owner.store.get<TableRow>('tableRows', placeId)
    if (!row || row.projectId !== projectId || row.tabId !== GEOGRAPHY_TAB) return fail('NOT_FOUND', `地点不存在：${placeId}`)
    const currentUpdatedAt = rowUpdatedAt(row)
    if (currentUpdatedAt !== expectedUpdatedAt) return fail('CONFLICT', '地点已在引擎中更新，请重新读取。', { placeId, updatedAt: currentUpdatedAt })
    const name = mapNameOf(row)
    const all = (await owner.store.getAllByIndex<TableRow>('tableRows', 'tabId', GEOGRAPHY_TAB)).filter(item => item.projectId === projectId)
    const descendants = descendantIds(all, placeId)
    if (descendants.size) {
      const children = all.filter(item => descendants.has(item.id)).slice(0, 20).map(item => ({ id: item.id, name: mapNameOf(item), mapName: item.data['所属地图'] || '' }))
      return fail('DEPENDENCY_BLOCKED', `地点「${name}」下仍有 ${descendants.size} 个子级地点，未删除。请先修改其「层级归属」或删除子级。`, {
        placeId, children, total: descendants.size,
      })
    }
    const maps = (await owner.store.getAllByIndex<TableRow>('tableRows', 'tabId', GEOMAP_TAB)).filter(item => item.projectId === projectId)
    const linkedMaps = maps.filter(m => name && (m.data['对应地点'] || '').trim() === name)
    const warnings: string[] = []
    if (linkedMaps.length) {
      warnings.push(`以下地图的「对应地点」仍指向「${name}」：${linkedMaps.map(m => mapNameOf(m) || m.id).join('、')}`)
    }
    await owner.store.del('tableRows', placeId)
    void touchProject(projectId, owner.store)
    const failure = await flushAndVerify(owner, deps, async () => !(await owner.store.get<TableRow>('tableRows', placeId)), '删除地点后未能确认')
    if (failure) return failure
    deps.notify({ projectId, kind: 'table', tabId: GEOGRAPHY_TAB })
    return {
      ok: true,
      value: {
        placeId, name, mapName: row.data['所属地图'] || '', deleted: true,
        ...(warnings.length ? { warnings } : {}),
      },
    }
  } finally { releaseGeo() }
}

/** 全量替换指定地图的「地点图钉」（传 [] 可清空）。 */
export async function updateMapPins(args: Record<string, unknown>, scope: AgentScope, deps: AgentExecutorDeps): Promise<AgentToolResult> {
  const projectId = readString(args, 'projectId', 200)
  const mapId = readString(args, 'mapId', 200)
  const expectedUpdatedAt = readNumber(args, 'expectedUpdatedAt')
  const rawPins = args.pins
  if (!Array.isArray(rawPins)) return fail('BAD_REQUEST', '参数 pins 必须是数组（清空可传 []）。')
  if (rawPins.length > MAX_PINS_PER_MAP) return fail('BAD_REQUEST', `单张地图最多 ${MAX_PINS_PER_MAP} 个图钉。`)
  if (!agentActionAllowed(scope, projectId, 'map:write')) return fail('SCOPE_DENIED', '该项目未授权修改地图图钉。')
  const blocked = deps.storageBlockReason()
  if (blocked) return fail('STORAGE_BLOCKED', `引擎存储当前不可写入：${blocked}`)
  if (deps.unsavedDraft()) return fail('DRAFT_DIRTY', '引擎中有未保存的编辑草稿，请先保存。')
  const projectError = await requireOpenProject(projectId, deps)
  if (projectError) return projectError

  const seenIds = new Set<string>()
  const normalized: GeoMapPin[] = []
  for (let i = 0; i < rawPins.length; i++) {
    const item = rawPins[i]
    if (!item || typeof item !== 'object' || Array.isArray(item)) return fail('BAD_REQUEST', `第 ${i + 1} 个图钉必须是对象。`)
    const rec = item as Record<string, unknown>
    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `pin_${deps.uid()}`
    if (id.length > 120) return fail('BAD_REQUEST', `第 ${i + 1} 个图钉 id 过长。`)
    if (seenIds.has(id)) return fail('BAD_REQUEST', `图钉 id 重复：${id}`)
    seenIds.add(id)
    const name = typeof rec.name === 'string' ? rec.name.trim() : ''
    if (!name || name.length > MAX_PIN_NAME_LEN) return fail('BAD_REQUEST', `第 ${i + 1} 个图钉 name 必须是 1~${MAX_PIN_NAME_LEN} 字符。`)
    const x = typeof rec.x === 'number' ? rec.x : Number.NaN
    const y = typeof rec.y === 'number' ? rec.y : Number.NaN
    if (!Number.isFinite(x) || !Number.isFinite(y)) return fail('BAD_REQUEST', `第 ${i + 1} 个图钉坐标 x / y 必须是有限数字。`)
    const geoId = typeof rec.geoId === 'string' ? rec.geoId.trim() : ''
    const kind = typeof rec.kind === 'string' && rec.kind.trim() ? rec.kind.trim().slice(0, 40) : 'default'
    normalized.push({ id, name, x, y, kind, ...(geoId ? { geoId } : {}) })
  }

  const release = acquireAgentForm(projectId, tableLeaseKey(GEOMAP_TAB))
  if (!release) return fail('DRAFT_DIRTY', '地图正在引擎中编辑或保存，请先保存并离开后重试。')
  try {
    const owner = deps.captureOwner(projectId)
    owner.assertCurrent()
    const map = await owner.store.get<TableRow>('tableRows', mapId)
    if (!map || map.projectId !== projectId || map.tabId !== GEOMAP_TAB) return fail('NOT_FOUND', `地图不存在：${mapId}`)
    const currentUpdatedAt = rowUpdatedAt(map)
    if (currentUpdatedAt !== expectedUpdatedAt) return fail('CONFLICT', '地图已在引擎中更新，请重新读取。', { mapId, updatedAt: currentUpdatedAt })
    const warnings: string[] = []
    const geoIds = normalized.map(pin => pin.geoId).filter((v): v is string => !!v)
    if (geoIds.length) {
      const existingGeoIds = new Set(
        (await owner.store.getAllByIndex<TableRow>('tableRows', 'tabId', GEOGRAPHY_TAB))
          .filter(item => item.projectId === projectId)
          .map(item => item.id),
      )
      const dangling = geoIds.filter(id => !existingGeoIds.has(id))
      if (dangling.length) warnings.push(`有 ${dangling.length} 个图钉的 geoId 未在《地理风物》中找到：${dangling.slice(0, 10).join('、')}`)
    }
    const serialized = serializeGeoMapPins(normalized)
    const nextUpdatedAt = Math.max(deps.now(), currentUpdatedAt + 1)
    const next: TableRow = {
      ...map,
      data: { ...map.data, [GEO_MAP_PINS_FIELD]: serialized },
      updatedAt: nextUpdatedAt,
    }
    await owner.store.put('tableRows', next)
    void touchProject(projectId, owner.store)
    const failure = await flushAndVerify(owner, deps, async () => {
      const saved = await owner.store.get<TableRow>('tableRows', mapId)
      return !!saved && saved.data[GEO_MAP_PINS_FIELD] === serialized
    }, '更新地图图钉后未能确认保存')
    if (failure) return failure
    deps.notify({ projectId, kind: 'table', tabId: GEOMAP_TAB })
    return {
      ok: true,
      value: {
        mapId, pinCount: normalized.length, pins: normalized, updatedAt: nextUpdatedAt, saved: true,
        ...(warnings.length ? { warnings } : {}),
      },
    }
  } finally { release() }
}

/** 批量在指定地图下创建 1~50 个地点（全量校验通过后一次落盘）。 */
export async function batchCreateMapPlaces(args: Record<string, unknown>, scope: AgentScope, deps: AgentExecutorDeps): Promise<AgentToolResult> {
  const projectId = readString(args, 'projectId', 200)
  const mapId = readString(args, 'mapId', 200)
  const rawItems = args.places
  if (!Array.isArray(rawItems) || rawItems.length < 1 || rawItems.length > MAX_BATCH_PLACES) {
    return fail('BAD_REQUEST', `参数 places 必须是包含 1 到 ${MAX_BATCH_PLACES} 项的数组。`)
  }
  if (!agentActionAllowed(scope, projectId, 'map:create')) return fail('SCOPE_DENIED', '该项目未授权创建地点。')
  const blocked = deps.storageBlockReason()
  if (blocked) return fail('STORAGE_BLOCKED', `引擎存储当前不可写入：${blocked}`)
  if (deps.unsavedDraft()) return fail('DRAFT_DIRTY', '引擎中有未保存的编辑草稿，请先保存。')
  const projectError = await requireOpenProject(projectId, deps)
  if (projectError) return projectError
  const tab = getTab(GEOGRAPHY_TAB)
  if (!tab || tab.type !== 'table') return fail('INTERNAL', '《地理风物》表定义缺失。')

  const parsed: { name: string; category: string; parent: string; description: string }[] = []
  const batchNames = new Set<string>()
  for (let i = 0; i < rawItems.length; i++) {
    const item = rawItems[i]
    if (!item || typeof item !== 'object' || Array.isArray(item)) return fail('BAD_REQUEST', `第 ${i + 1} 项必须是对象。`)
    const rec = item as Record<string, unknown>
    const name = readString(rec, 'name', MAX_NAME_CHARS).trim()
    if (batchNames.has(name)) return fail('BAD_REQUEST', `批次内地点名称重复：${name}`)
    batchNames.add(name)
    parsed.push({
      name,
      category: readString(rec, 'category', MAX_NAME_CHARS, false).trim() || '区域',
      parent: readString(rec, 'parent', MAX_NAME_CHARS, false).trim(),
      description: readString(rec, 'description', MAX_FIELD_CHARS, false),
    })
  }

  const releaseMap = acquireAgentForm(projectId, tableLeaseKey(GEOMAP_TAB))
  if (!releaseMap) return fail('DRAFT_DIRTY', '地图正在引擎中编辑或保存，请先保存并离开后重试。')
  const releaseGeo = acquireAgentForm(projectId, tableLeaseKey(GEOGRAPHY_TAB))
  if (!releaseGeo) { releaseMap(); return fail('DRAFT_DIRTY', '《地理风物》正在编辑或保存，请先保存并离开后重试。') }
  try {
    const owner = deps.captureOwner(projectId)
    owner.assertCurrent()
    const migration = await guardTabWrite(projectId, GEOGRAPHY_TAB, 'import')
    if (migration) return fail('STORAGE_BLOCKED', `${migration.message} ${migration.hint}`)
    if (isTabMigrationActive(projectId, GEOGRAPHY_TAB)) return fail('STORAGE_BLOCKED', '《地理风物》正在迁移模板，请稍后重试。')
    const map = await owner.store.get<TableRow>('tableRows', mapId)
    if (!map || map.projectId !== projectId || map.tabId !== GEOMAP_TAB) return fail('NOT_FOUND', `地图不存在：${mapId}`)
    const mapName = mapNameOf(map)
    const existing = (await owner.store.getAllByIndex<TableRow>('tableRows', 'tabId', GEOGRAPHY_TAB)).filter(row => row.projectId === projectId)
    const existingNames = new Set(existing.map(row => mapNameOf(row)))
    const sameMapExistingNames = new Set(existing.filter(row => (row.data['所属地图'] ?? '') === mapName).map(row => mapNameOf(row)))
    const sameMapNames = new Set(sameMapExistingNames)
    const columns = tab.columns ?? []
    const workingExisting = [...existing]
    const created: TableRow[] = []
    let nextOrder = existing.reduce((max, item) => Math.max(max, item.order || 0), -1) + 1
    const baseNow = deps.now()

    for (let i = 0; i < parsed.length; i++) {
      const item = parsed[i]
      if (existingNames.has(item.name)) {
        return fail('BAD_REQUEST', `第 ${i + 1} 项地点名称「${item.name}」已存在。《地理风物》的「名称」在全项目内全局唯一，请加前缀或后缀区分。`)
      }
      if (item.parent && !sameMapNames.has(item.parent) && !batchNames.has(item.parent)) {
        return fail('BAD_REQUEST', `第 ${i + 1} 项同一地图下不存在父级地点：${item.parent}`)
      }
      if (item.parent === item.name) {
        return fail('BAD_REQUEST', `第 ${i + 1} 项地点「${item.name}」不能将自己设为父级。`)
      }
      const data: Record<string, string> = Object.fromEntries(columns.map(column => [column.name, '']))
      data['名称'] = item.name
      data['类别'] = item.category
      data['所属地图'] = mapName
      data['备注'] = item.description
      data[CELL_FIELD] = ''
      if (item.parent) data['层级归属'] = item.parent
      if (columns.some(column => column.name === '编号') && AUTONUM_GROUPS.has(tab.group)) {
        data['编号'] = nextAutoCodeForTab(tab, workingExisting, data)
      }
      const fieldsToValidate = writableFields(tab, data)
      if (item.parent && !sameMapExistingNames.has(item.parent) && batchNames.has(item.parent)) {
        delete fieldsToValidate['层级归属']
      }
      const fieldError = await validateTableFields(owner, tab, fieldsToValidate)
      if (fieldError) return fail(fieldError.code, `第 ${i + 1} 项（${item.name}）：${fieldError.message}`)
      const check = validateImport([data], tab, { existing: workingExisting, refValues: new Map() })[0]
      if (check.missing.length || check.dupExisting || check.codeConflict || check.dangling.length) {
        return fail('BAD_REQUEST', `第 ${i + 1} 项（${item.name}）缺少主字段、重复、编号冲突或存在无效引用。`)
      }
      const producedKeys = Object.keys(data).filter(k => k !== '编号' && String(data[k] ?? '').trim().length > 0)
      const taggedData = producedKeys.length ? markAiRecord(data, 'mcp', producedKeys) : data
      const now = baseNow + i
      const row: TableRow = { id: deps.uid(), projectId, tabId: GEOGRAPHY_TAB, data: taggedData, order: nextOrder++, createdAt: now, updatedAt: now }
      created.push(row)
      workingExisting.push(row)
      existingNames.add(item.name)
      sameMapNames.add(item.name)
    }

    for (const row of created) await owner.store.put('tableRows', row)
    void touchProject(projectId, owner.store)
    const failure = await flushAndVerify(owner, deps, async () => {
      const last = created[created.length - 1]
      const saved = await owner.store.get<TableRow>('tableRows', last.id)
      return !!saved && saved.projectId === projectId && mapNameOf(saved) === mapNameOf(last)
    }, '批量创建地点后未能确认保存')
    if (failure) return failure
    deps.notify({ projectId, kind: 'table', tabId: GEOGRAPHY_TAB })
    return {
      ok: true,
      value: {
        projectId, mapId, mapName, count: created.length, saved: true,
        places: created.map(row => ({
          placeId: row.id, name: row.data['名称'], code: row.data['编号'] || undefined,
          category: row.data['类别'], parent: row.data['层级归属'] || null, updatedAt: row.updatedAt,
        })),
      },
    }
  } finally { releaseGeo(); releaseMap() }
}
