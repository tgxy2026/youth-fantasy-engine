/**
 * 地图编辑 · 旧导入门面（4.0 · Phase B 拆分后保留）
 *
 * 既有调用方（GeoMapEditor / useGeoMapEditorState）与本文件路径保持不变；
 * 实现分别位于 GeoMapSidebar / GeoMapDialogs / GeoMapDetailPanel。
 */
export { GeoMapSidebar } from '@/components/world/GeoMapSidebar'
export { MapInfoModal, RangePicker, Field } from '@/components/world/GeoMapDialogs'
export type { MapInfoSubmit } from '@/components/world/GeoMapDialogs'
export { AddMarkerForm, DetailPanel } from '@/components/world/GeoMapDetailPanel'
