/**
 * 酒馆模式 · 推演报告（tavern-report）
 *
 * 定位：剧情模式的产出。方案 §8.2 的布局 —— 左列表、右详情，三档 findings 分组。
 *
 * 🔑 每条 finding 提供**跳转到对应条目**：派发 `yfe:navigate` 事件（detail 为 { tabId, rowId }），
 *    App 侧会切页签并把该行高亮 —— 这是「报告必须能指回具体条目」这条规矩的最后一环，
 *    否则作者拿着一堆描述也找不到该改哪里。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import HelpPopover from '@/components/common/HelpPopover'
import { PAGE_DESCRIPTION_CLASS, PAGE_HEADER_BLOCK_CLASS, PAGE_TITLE_CLASS } from '@/components/common/PageHeader'
import AIDataSourceNote from '@/components/ai/AIDataSourceNote'
import * as store from '@/lib/tavern/store'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { Button } from '@/components/common/Button'
import SelectRow from '@/components/common/SelectRow'
import TavernExportDialog from '@/components/tavern/TavernExportDialog'
import { reportDocModel } from '@/lib/tavern/exportDoc'
import { TABS } from '@/lib/schema'
import type { TavernReport as Report, TavernFinding, TavernReportIndexItem } from '@/lib/tavern/types'

const LEVEL_STYLE: Record<TavernFinding['level'], string> = {
  矛盾: 'text-danger border-danger/35 bg-danger/10',
  漏洞: 'text-orange-400 border-orange-400/35 bg-orange-400/10',
  存疑: 'text-info border-info/35 bg-info/10',
}
const LEVELS: TavernFinding['level'][] = ['矛盾', '漏洞', '存疑']

const tabName = (id: string) => TABS.find(t => t.id === id)?.name ?? id

/**
 * 报告名：默认「推演标题 + 报告」。
 * 同一场推演可以反复结束、生成多份报告，光显示推演标题会分不清是哪一份；
 * 末尾补「报告」二字既点明它是报告，也让左侧列表一眼能对上号。
 */
const reportName = (sessionTitle: string) =>
  (sessionTitle.endsWith('报告') ? sessionTitle : `${sessionTitle} · 报告`)

export default function TavernReport() {
  const [list, setList] = useState<TavernReportIndexItem[]>([])
  const [activeId, setActiveId] = useState('')
  const [report, setReport] = useState<Report | null>(null)
  /** 左栏筛选词（报告攒多了一行行找太慢） */
  const [q, setQ] = useState('')
  /** 导出文档弹窗（B5） */
  const [exportOpen, setExportOpen] = useState(false)

  const refresh = useCallback(async () => {
    try {
      const items = await store.listReports()
      setList(items)
      setActiveId(prev => (prev && items.some(x => x.id === prev) ? prev : (items[0]?.id ?? null)))
    } catch {
      showToast('读取报告列表失败', 'error')
    }
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  useEffect(() => {
    let alive = true
    if (!activeId) { setReport(null); return }
    void store.getReport(activeId).then(r => { if (alive) setReport(r) })
    return () => { alive = false }
  }, [activeId])

  /** 跳到该 finding 指向的表与行（App 侧会切页签并高亮） */
  const jumpTo = (f: TavernFinding) => {
    if (!f.targetTabId) return
    window.dispatchEvent(new CustomEvent('yfe:navigate', {
      detail: { tabId: f.targetTabId, rowId: f.targetRecordId },
    }))
  }

  const removeReport = async () => {
    if (!report) return
    const okDel = await confirmDialog({ title: '删除这份报告？', message: `「${report.sessionTitle}」的推演报告将被删除，不可恢复。`, confirmText: '删除' })
    if (!okDel) return
    try {
      await store.deleteReport(report.id)
      setActiveId('')
      setReport(null)
      await refresh()
      showToast('已删除')
    } catch (e) {
      showToast('删除报告失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    }
  }

  const grouped = (r: Report) => LEVELS.map(lv => ({ lv, items: r.findings.filter(f => f.level === lv) }))

  /** 左栏列表：按报告名 / 锚点章名过滤 */
  const rows = useMemo(() => {
    const kw = q.trim().toLowerCase()
    if (!kw) return list
    return list.filter(it =>
      `${reportName(it.sessionTitle)} ${it.anchorChapterLabel}`.toLowerCase().includes(kw))
  }, [list, q])

  return (
    <div className="page-enter flex h-full flex-col overflow-hidden">
      <header data-guide="page-header" className={`${PAGE_HEADER_BLOCK_CLASS} mb-3`}>
        <div className="flex items-center gap-1.5">

          <h1 className={PAGE_TITLE_CLASS}>推演报告</h1>

          <HelpPopover title="推演报告怎么看" width="22rem" size={14}>
            {'每场推演结束后的合理性诊断 —— 只在推演里跑，不会写回你的小说。\n\n· 左栏是历次报告（可筛选），右边是当前这份的正文；\n· 每条问题尽量指向具体角色卡或表格条目，点「定位」直接跳过去核对；\n· 「导出」可以把报告存成 Markdown 或单文件 HTML；\n· 报告只是建议：它说的是「这里可能不合理」，改不改由你定。'}
            <AIDataSourceNote feature="tavern-report" />
          </HelpPopover>

        </div>
        <p className={PAGE_DESCRIPTION_CLASS}>每场推演后的合理性报告，问题尽量指向具体设定条目。</p>
      </header>

      {list.length === 0 ? (
        <div className="flex-1 flex items-center justify-center">
          <div className="text-center">
            <p className="text-13 text-ink-300">还没有推演报告</p>
            <p className="mt-2 text-12 text-ink-500 leading-relaxed">
              去「剧情推演」演完一场，点「结束推演」，报告就会出现在这里。
            </p>
          </div>
        </div>
      ) : (
        <div className="flex flex-1 min-h-0 gap-3 pt-3">
          {/* 左栏：报告列表（名称默认「推演标题 + 报告」） */}
          <aside data-guide="tavern-report-list" className="flex w-72 shrink-0 flex-col gap-2 rounded-lg border border-ink-700 bg-ink-850/40 p-3">
            {list.length > 4 && (
              <input
                className="w-full rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-11 text-ink-100 outline-none focus:border-amber/50"
                placeholder="筛选报告（标题 / 锚点）"
                value={q}
                onChange={e => setQ(e.target.value)}
              />
            )}
            <div className="min-h-0 flex-1 space-y-1 overflow-y-auto">
              {rows.map(it => {
                const active = activeId === it.id
                const total = it.counts['矛盾'] + it.counts['漏洞'] + it.counts['存疑']
                return (
                  <SelectRow
                    key={it.id}
                    type="button"
                    selected={active}
                    variant="outline"
                    onClick={() => setActiveId(it.id)}
                    className="min-w-0 flex-col gap-1 rounded-md px-2 py-2"
                    title={reportName(it.sessionTitle)}
                  >
                    <div className={`line-clamp-2 w-full break-words text-12 font-medium ${active ? 'text-amber' : 'text-ink-100'}`}>
                      {reportName(it.sessionTitle)}
                    </div>
                    <div className="w-full truncate text-11 text-ink-400" title={it.anchorChapterLabel}>
                      {it.anchorChapterLabel || '（无锚点）'}
                    </div>
                    <div className="flex w-full flex-wrap items-baseline justify-between gap-x-2 gap-y-1 text-11">
                      <div className="flex flex-wrap gap-x-2 gap-y-1">
                        {it.counts['矛盾'] > 0 && <span className="whitespace-nowrap text-danger">矛盾 {it.counts['矛盾']}</span>}
                        {it.counts['漏洞'] > 0 && <span className="whitespace-nowrap text-amber">漏洞 {it.counts['漏洞']}</span>}
                        {it.counts['存疑'] > 0 && <span className="whitespace-nowrap text-ink-400">存疑 {it.counts['存疑']}</span>}
                        {total === 0 && <span className="whitespace-nowrap text-ink-400">未发现问题</span>}
                      </div>
                      <span className="whitespace-nowrap text-ink-500">{new Date(it.createdAt).toLocaleDateString()}</span>
                    </div>
                  </SelectRow>
                )
              })}
              {rows.length === 0 && (
                <p className="px-1 py-2 text-11 leading-relaxed text-ink-500">没有匹配的报告。</p>
              )}
            </div>
            <div className="shrink-0 border-t border-ink-700 pt-2 text-10 text-ink-500">共 {list.length} 份</div>
          </aside>

          {/* 右栏：详情 */}
          <div data-guide="tavern-report-detail" className="flex-1 min-w-0 overflow-y-auto rounded-lg border border-ink-700 p-4">
            {!report ? (
              <div className="text-center text-12 text-ink-500 py-10">在列表中选一份报告</div>
            ) : (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="text-15 font-semibold text-ink-50 truncate">{reportName(report.sessionTitle)}</h2>
                    <div className="mt-0.5 text-11 text-ink-500">
                      {report.anchorChapterLabel || '（无锚点）'} · {report.mode === 'immersive' ? '沉浸推演' : '导演推演'} ·
                      {' '}{new Date(report.createdAt).toLocaleString()}
                    </div>
                    {report.cast.length > 0 && (
                      <div className="mt-1 text-11 text-ink-500">
                        {report.cast.map(c => `${c.name}（${c.role === 'user' ? '你演' : c.role === 'ai' ? 'AI 演' : '在场'}）`).join('、')}
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <Button
                      variant="secondary" size="md"
                      onClick={() => setExportOpen(true)}
                      title="把这份报告导出成 Markdown 或带样式的单文件 HTML"
                    >
                      导出
                    </Button>
                    <Button variant="danger" size="md" onClick={removeReport}>删除</Button>
                  </div>
                </div>

                <section className="rounded-lg border border-ink-700 bg-ink-850/40 p-3">
                  <div className="text-11 text-ink-500 mb-1">概览</div>
                  <div className="text-13 text-ink-200 leading-relaxed whitespace-pre-wrap">{report.overview}</div>
                </section>

                {report.findings.length === 0 ? (
                  <div className="rounded-lg border border-ink-700 bg-ink-850/40 p-4 text-center text-12 text-ink-400">
                    这一场没有发现问题 —— 角色反应与设定是自洽的。
                  </div>
                ) : (
                  grouped(report).map(({ lv, items }) => items.length === 0 ? null : (
                    <section key={lv}>
                      <div className={`inline-block rounded px-2 py-0.5 text-11 border ${LEVEL_STYLE[lv]}`}>
                        {lv} · {items.length} 条
                      </div>
                      <div className="mt-2 space-y-2">
                        {items.map(f => (
                          <div key={f.id} className="rounded-lg border border-ink-700 bg-ink-850/30 p-3">
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                {f.targetLabel && (
                                  <div className="text-11 text-ink-400">
                                    {f.targetTabId ? tabName(f.targetTabId) : '（未能定位）'}
                                    {f.targetLabel ? ` · ${f.targetLabel}` : ''}
                                  </div>
                                )}
                                <div className="mt-0.5 text-13 text-ink-100 leading-relaxed">{f.detail}</div>
                                {f.suggestion && (
                                  <div className="mt-1 text-12 text-ink-400 leading-relaxed">建议：{f.suggestion}</div>
                                )}
                              </div>
                              {f.targetTabId && f.targetRecordId && (
                                <Button variant="secondary" size="md" className="shrink-0" onClick={() => jumpTo(f)}>
                                  定位
                                </Button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>
                  ))
                )}

                <div className="border-t border-ink-700 pt-2 text-11 text-ink-500">
                  报告只做诊断，不会写回任何项目表 —— 是否采纳由你决定。
                  {report.findings.some(f => f.level === '存疑') && ' 「存疑」是模型有疑虑但指不出具体条目的部分，未必是错。'}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {report && (
        <TavernExportDialog
          open={exportOpen}
          onClose={() => setExportOpen(false)}
          docTitle={`${report.sessionTitle} · 推演报告`}
          kindLabel="推演报告"
          metaLabel="附报告信息"
          metaHint="锚点、推演类型、参演角色与生成时间 —— 报告攒多了也能一眼认出是哪一份。"
          summary={o => {
            const total = report.findings.length
            return [
              total === 0 ? '未发现问题' : `共 ${total} 条问题（矛盾 ${report.findings.filter(f => f.level === '矛盾').length} · 漏洞 ${report.findings.filter(f => f.level === '漏洞').length} · 存疑 ${report.findings.filter(f => f.level === '存疑').length}）`,
              o.withMeta ? '附报告信息' : '',
            ].filter(Boolean).join(' · ')
          }}
          build={o => reportDocModel(report, tabName, o)}
        />
      )}
    </div>
  )
}
