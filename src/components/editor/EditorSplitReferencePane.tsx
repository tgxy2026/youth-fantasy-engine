/**
 * 编辑区双栏分屏对照面板（3.9.2 · Phase B2）。
 */
import { ArrowRight, BookOpenText, Columns2, Copy, X } from 'lucide-react'
import type { Chapter, Volume } from '@/lib/types'
import { Button } from '@/components/common/Button'
import { copyText } from '@/components/dialogs/dialogs'
import { Z } from '@/lib/app/zLayer'
import { foldZoomLength } from '@/lib/settings/theme'
import { useEditorSplitPane, type SplitRefSource } from '@/components/editor/useEditorSplitPane'

interface Props {
  open: boolean
  docked: boolean
  projectId: string
  activeId: string | null
  volumes: Volume[]
  chapters: Chapter[]
  chapterSeqs: Map<string, number>
  onOpenChapter: (id: string) => void
  onClose: () => void
}

const SOURCE_TABS: ReadonlyArray<[SplitRefSource, string]> = [
  ['prev-chapter', '上一章'],
  ['any-chapter', '指定章'],
  ['chapter-outline', '本章细纲'],
  ['character-bio', '角色小传'],
]

export function EditorSplitReferencePane({
  open, docked, projectId, activeId, volumes, chapters, chapterSeqs, onOpenChapter, onClose,
}: Props) {
  const m = useEditorSplitPane({ open, projectId, activeId, volumes, chapters })
  if (!open) return null

  const chapterToRender = m.source === 'prev-chapter' ? m.prevChapter : m.selectedChapter
  const copyShownChapter = () => {
    if (!chapterToRender?.content) return
    void copyText(chapterToRender.content, '已复制对照章节全文')
  }

  return (
    <section
      aria-label="分屏对照"
      data-docked={docked ? '1' : '0'}
      className="fixed right-3 top-[5.75rem] bottom-10 w-96 max-w-[calc(100%-1.5rem)] yfe-surface-4-soft border border-ink-700 rounded-xl shadow-2xl flex flex-col"
      style={{
        zIndex: Z.pageBase,
        top: foldZoomLength('5.75rem'),
        right: foldZoomLength('0.75rem'),
        bottom: foldZoomLength('2.5rem'),
        width: foldZoomLength('24rem'),
      }}
    >
      <header className="flex items-center gap-2 px-3 h-10 border-b border-ink-700 shrink-0">
        <Columns2 size={14} className="text-amber shrink-0" />
        <span className="text-12 font-semibold text-ink-200 flex-1 truncate">分屏对照</span>
        <Button variant="icon-muted" onClick={onClose} className="p-1" title="收起分屏对照" aria-label="收起分屏对照">
          <X size={16} />
        </Button>
      </header>

      <nav className="flex border-b border-ink-700 px-2 pt-1 shrink-0" aria-label="对照来源">
        {SOURCE_TABS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => m.setSource(id)}
            aria-pressed={m.source === id}
            className={`flex-1 px-1 py-2 text-11 border-b-2 transition-colors ${
              m.source === id ? 'border-amber text-amber' : 'border-transparent text-ink-400 hover:text-ink-100'
            }`}
          >
            {label}
          </button>
        ))}
      </nav>

      {(m.source === 'prev-chapter' || m.source === 'any-chapter') && (
        <div className="flex-1 min-h-0 flex flex-col">
          <div className="px-3 py-2 border-b border-ink-700/70 flex items-center gap-2 shrink-0">
            {m.source === 'any-chapter' ? (
              <select
                value={m.targetChapterId}
                onChange={e => m.setTargetChapterId(e.target.value)}
                aria-label="选择对照章节"
                className="min-w-0 flex-1 rounded border border-ink-700 bg-ink-900 px-2 py-1 text-11 text-ink-100"
              >
                {m.ordered.map(c => {
                  const no = chapterSeqs.get(c.id) ?? 0
                  return <option key={c.id} value={c.id}>{no > 0 ? `第${no}章 · ` : ''}{c.title}</option>
                })}
              </select>
            ) : (
              <span className="min-w-0 flex-1 text-11 text-ink-300 truncate">
                {chapterToRender
                  ? `${(chapterSeqs.get(chapterToRender.id) ?? 0) > 0 ? `第${chapterSeqs.get(chapterToRender.id)}章 · ` : ''}${chapterToRender.title}`
                  : '当前已是全书第一章'}
              </span>
            )}
            {chapterToRender && (
              <>
                <Button variant="secondary" size="xs" onClick={copyShownChapter} title="复制全文">
                  <Copy size={11} />
                </Button>
                <Button variant="secondary" size="xs" onClick={() => onOpenChapter(chapterToRender.id)} title="切到该章编辑">
                  编辑 <ArrowRight size={11} className="ml-0.5" />
                </Button>
              </>
            )}
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto p-3 font-serif text-13 leading-loose text-ink-200 whitespace-pre-wrap break-words select-text">
            {chapterToRender
              ? (chapterToRender.content?.trim() ? chapterToRender.content : '（该章暂无正文内容）')
              : '没有可对照的上一章。'}
          </div>
        </div>
      )}

      {m.source === 'chapter-outline' && (
        <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2.5">
          {m.outlineInfo.loading ? (
            <div className="text-11 text-ink-500">正在读取本章细纲…</div>
          ) : m.outlineInfo.error ? (
            <div className="text-11 text-danger">{m.outlineInfo.error}</div>
          ) : (
            <>
              <div className="flex items-center gap-1.5 text-11 font-medium text-ink-200">
                <BookOpenText size={13} className="text-amber shrink-0" />
                <span className="truncate">{m.outlineInfo.title}</span>
              </div>
              {m.outlineInfo.groups.length === 0 ? (
                <p className="text-11 text-ink-500">暂无已填写的细纲字段。</p>
              ) : (
                m.outlineInfo.groups.map(g => (
                  <div key={g.label} className="rounded-lg border border-ink-700/80 yfe-surface-3 p-2">
                    <div className="text-10 text-amber/90 font-medium mb-1">{g.label}</div>
                    <div className="text-11 text-ink-200 whitespace-pre-wrap break-words leading-relaxed select-text">{g.value}</div>
                  </div>
                ))
              )}
            </>
          )}
        </div>
      )}

      {m.source === 'character-bio' && (
        <div className="flex-1 min-h-0 flex flex-col">
          <div className="px-3 py-2 border-b border-ink-700/70 shrink-0">
            <select
              value={m.targetCharId}
              onChange={e => m.setTargetCharId(e.target.value)}
              aria-label="选择角色小传"
              className="w-full rounded border border-ink-700 bg-ink-900 px-2 py-1 text-11 text-ink-100"
            >
              {m.charOptions.length === 0 && <option value="">暂无主要/次要角色</option>}
              {m.charOptions.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
            {m.bioInfo.loading ? (
              <div className="text-11 text-ink-500">正在读取角色小传…</div>
            ) : m.bioInfo.error ? (
              <div className="text-11 text-danger">{m.bioInfo.error}</div>
            ) : !m.bioInfo.bio ? (
              <div className="text-11 text-ink-500">该角色暂未编写人物小传。</div>
            ) : (
              <>
                {m.bioInfo.bio.prose?.trim() && (
                  <div className="rounded-lg border border-ink-700/80 yfe-surface-3 p-2.5 text-11 text-ink-200 whitespace-pre-wrap leading-relaxed select-text">
                    {m.bioInfo.bio.prose}
                  </div>
                )}
                {m.sortedBioNodes.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-10 text-ink-500">重要节点 · {m.sortedBioNodes.length}</div>
                    {m.sortedBioNodes.map(node => (
                      <div key={node.id} className="rounded border border-ink-700/70 bg-ink-900/60 p-2 text-10 space-y-0.5">
                        <div className="flex items-center justify-between gap-2 text-amber">
                          <span className="font-medium truncate">{node.title}</span>
                          <span className="shrink-0 text-9 text-ink-500">
                            {node.phase === 'prequel' ? '前传' : `第${node.chapterNo}章`}
                          </span>
                        </div>
                        {node.summary && <div className="text-ink-300 leading-relaxed">{node.summary}</div>}
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      <footer className="px-3 py-2 border-t border-ink-700 text-10 text-ink-500 shrink-0">
        {docked ? '宽屏停靠模式：正文保持可读宽度；可随时对照或跳转编辑。' : '窄窗浮层模式：可随时收起，避免挤压正文字宽。'}
      </footer>
    </section>
  )
}
