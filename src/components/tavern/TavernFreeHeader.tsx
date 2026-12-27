/**
 * 自由对话 · 页头（3.8.4 · C5/F5 从 TavernFree 拆出）。
 *
 * 只放「本场」的操作：结束 / 中止 / 导出 / 删除、未整理提示与归档状态；
 * 选会话与新建在左栏（TavernFreeSessionList）。
 */
import HelpPopover from '@/components/common/HelpPopover'
import { PAGE_DESCRIPTION_CLASS, PAGE_HEADER_BLOCK_CLASS, PAGE_TITLE_CLASS } from '@/components/common/PageHeader'
import AIDataSourceNote from '@/components/ai/AIDataSourceNote'
import { Button } from '@/components/common/Button'
import { pendingMessages } from '@/lib/tavern/roundEnd'
import { agoText } from '@/lib/tavern/status'
import type { TavernFreeModel } from '@/components/tavern/TavernFreeShared'

export default function TavernFreeHeader({ model }: { model: TavernFreeModel }) {
  const {
    session, daily, showDaily, setShowDaily, ending, endRound, stopEndRound,
    setExportOpen, removeSession, streaming,
  } = model

  return (
    <header data-guide="page-header" className={`${PAGE_HEADER_BLOCK_CLASS} mb-3`}>
      <div className="flex flex-wrap items-center gap-2">
      <h1 className={`${PAGE_TITLE_CLASS} mr-1`}>自由对话</h1>

      <HelpPopover title="自由对话怎么用" width="24rem" size={14}>
这里的对话不绑小说项目：换一本书，角色卡与记忆照样在。

· 顶部几件：Ta最近几天（每日小结）、结束本轮对话（整理记忆、写日记、结算本场数值、检查要不要改设定，
  然后这一场归档为只读）、导出。
· 右侧常驻「本场状态」：好感 / 信任 / 精神 / 心情 / 地点 这些即时数值（可直接改，改完回车生效），以及在场由 AI 扮演的角色。
· 多角色同场时点头像可指定下一位接话；「在场调度」里能静音某个人、调健谈度，还能切换「全量同场（默认）」与「聚焦轮转（SWAP · 省词元）」上下文模式。
· 记忆按角色存、跨会话共享 —— 换一场对话不会失忆。但它只在点「结束本轮对话」时才整理，
  所以聊天过程中不会被整理任务卡住；整理好的记忆与日记在「角色卡片」页里看。
· 想给这一场一个具体处境，就在新建对话时选一份剧本（「故事剧本」里写，要先有故事）。
· 「聊天向风格提示」在「控制面板 → 七、自由对话控制」—— 它每轮都在、且离生成点最近，会盖过角色卡里写的「3 尺度」；两者打架时以它为准，想让密度回到角色卡就把它放宽。
<AIDataSourceNote feature="tavern-free" />
</HelpPopover>
      {session && <span className="max-w-[28rem] truncate text-12 text-ink-400" title={session.title}>{session.title}</span>}
      <div className="flex-1" />
      {session && (
        <>
          {!!daily?.log?.length && (
            <Button variant="secondary" size="md" onClick={() => setShowDaily(v => !v)}>
              {showDaily ? '收起这几天' : 'Ta最近几天'}
            </Button>
          )}
          {/* 🔴 3.0 · W2-5b（§13 F3）：「本场还有 N 轮未整理」。
              判据与收尾**同源**（`pendingMessages` = 水位线之后的消息），
              🔴 **纯派生**：每次渲染现算，不进任何 state（方案原话：该提示若常驻，
              其状态不能放组件 state）。只提示、不新增入口 —— 整理仍走「结束本轮对话」。
              🔴 规格：**刻意保留 `<span>` 而非 Button** —— 它不是可点入口，套 Button 会让作者
                 本能去点（与「整理只走结束本轮对话」相悖）。但盒子规格逐项对齐 size="md"
                 （h-9 / px-4 / text-13 / rounded-lg，与 SIZE.md 基线同源），否则并排时明显"塌一截"。
                 配色取 `toggle` 选中态令牌（amber/15 + amber/30），比右侧实心红 CTA 弱一档，不抢视线。 */}
          {!session.endedAt && (() => {
            const n = pendingMessages(session).length
            if (!n) return null
            return (
              <span
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg h-9 px-4 border border-amber/30 bg-amber/15 text-13 text-amber"
                title={`本场还有 ${n} 轮对话没进长期记忆 —— 点「结束本轮对话」才会整理（各角色记忆 / 日记 / 数值 / 设定建议）`}
              >
                未整理 {n} 轮
              </span>
            )
          })()}
          {/* 已归档：先说明状态再给唯一的补救入口 —— 顺序不能反，
              否则作者第一眼看到的是「新开一场」，会以为自己的对话没了。
              规格同上（对齐 size="md" 的盒高与字号），否则这一条会比旁边的按钮矮一截。 */}
          {session.endedAt ? (
            <span className="inline-flex shrink-0 items-center rounded-lg h-9 px-4 text-13 text-amber/80">
              本轮已于 {agoText(session.endedAt)}结束（只读）
            </span>
          ) : null}
          <Button
            variant={session.endedAt ? 'secondary' : 'danger'} size="md"
            disabled={ending || !!session.endedAt}
            title={session.endedAt
              ? '这一场已经整理归档了'
              : '整理这一场：更新各角色记忆、写本场日记、结算数值，并把对话归档为只读'}
            onClick={() => void endRound()}
          >
            {ending ? '收尾中…' : (session.endedAt ? '已结束' : '结束本轮对话')}
          </Button>
          {/* 🔴 收尾要好几分钟（逐角色总结 + 数值 + 设定审查），必须留一条退路。
              中止后不落任何数据，这一场仍是未结束状态，可以重来。 */}
          {ending && (
            <Button
              variant="secondary" size="md"
              onClick={stopEndRound}
              title="停止收尾：已产出的内容一律不落库，这一场仍是未结束状态"
            >
              中止
            </Button>
          )}
          <Button
            variant="secondary" size="md" disabled={streaming || session.messages.length === 0}
            onClick={() => setExportOpen(true)}
            title="把这场对话导出成 Markdown 或带样式的单文件 HTML。只含对话正文与场景信息，不含角色记忆与日记"
          >
            导出
          </Button>
          <Button variant="danger" size="md" onClick={() => void removeSession()}>删除对话</Button>
        </>
      )}
    </div>
      <p className={PAGE_DESCRIPTION_CLASS}>不绑项目的自由对话，角色卡与记忆跨会话共享。</p>
    </header>
  )
}
