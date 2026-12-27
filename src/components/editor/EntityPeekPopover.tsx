/**
 * 行内实体速览卡（3.9.2 · Phase B1）。
 *
 * 按需加载角色卡或世界设定表条目 + 截至当前章节的 `stateAt` 状态演变，
 * 过滤 `__` 内部字段与 D 级保密信息。关闭后把焦点精确归还 `<textarea>`。
 */
import { useEffect, useState } from 'react'
import { ArrowUpRight, Pin, Sparkles, X } from 'lucide-react'
import * as db from '@/lib/db'
import { getTab } from '@/lib/schema'
import type { RecordRef } from '@/lib/revision/revisionTypes'
import { readAliases } from '@/lib/settings/aliases'
import { secrecyOf } from '@/lib/ai/secrecy'
import { readStateRecords, stateAt, type StateRecord } from '@/lib/settings/stateTrack'
import { Button } from '@/components/common/Button'
import { Z } from '@/lib/app/zLayer'
import type { RefName } from '@/components/editor/novelEditorHelpers'

export interface EntityPeekState {
  hit: RefName
  left: number
  top: number
}

interface Props {
  peek: EntityPeekState
  chapterNo: number
  onOpenRecord: (ref: RecordRef) => void
  onPinRef?: (ref: RecordRef) => void
  onClose: () => void
}

interface LoadedEntityDetail {
  title: string
  tabName: string
  aliases: string[]
  secrecy: string
  fields: Array<{ label: string; value: string }>
  state: StateRecord | null
}

function summarizeData(data: Record<string, string>): Array<{ label: string; value: string }> {
  const out: Array<{ label: string; value: string }> = []
  for (const [key, raw] of Object.entries(data)) {
    if (key.startsWith('__')) continue
    const label = key.replace(/^.*::/, '').trim()
    if (!label || label === '保密等级' || label === '别称' || label === '别名') continue
    const val = String(raw ?? '').trim()
    if (!val) continue
    out.push({ label, value: val.length > 90 ? `${val.slice(0, 90)}…` : val })
    if (out.length >= 5) break
  }
  return out
}

export function EntityPeekPopover({ peek, chapterNo, onOpenRecord, onPinRef, onClose }: Props) {
  const [detail, setDetail] = useState<LoadedEntityDetail | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    const ref = peek.hit.ref
    void (async () => {
      try {
        let data: Record<string, string> = {}
        let title = peek.hit.aliasOf ?? peek.hit.name
        if (ref.kind === 'card') {
          const cards = await db.getCardRecordsFor(ref.projectId, ref.tabId)
          const found = cards.find(c => c.id === ref.id)
          if (found) {
            title = found.name || title
            data = found.data ?? {}
          }
        } else {
          const rows = await db.getTableRowsFor(ref.projectId, ref.tabId)
          const found = rows.find(r => r.id === ref.id)
          if (found) data = found.data ?? {}
        }
        const stateList = await readStateRecords().catch(() => [] as StateRecord[])
        const latestState = chapterNo > 0 ? stateAt(stateList, ref, chapterNo) : null
        if (cancelled) return
        const secrecy = secrecyOf(data)
        setDetail({
          title,
          tabName: getTab(ref.tabId)?.name ?? ref.tabId,
          aliases: readAliases(ref.tabId, data),
          secrecy,
          fields: secrecy === 'D' ? [] : summarizeData(data),
          state: latestState,
        })
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [peek.hit, chapterNo])

  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-label="实体设定速览"
      onMouseDown={e => e.stopPropagation()}
      onKeyDown={e => { if (e.nativeEvent.isComposing) return; if (e.key === 'Escape') { e.preventDefault(); onClose() } }}
      className="absolute w-80 max-w-[calc(100%-16px)] rounded-xl border border-ink-600 bg-ink-900/95 backdrop-blur-md shadow-2xl p-3 text-11 space-y-2"
      style={{ left: peek.left, top: peek.top, zIndex: Z.pageTip }}
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="font-semibold text-12 text-ink-50 truncate">
              {detail?.title ?? (peek.hit.aliasOf || peek.hit.name)}
            </span>
            <span className="shrink-0 rounded bg-ink-800 px-1.5 py-0.5 text-11 text-ink-400">
              {detail?.tabName ?? getTab(peek.hit.ref.tabId)?.name ?? peek.hit.tabId}
            </span>
          </div>
          {peek.hit.aliasOf && (
            <div className="text-11 text-ink-500 mt-0.5">正文出现别称：{peek.hit.name}</div>
          )}
          {detail && detail.aliases.length > 0 && (
            <div className="text-11 text-ink-500 truncate mt-0.5">别称：{detail.aliases.join('、')}</div>
          )}
        </div>
        <Button variant="icon-muted" onClick={onClose} className="p-0.5 shrink-0" title="关闭（Esc）" aria-label="关闭实体速览">
          <X size={14} />
        </Button>
      </div>

      {loading ? (
        <div className="text-11 text-ink-500 py-2">正在读取设定摘要…</div>
      ) : detail?.secrecy === 'D' ? (
        <div className="rounded border border-ink-700 bg-ink-950/60 px-2 py-1.5 text-11 text-ink-400">
          该条目当前标为「D 级（弃用/终结）」，速览已隐藏详细设定；如需查看请打开原卡。
        </div>
      ) : (
        <div className="space-y-1.5 max-h-48 overflow-y-auto pr-0.5">
          {detail?.state && (
            <div className="rounded-lg border border-amber/30 bg-amber/10 px-2 py-1.5 text-11">
              <div className="flex items-center gap-1 text-amber font-medium">
                <Sparkles size={10} /> 截至第 {detail.state.chapterNo} 章状态
              </div>
              <div className="text-ink-100 mt-0.5 leading-relaxed">{detail.state.state}</div>
            </div>
          )}
          {detail?.fields.length ? (
            <dl className="space-y-1">
              {detail.fields.map(f => (
                <div key={f.label} className="text-11 leading-relaxed">
                  <dt className="inline text-ink-500 mr-1">{f.label}：</dt>
                  <dd className="inline text-ink-200 break-words">{f.value}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <div className="text-11 text-ink-500">暂无已填写的公开设定字段。</div>
          )}
        </div>
      )}

      <div className="flex items-center justify-between gap-2 pt-1 border-t border-ink-700/70">
        {onPinRef ? (
          <Button
            variant="secondary"
            size="xs"
            onClick={() => { onPinRef(peek.hit.ref); onClose() }}
            title="固定到本章「关联资料」"
          >
            <Pin size={11} className="mr-1" /> 固定到本章
          </Button>
        ) : <span />}
        <Button
          variant="primary"
          size="xs"
          onClick={() => { onOpenRecord(peek.hit.ref); onClose() }}
        >
          打开原卡 <ArrowUpRight size={11} className="ml-0.5" />
        </Button>
      </div>
    </div>
  )
}
