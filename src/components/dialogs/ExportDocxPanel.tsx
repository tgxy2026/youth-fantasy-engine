/**
 * 导出格式弹窗 · Word（DOCX）页签面板（全书 / 投稿稿件、排版预设与五项微调）
 */
import type { Chapter, CollectionKind } from '@/lib/types'
import {
  ChapterRangePicker,
  SegGroup,
  type DocxLayout,
  type DocxPreset,
  type ExportPrefs,
} from './ExportFormatShared'

export function ExportDocxPanel({
  prefs,
  collectionKind,
  intro,
  onChangeIntro,
  orderedAll,
  totalChaptersCount,
  picked,
  onChangePicked,
  onPatchPrefs,
  onApplyPreset,
  onPatchLayout,
}: {
  prefs: ExportPrefs
  collectionKind: CollectionKind | null
  intro: string
  onChangeIntro: (v: string) => void
  orderedAll: Chapter[]
  totalChaptersCount: number
  picked: Set<string>
  onChangePicked: (next: Set<string>) => void
  onPatchPrefs: (p: Partial<ExportPrefs>) => void
  onApplyPreset: (p: DocxPreset) => void
  onPatchLayout: (p: Partial<DocxLayout>) => void
}) {
  return (
    <>
      <SegGroup value={prefs.docxKind} onChange={v => onPatchPrefs({ docxKind: v })} options={[
        { label: '全书导出', value: 'book' as const, title: collectionKind ? '书名 → 各篇目 → 各小节，全部内容' : '书名 → 各卷 → 各章，全部内容' },
        { label: '投稿稿件', value: 'submission' as const, title: '书名大号居中、简介、选定章节按全书顺序输出' },
      ]} />

      <div className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <span className="text-ink-200 text-12">排版预设</span>
          <SegGroup value={prefs.docxPreset} onChange={onApplyPreset} options={[
            { label: '跟随默认', value: 'default' as const, title: '不附加任何排版，与旧版导出完全一致' },
            { label: '投稿标准', value: 'submission' as const, title: '宋体小四 + 首行缩进 2 字 + 1.5 倍行距，标题黑体（起点 / 晋江等投稿通用口径）' },
            { label: '紧凑阅读', value: 'compact' as const, title: '五号字 + 无缩进 + 单倍行距，适合自己打印阅读' },
            ...(prefs.docxPreset === 'custom' ? [{ label: '自定义', value: 'custom' as const }] : []),
          ]} />
        </div>
        {prefs.docxPreset === 'default' ? (
          <p className="text-10 leading-relaxed text-ink-500">
            当前不附加任何排版（与旧版导出观感完全一致）。选一个预设后可再逐项微调；投稿稿件即使停在这个档位也会按「投稿标准」排版。
          </p>
        ) : (
          <>
            <div className="flex items-center justify-between gap-3">
              <span className="text-ink-200 text-12">正文字号</span>
              <SegGroup value={prefs.docxLayout.fontSizePt} onChange={v => onPatchLayout({ fontSizePt: v })} options={[
                { label: '五号（10.5）', value: 10.5 },
                { label: '小四（12）', value: 12 },
                { label: '四号（14）', value: 14 },
              ]} />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-ink-200 text-12">正文对齐</span>
              <SegGroup value={prefs.docxLayout.align} onChange={v => onPatchLayout({ align: v })} options={[
                { label: '左对齐', value: 'left' as const },
                { label: '两端对齐', value: 'justify' as const, title: '长段落右缘更整齐，纸质阅读更舒服' },
              ]} />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-ink-200 text-12">首行缩进</span>
              <SegGroup value={prefs.docxLayout.firstLineChars} onChange={v => onPatchLayout({ firstLineChars: v })} options={[
                { label: '两字符', value: 2, title: '起点 / 晋江等平台投稿的通行口径' },
                { label: '不缩进', value: 0 },
              ]} />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-ink-200 text-12">行距</span>
              <SegGroup value={prefs.docxLayout.lineSpacing} onChange={v => onPatchLayout({ lineSpacing: v })} options={[
                { label: '单倍', value: 1 as const },
                { label: '1.5 倍', value: 1.5 as const, title: '投稿稿件的主流要求' },
              ]} />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-ink-200 text-12">正文字体</span>
              <SegGroup value={prefs.docxLayout.bodyFont} onChange={v => onPatchLayout({ bodyFont: v })} options={[
                { label: '宋体', value: '宋体' },
                { label: '黑体', value: '黑体' },
              ]} />
            </div>
            <p className="text-10 leading-relaxed text-ink-500">标题不随以上选项变化：书名黑体大号居中，{collectionKind ? '篇目 / 小节' : '卷 / 章'}标题黑体加粗左对齐。</p>
          </>
        )}
      </div>

      {prefs.docxKind === 'submission' && (
        <>
          <div>
            <div className="text-11 text-ink-500 mb-1">简介（默认取〈作品信息〉的「正式简介」，可在此临时修改）</div>
            <textarea
              value={intro}
              onChange={e => onChangeIntro(e.target.value)}
              rows={3}
              placeholder="还没有填写正式简介 —— 去〈作品信息〉表填一次，或直接在这里输入本次要用的简介。"
              className="w-full text-12 leading-relaxed bg-ink-900/60 border border-ink-700 rounded-lg p-2.5 text-ink-100 focus:border-amber/50 outline-none resize-none"
            />
          </div>
          <ChapterRangePicker
            orderedAll={orderedAll}
            totalCount={totalChaptersCount}
            picked={picked}
            onChangePicked={onChangePicked}
            maxHeightClass="max-h-40"
          />
        </>
      )}
    </>
  )
}
