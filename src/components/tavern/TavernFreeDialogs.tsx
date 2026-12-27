/**
 * 自由对话 · 弹窗与抽屉（3.8.4 · C5/F5 从 TavernFree 拆出）。
 *
 * 新建对话、检查点命名、设定更新、用量明细、收尾摘要、导出、在场调度。
 */
import { Modal } from '@/components/dialogs/Modal'
import { Button } from '@/components/common/Button'
import PromptModal from '@/components/dialogs/PromptModal'
import TavernFreeSetup from '@/components/tavern/TavernFreeSetup'
import TavernRevisionDialog from '@/components/tavern/TavernRevisionDialog'
import TavernExportDialog from '@/components/tavern/TavernExportDialog'
import TavernUsageDialog from '@/components/tavern/TavernUsageDialog'
import TavernCastDirector from '@/components/tavern/TavernCastDirector'
import { freeDocModel } from '@/lib/tavern/exportDoc'
import * as store from '@/lib/tavern/store'
import { showToast } from '@/components/dialogs/dialogs'
import type { TavernFreeModel } from '@/components/tavern/TavernFreeShared'

export default function TavernFreeDialogs({ model }: { model: TavernFreeModel }) {
  const {
    session, castCards, aiCards, nameOf, exportSpeakerOf,
    setupOpen, setSetupOpen, createFromDraft,
    cpNaming, setCpNaming, commitCheckpoint,
    reviseOpen, setReviseOpen, openRevise, revising, applyingRev, reviseError, proposals,
    picked, setPicked, applyPicked,
    usageOpen, setUsageOpen,
    endResult, setEndResult,
    exportOpen, setExportOpen,
    directorOpen, setDirectorOpen, directorRows, speakNext, setSpeakNext, applyDirection,
  } = model

  return (
    <>
      <TavernFreeSetup open={setupOpen} onCreate={createFromDraft} onCancel={() => setSetupOpen(false)} />

      {/* 检查点命名：留空就用「第 N 条」（allowEmpty 让它能直接回车）—— F1 */}
      <PromptModal
        open={cpNaming}
        title="给这个检查点起个名字"
        label="名字（可以留空）"
        placeholder="例：表白之前 / 搬走那天"
        allowEmpty
        onSubmit={commitCheckpoint}
        onCancel={() => setCpNaming(false)}
      />

      <TavernRevisionDialog
        open={reviseOpen}
        loading={revising}
        applying={applyingRev}
        proposals={proposals}
        picked={picked}
        error={reviseError}
        onToggle={id => setPicked(prev => {
          const next = new Set(prev)
          if (next.has(id)) next.delete(id)
          else next.add(id)
          return next
        })}
        onToggleAll={next => setPicked(next ? new Set(proposals.map(p => p.id)) : new Set())}
        onApply={() => void applyPicked()}
        onRetry={() => { if (session) void openRevise(session) }}
        onClose={() => setReviseOpen(false)}
      />

      {session && (
        <TavernUsageDialog
          open={usageOpen}
          onClose={() => setUsageOpen(false)}
          mode="free"
          session={session}
          chars={castCards}
        />
      )}

      {/* 收尾摘要：告诉作者这一场到底整理出了什么。
          没有它就等于「点了结束，什么也没看见」—— 人家会怀疑到底跑没跑。 */}
      <Modal
        open={!!endResult}
        onClose={() => setEndResult(null)}
        title="本轮已结束"
        width="lg"
        footer={
          <Button variant="primary" size="sm" onClick={() => setEndResult(null)}>知道了</Button>
        }
      >
        {endResult && (
          <div className="space-y-3">
            <p className="text-11 text-ink-400">
              这一场整理好了：{endResult.memories.length} 位角色的记忆已更新，对话已归档为只读。
              想接着往下演就新开一场 —— 记忆是跨会话共享的，Ta 不会失忆。
            </p>

            {endResult.varChanges.length > 0 && (
              <div>
                <div className="text-11 text-amber/80">本场数值</div>
                <ul className="mt-0.5 space-y-0.5">
                  {endResult.varChanges.map((c, i) => (
                    <li key={i} className="text-11 text-ink-300">
                      {c.label}：{String(c.from || '空')} → {String(c.to || '空')}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div>
              <div className="text-11 text-amber/80">写进 Ta 的日记</div>
              {Object.keys(endResult.journals).length === 0 ? (
                <p className="mt-0.5 text-11 text-ink-500">这次没有产出小结。</p>
              ) : (
                <ul className="mt-0.5 space-y-2">
                  {castCards.filter(c => endResult.journals[c.id]).map(c => (
                    <li key={c.id}>
                      <div className="text-11 text-ink-200">{c.name || '（未命名）'}</div>
                      <div className="text-11 text-ink-300 whitespace-pre-wrap leading-relaxed">
                        {endResult.journals[c.id]}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-1 text-10 text-ink-600">
                日记只给作者回顾用，不会注进以后的对话；完整内容在「角色卡片」页底部。
              </p>
            </div>
          </div>
        )}
      </Modal>

      {session && (
        <TavernExportDialog
          open={exportOpen}
          onClose={() => setExportOpen(false)}
          docTitle={session.title}
          kindLabel="对话记录"
          messageCount={session.messages.filter(m => m.role !== 'system').length}
          hiddenCount={session.messages.filter(m => m.hidden).length}
          build={o => freeDocModel(session, {
            ...o,
            nameOf,
            speakerOf: exportSpeakerOf,
            userLabel: (session.userCharId && nameOf(session.userCharId)) || '你',
          })}
        />
      )}

      <TavernCastDirector
        open={directorOpen}
        rows={directorRows}
        muted={session?.muted ?? []}
        talkativity={session?.talkativity ?? {}}
        showNext={aiCards.length > 1}
        nextId={speakNext}
        onPickNext={id => {
          setSpeakNext(speakNext === id ? '' : id)
          const hit = aiCards.find(c => c.id === id)
          showToast(speakNext === id ? '已取消指定' : '下一位由 ' + (hit?.name ?? '该角色') + ' 接话', 'info')
        }}
        onToggleMute={(id, next) => { if (session) void applyDirection(store.setMuted(session, id, next)) }}
        onSetTalkativity={(id, v) => { if (session) void applyDirection(store.setTalkativity(session, id, v)) }}
        contextMode={session?.castContextMode ?? 'full'}
        onChangeContextMode={mode => { if (session) void applyDirection({ ...session, castContextMode: mode }) }}
        onClose={() => setDirectorOpen(false)}
        note="只影响这一场的发言安排：不改角色卡，也不删记忆 —— 静音的人依然算在场，只是这一轮不发言。"
      />
    </>
  )
}
