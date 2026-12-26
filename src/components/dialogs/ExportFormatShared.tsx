/**
 * 导出格式弹窗共享类型、预设常量、校验函数与复用 UI（分段开关 / 章节范围选择器）
 */
import { Button } from '@/components/common/Button'
import type { Chapter } from '@/lib/types'
import type { PlatformTextOptions } from '@/lib/storage/exporter'

export type ExportTab = 'platform' | 'markdown' | 'docx' | 'pdf'
/** 预设档是 UI 层概念（exporter 只认五值对象）；'custom' = 手动改过任意单项 */
export type DocxPreset = 'default' | 'submission' | 'compact' | 'custom'

export interface DocxLayout {
  fontSizePt: number
  align: 'left' | 'justify'
  firstLineChars: number
  lineSpacing: 1 | 1.5
  bodyFont: string
}

export interface ExportPrefs {
  tab: ExportTab
  platform: Required<Pick<PlatformTextOptions, 'chapterTitle' | 'paragraphGap' | 'includeVolumeTitle'>> & { includeAppendix: boolean }
  headingOffset: 0 | 1 | 2 | 3
  docxKind: 'book' | 'submission'
  docxPreset: DocxPreset
  docxLayout: DocxLayout
  /** 整书 PDF 独立的「卷标题与分页」偏好（避免窜改平台粘贴版设置） */
  pdfIncludeVolumeTitle?: boolean
}

/** 预设档定义（与 exporter 的 DocxLayoutOptions 同构）：投稿标准 = 宋体小四 + 缩进 2 字 + 1.5 倍行距（起点 / 晋江等投稿通用口径）；紧凑 = 五号 + 无缩进 + 单倍 */
export const DOCX_PRESET_LAYOUTS: Record<'submission' | 'compact', DocxLayout> = {
  submission: { fontSizePt: 12, align: 'left', firstLineChars: 2, lineSpacing: 1.5, bodyFont: '宋体' },
  compact: { fontSizePt: 10.5, align: 'left', firstLineChars: 0, lineSpacing: 1, bodyFont: '宋体' },
}

export const DEFAULT_PREFS: ExportPrefs = {
  tab: 'platform',
  platform: { chapterTitle: 'as-is', paragraphGap: 'blank', includeVolumeTitle: true, includeAppendix: false },
  headingOffset: 0,
  docxKind: 'book',
  docxPreset: 'default',
  docxLayout: DOCX_PRESET_LAYOUTS.submission,
  pdfIncludeVolumeTitle: true,
}

export const PREFS_KEY = 'exportFormatPrefs'

export function schemePrefs(value: unknown): ExportPrefs | null {
  if (!value || typeof value !== 'object') return null
  const p = value as Partial<ExportPrefs>, platform = p.platform, layout = p.docxLayout
  if (!platform || !layout || !['platform', 'markdown', 'docx', 'pdf'].includes(p.tab ?? '') ||
    !['as-is', 'numbered', 'none'].includes(platform.chapterTitle) || !['blank', 'compact'].includes(platform.paragraphGap) ||
    typeof platform.includeVolumeTitle !== 'boolean' || typeof platform.includeAppendix !== 'boolean' ||
    ![0, 1, 2, 3].includes(p.headingOffset ?? -1) || !['book', 'submission'].includes(p.docxKind ?? '') ||
    !['default', 'submission', 'compact', 'custom'].includes(p.docxPreset ?? '') ||
    !Number.isFinite(layout.fontSizePt) || !['left', 'justify'].includes(layout.align) ||
    ![0, 2].includes(layout.firstLineChars) || ![1, 1.5].includes(layout.lineSpacing) || typeof layout.bodyFont !== 'string') return null
  return p as ExportPrefs
}

/** 分段开关（与全局 toggle 视觉约定一致：selected = 选中态） */
export function SegGroup<T extends string | number | boolean>({ value, onChange, options }: {
  value: T
  onChange: (v: T) => void
  options: { label: string; value: T; title?: string }[]
}) {
  return (
    <div className="inline-flex rounded-lg border border-ink-700 overflow-hidden">
      {options.map(o => (
        <button
          key={String(o.value)}
          type="button"
          title={o.title}
          onClick={() => onChange(o.value)}
          className={`px-3 py-1.5 text-11 transition-colors ${
            o.value === value ? 'bg-amber/15 text-amber' : 'bg-ink-900 text-ink-300 hover:bg-ink-800'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** 可复用章节范围选择器（平台粘贴版 / Markdown / PDF / DOCX 投稿稿共用） */
export function ChapterRangePicker({
  orderedAll,
  totalCount,
  picked,
  onChangePicked,
  maxHeightClass = 'max-h-36',
  showToggle = false,
  enabled = true,
  onToggleEnabled,
}: {
  orderedAll: Chapter[]
  totalCount: number
  picked: Set<string>
  onChangePicked: (next: Set<string>) => void
  maxHeightClass?: string
  showToggle?: boolean
  enabled?: boolean
  onToggleEnabled?: (v: boolean) => void
}) {
  const listContent = (
    <div className={showToggle ? 'mt-2 space-y-1.5' : ''}>
      <div className={`flex items-center justify-between text-11 text-ink-500 ${showToggle ? '' : 'mb-1'}`}>
        <span>{showToggle ? `已选 ${picked.size} / ${totalCount} 章` : `选定章节（已选 ${picked.size} / ${totalCount}）`}</span>
        <span className="flex items-center gap-1">
          <Button variant="secondary" size="xs" onClick={() => onChangePicked(new Set(orderedAll.map(c => c.id)))}>全选</Button>
          <Button variant="secondary" size="xs" onClick={() => onChangePicked(new Set())}>清空</Button>
        </span>
      </div>
      <div className={`${maxHeightClass} overflow-y-auto border border-ink-700 rounded-lg divide-y divide-ink-700`}>
        {orderedAll.map(ch => (
          <label key={ch.id} className="flex items-center gap-2 px-2.5 py-1 text-12 text-ink-200 hover:bg-ink-800/60 cursor-pointer">
            <input type="checkbox" className="accent-[rgb(var(--amber))]" checked={picked.has(ch.id)}
              onChange={e => {
                const next = new Set(picked)
                if (e.target.checked) next.add(ch.id)
                else next.delete(ch.id)
                onChangePicked(next)
              }} />
            <span className="truncate" title={ch.title}>{ch.title}</span>
            <span className="ml-auto text-10 text-ink-500 shrink-0">{(ch.content || '').trim() ? undefined : '（无正文）'}</span>
          </label>
        ))}
      </div>
    </div>
  )

  if (!showToggle) return <div>{listContent}</div>
  return (
    <div className="border-t border-ink-700 pt-2">
      <div className="flex items-center justify-between">
        <span className="text-ink-200 text-12">导出章节范围</span>
        <SegGroup value={enabled} onChange={v => onToggleEnabled?.(v)} options={[
          { label: '全书导出', value: false },
          { label: '选定章节', value: true },
        ]} />
      </div>
      {enabled && listContent}
    </div>
  )
}
