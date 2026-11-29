/**
 * 桌面/便携通用 · 便携向量随行包（`.yfevec`；3.8.0 · Phase S4-3）
 *
 * 【定位】
 *   向量索引属于可重建派生数据，刻意不进 `.novel.json` 与 `.yfe` 云同步（防体积膨胀）。
 *   但换电脑/重装时重新调用嵌入接口耗时且花额度。这里提供**可选**的 `.yfevec` 二进制随行包：
 *     · 采用 gzip 压缩的 `YFEV` 二进制帧，零 base64 膨胀；
 *     · 完整保留 `VecBasis` 授权依据，导入后依然受模板权限与隔离规则约束；
 *     · 完全独立于既有项目导入导出与云同步。
 */
import { vectorRowId } from '@/lib/semantic/chunk'
import { loadVectors, putVectors, type VecRow } from '@/lib/semantic/store'
import { compressYfeVec, decodeVecWire, decompressYfeVec, encodeVecWire } from '@/lib/storage/vecWireCodec'
import { downloadBlob } from '@/lib/storage/zip'

export interface PortableVectorBundleInfo {
  bytes: Uint8Array
  count: number
  model: string
}

function sanitizeFileName(name: string): string {
  return (name || '项目').replace(/[\\/:*?"<>|]/g, '_').slice(0, 64)
}

/** 从当前存储后端采集并打包成 `.yfevec` 二进制包 */
export async function buildPortableVectorBundle(projectId: string): Promise<PortableVectorBundleInfo> {
  if (!projectId) throw new Error('尚未选择当前项目')
  const rows = await loadVectors(projectId)
  if (!rows.length) throw new Error('当前项目还没有可导出的语义向量索引')
  const wire = encodeVecWire(rows)
  const bytes = await compressYfeVec(wire)
  const latest = rows.reduce((best, r) => (r.updatedAt >= best.updatedAt ? r : best), rows[0])
  return { bytes, count: rows.length, model: latest?.model || '' }
}

/** 触发下载 `<项目名>-向量随行包.yfevec` */
export async function exportPortableVectorBundle(projectId: string, projectName?: string): Promise<{ count: number; model: string; byteLength: number }> {
  const bundle = await buildPortableVectorBundle(projectId)
  const copy = new Uint8Array(bundle.bytes.byteLength)
  copy.set(bundle.bytes)
  const blob = new Blob([copy.buffer], { type: 'application/octet-stream' })
  downloadBlob(`${sanitizeFileName(projectName || projectId)}-向量随行包.yfevec`, blob)
  return { count: bundle.count, model: bundle.model, byteLength: bundle.bytes.byteLength }
}

/** 解析并按目标项目归属规整 `.yfevec` 二进制包 */
export async function parsePortableVectorBundle(
  raw: ArrayBuffer | Uint8Array,
  targetProjectId?: string,
): Promise<{ rows: VecRow[]; count: number; model: string }> {
  const wire = await decompressYfeVec(raw)
  const decoded = decodeVecWire(wire)
  if (!decoded.length) throw new Error('向量随行包里没有任何有效块')
  const rows = decoded.map((r) => {
    const pid = targetProjectId || r.projectId
    return {
      ...r,
      projectId: pid,
      id: vectorRowId(pid, r.kind, r.refId, r.chunkIdx),
      refKey: `${pid}::${r.refId}`,
    }
  })
  const latest = rows.reduce((best, r) => (r.updatedAt >= best.updatedAt ? r : best), rows[0])
  return { rows, count: rows.length, model: latest?.model || '' }
}

/** 导入 `.yfevec` 随行包进当前项目的向量后端（保留 VecBasis 授权依据） */
export async function importPortableVectorBundle(
  raw: ArrayBuffer | Uint8Array,
  targetProjectId: string,
): Promise<{ count: number; model: string }> {
  if (!targetProjectId) throw new Error('请先打开目标项目再导入向量包')
  const parsed = await parsePortableVectorBundle(raw, targetProjectId)
  await putVectors(parsed.rows)
  return { count: parsed.count, model: parsed.model }
}
