/**
 * 自由对话 · 对话区（3.8.4 · C5/F5 从 TavernFree 拆出）。
 *
 * 场次标题栏 / 在场调度入口 / 这几天的生活 / 消息流 / 回到底部 / 输入与发送。
 * 所有状态与动作来自 model（useTavernFreeModel），这里只负责渲染。
 */
import { ChevronDown, Clapperboard, Pencil, X } from 'lucide-react'
import { Z } from '@/lib/app/zLayer'
import { showToast } from '@/components/dialogs/dialogs'
import { Button } from '@/components/common/Button'
import Avatar from '@/components/common/Avatar'
import TavernMessageBody from '@/components/tavern/TavernMessageBody'
import TavernQuickBar from '@/components/tavern/TavernQuickBar'
import TavernDirectorNoteBar from '@/components/tavern/TavernDirectorNoteBar'
import { renderTavernMessage } from '@/components/tavern/TavernMessage'
import AutoTextarea from '@/components/common/AutoTextarea'
import { isOpeningMessage } from '@/lib/tavern/script'
import { agoText } from '@/lib/tavern/status'
import { STAGE_TEXT, type TavernFreeModel } from '@/components/tavern/TavernFreeShared'

export default function TavernFreeChat({ model }: { model: TavernFreeModel }) {
  const {
    session, aiCards, myProfile, saveEdited, toggleHidden, removeMsg, reroll, lastAiId,
    selectVariant, editingTitle, setEditingTitle, titleDraft, setTitleDraft, saveTitle,
    streaming, phase, streamText, updateAtBottom, scrollRef, atBottom, scrollToBottom,
    setSpeakNext, speakNext, setDirectorOpen, showDaily, daily, ending, endStage, greeting,
    setGreeting, postNotice, applyDirectorNote, quickActions, fillInput, assistBusy, choices, choicesBusy, clearChoices, input,
    inputRef, setInput, usedChars, setUsageOpen, send, stop, aiReady, aiReadyLabel, setSetupOpen,
  } = model

  if (!session) return null

  return (
    <div data-guide="free-chat" className="flex flex-1 min-w-0 flex-col rounded-lg border border-ink-700 overflow-hidden">
      <div className="px-3 py-2 border-b border-ink-700 bg-ink-850/40">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            {editingTitle ? (
              <input
                autoFocus
                value={titleDraft}
                placeholder="给这场对话起个名字"
                onChange={e => setTitleDraft(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void saveTitle() }
                  if (e.key === 'Escape') { e.preventDefault(); setEditingTitle(false) }
                }}
                onBlur={() => void saveTitle()}
                className="w-56 bg-ink-900 border border-amber/50 rounded px-2 py-0.5 text-12 text-ink-100 outline-none"
              />
            ) : (
              <button
                type="button"
                title="点击改名"
                data-touch-target="1"
                onClick={() => { setTitleDraft(session.title); setEditingTitle(true) }}
                className="group flex items-center gap-1.5 max-w-full text-left"
              >
                <span className="truncate text-12 text-ink-100">{session.title}</span>
                <Pencil className="w-3 h-3 shrink-0 text-ink-600 group-hover:text-amber" />
              </button>
            )}
            <div className="text-10 text-ink-500 flex flex-wrap items-center gap-2">
              {/* 场景与记忆新鲜度已收进下方「状态」一览（同一信息不写两处）；
                  这里只留它不显示的：心情（这是**当前页签角色**的心情）与整理进度。
                  心情来自**日常推进**（Ta 这几天过得怎么样），与右栏「本场数值」里的 mood 是两回事。
                  ⚠️ 注释必须写在 JSX 注释括号里：写在 JSX 子节点区的 `//` 不是注释，会被当字面文本直接渲染出来。 */}
              {daily?.mood && <span className="text-amber/80">这几天的心情：{daily.mood}</span>}
              {ending && (
                <span className="text-amber">
                  {endStage ? STAGE_TEXT[endStage.stage] : '收尾中…'}
                  {endStage && endStage.total > 1 ? `（${endStage.cur}/${endStage.total}）` : ''}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* 多角色：在场者一览，点头像 = 指定下一位接话（§7.3）。
            只列 **AI 演的**角色 —— 用户扮演的那个不是 AI 的位子，指定他接话没有意义。
            归档只读时整块收掉：指定下一位 / 改静音与健谈度都是"为了接着聊"的准备动作。 */}
        {aiCards.length > 1 && !session.endedAt && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="text-10 text-ink-500 shrink-0">在场（点头像指定下一位）</span>
            {aiCards.map(c => (
              <button
                key={c.id}
                type="button"
                onClick={() => {
                  setSpeakNext(speakNext === c.id ? '' : c.id)
                  showToast(speakNext === c.id ? '已取消指定' : `下一位由 ${c.name} 接话`, 'info')
                }}
                className={`flex items-center gap-1 rounded-full pl-0.5 pr-2 py-0.5 border ${speakNext === c.id ? 'border-amber/50 bg-amber/15' : 'border-ink-700 hover:bg-ink-800/60'}`}
              >
                <Avatar src={c.avatar} name={c.name} size={20} />
                <span className="text-11 text-ink-200">{c.name}</span>
              </button>
            ))}
            <Button variant="secondary" size="xs"
              onClick={() => setDirectorOpen(true)}
              title="静音（在场但不发言）与健谈度" className="shrink-0"
            >
              在场调度
            </Button>
          </div>
        )}

        {/* Ta这几天的生活（时间差推进出来的） */}
        {showDaily && !!daily?.log?.length && (
          <div className="mt-2 rounded-md border border-ink-700 bg-ink-900/50 px-3 py-2">
            <p className="text-10 text-ink-500 mb-1">
              这几天的生活（你没来时Ta自己过的 —— 界面不打开就不会推进）
            </p>
            <ul className="space-y-0.5">
              {daily.log.map((l, i) => (
                <li key={i} className="text-11 text-ink-300 leading-relaxed">
                  <span className="text-ink-500">{l.date}</span> {l.text}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* 🚫 2026-09-16：原「对话上方那条角色状态一览」已挪进右栏 ——
          它横在对话上方会白吃掉一截高度，而右栏本来就有地方摆（与「本场状态」两页切换）。
          老大原话：「放到一起，能够进行页面切换」。见右栏 `<aside>` 的 statusTab。 */}

      <div className="relative flex-1 min-h-0">
      <div ref={scrollRef} onScroll={updateAtBottom} className="absolute inset-0 overflow-y-auto p-4 space-y-4">
        {/* 很久没来时Ta留着的一句话（§7.5）：不弹通知，就放在对话里等Ta看见 */}
        {greeting && (
          <div className="rounded-lg border border-amber/30 bg-amber/8 px-3 py-2">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-10 text-amber/80 mb-1">你很久没来了，Ta留下句话：</p>
                {renderTavernMessage(greeting)}
              </div>
              <Button variant="secondary" size="xs" onClick={() => setGreeting('')} className="shrink-0">
                收起
              </Button>
            </div>
          </div>
        )}
        {session.messages.length === 0 && (
          <div className="text-center text-12 text-ink-500 py-10">
            还没有对话。在下面说第一句话，Ta就会应你。
          </div>
        )}
        {session.messages.map((m, i) => {
          const who = m.speakerId ? aiCards.find(c => c.id === m.speakerId) : undefined
          // 头像规则：多角色同场必须挂（否则分不清谁在说）；单角色只有**设过头像**才挂
          // （没设时挂一个名字首字的圆点，在单人对话里纯属视觉噪音）
          const showWho = aiCards.length > 1 || !!who?.avatar
          /**
           * 开场白：独立的「场景引入」形态 —— 它不是任何人说的一句话，所以不占某一侧、
           * 不挂头像、不画气泡，整块居中（与左右两种对话形成第三种视觉语言）。
           *
           * 🔴 它仍是 `role: 'user'`（模型靠它接戏，理由见 script.ts 的 openingToMessage），
           *    只是**界面不再那么显示**。
           * 🔴 工具条**只给「编辑」**：不传 onToggleHidden / onDelete —— 
           *    「隐藏」会让它不进上下文（模型读不到开场白就不知道戏从哪儿接），
           *    「删除」会拆掉这场戏的起点。两者对开场白都不合适。
           */
          if (isOpeningMessage(m, i, session.script)) {
            return (
              <div key={m.id} className="mx-auto w-full max-w-[92%]">
                <div className="rounded-lg border border-ink-700 yfe-surface-3 px-3.5 py-2.5">
                  <div className="mb-1 flex items-center gap-1.5">
                    <Clapperboard size={11} className="text-amber/70" />
                    <span className="text-10 text-amber/80">开场</span>
                  </div>
                  <TavernMessageBody
                    content={m.content} hidden={m.hidden} edited={m.edited}
                    ops={{
                      canReroll: false,
                      busy: streaming,
                      locked: !!session.endedAt,
                      onSaveEdit: t => saveEdited(m.id, t),
                    }}
                  />
                </div>
              </div>
            )
          }
          return (
            <div key={m.id} className={`flex gap-2 ${m.role === 'user' ? 'justify-end' : ''}`}>
              {m.role !== 'user' && showWho && (
                <Avatar src={who?.avatar} name={who?.name ?? '?'} size={24} className="mt-0.5" />
              )}
              {/* 两侧都不带外框（老大 2026-09-15 定）：用户那侧靠右对齐 + 头像区分，
                  加气泡框反而把同一段对话切成了两种视觉语言。 */}
              <div className={m.role === 'user'
                ? 'max-w-[80%] space-y-1'
                : 'max-w-[85%] space-y-1'}>
                {m.role !== 'user' && showWho && who && (
                  <div className="text-10 text-amber/80">{who.name}</div>
                )}
                <TavernMessageBody
                  content={m.content} hidden={m.hidden} edited={m.edited}
                  ops={{
                    canReroll: m.id === lastAiId && !streaming,
                    busy: streaming,
                    // 归档只读：工具条整条不渲染（reroll / 编辑 / 隐藏 / 删除都不该有）
                    locked: !!session.endedAt,
                    onReroll: () => void reroll(),
                    onSaveEdit: t => saveEdited(m.id, t),
                    onToggleHidden: () => toggleHidden(m.id),
                    onDelete: () => void removeMsg(m.id),
                    // T3 多候选：关掉开关时 variants 恒为 undefined ⇒ count=1 ⇒ 不渲染翻页
                    variantIdx: m.variantIdx,
                    variantCount: m.variants?.length,
                    onSelectVariant: idx => selectVariant(m.id, idx),
                  }}
                />
              </div>
              {/* 你自己那侧：只有「我的档案」设过头像才挂 —— 没设就别占地方 */}
              {m.role === 'user' && !!myProfile.avatar && (
                <Avatar src={myProfile.avatar} name={myProfile.name || '我'} size={24} className="mt-0.5" />
              )}
            </div>
          )
        })}
        {streaming && (
          <div className="max-w-[85%] space-y-1">
            {streamText ? renderTavernMessage(streamText) : (
              <div className="text-12 text-ink-500">{phase || '正在想…'}</div>
            )}
          </div>
        )}
      </div>
      {!atBottom && (
        <button
          type="button"
          onClick={() => scrollToBottom()}
          title="回到底部（看历史时一键回到最新消息）"
          className="absolute bottom-3 right-3 flex items-center gap-1 rounded-full border border-ink-600 bg-ink-800/90 px-3 py-1.5 text-11 text-ink-100 shadow-lg backdrop-blur hover:bg-ink-700" style={{ zIndex: Z.pageHandle }}
        >
          <ChevronDown className="h-3.5 w-3.5" /> 回到底部
        </button>
      )}
      </div>

      <div data-guide="free-composer" className="border-t border-ink-700 p-3">
        {session.endedAt ? (
          /* 归档后收掉整个输入区 —— 留着可打字的框，作者一定会去敲，
             敲完发现发不出去（send 里有守卫），只会以为软件坏了。 */
          <div className="rounded-lg border border-amber/30 bg-amber/8 px-3 py-3">
            <p className="text-12 text-ink-200">
              本轮已于 {agoText(session.endedAt)}结束 —— 这一场是只读归档了，记忆、日记与本场数值都已整理好。
            </p>
            <p className="mt-1 text-11 text-ink-500 leading-relaxed">
              想接着往下演就新开一场：记忆与日记是跨会话共享的，Ta 不会失忆。
            </p>
            <div className="mt-2 flex gap-2">
              <Button variant="primary" size="sm" onClick={() => setSetupOpen(true)}>新开一场</Button>
            </div>
          </div>
        ) : (
        <>
        <TavernDirectorNoteBar
          note={session.directorNote}
          postApplied={postNotice.applied}
          postErrors={postNotice.errors}
          disabled={streaming}
          onSave={n => void applyDirectorNote(n)}
          onClear={() => void applyDirectorNote(null)}
        />
        <TavernQuickBar actions={quickActions} disabled={streaming || assistBusy || choicesBusy} onFill={fillInput} className="mb-2" />
        {choices.length > 0 && (
          <div className="mb-2 flex flex-wrap items-center gap-1.5 rounded-md border border-ink-700 bg-ink-900/60 p-2">
            <span className="text-10 text-ink-500 shrink-0">可选方向（点按填入）：</span>
            {choices.map((c, idx) => (
              <Button
                key={idx}
                variant="secondary"
                size="xs"
                onClick={() => { fillInput(c); clearChoices() }}
                className="text-left whitespace-normal h-auto py-1"
              >
                {c}
              </Button>
            ))}
            <Button variant="bare" iconOnly size="xs" onClick={clearChoices} aria-label="收起方向建议" className="ml-auto text-ink-500 hover:text-ink-200">
              <X size={12} />
            </Button>
          </div>
        )}
        {/* 自动延展：默认 3 行，写长了自己长高，超过 200px 才内部滚动 */}
        {/* 按键：Enter 发送、Shift+Enter 换行（与「对话引导」一致）。
            🔴 必须挡 isComposing —— 中文输入法里 Enter 是**选字确认键**，
            不挡的话字打到一半就被当成发送，换成 Enter 发送后这是必踩的坑。 */}
        {/* 🔴 **不再 `disabled={streaming}`**（反馈 #13 的根因）：
            旧写法在生成期间把整个 textarea 禁掉，浏览器会**主动把焦点移走**，
            生成结束后也没人还回来 —— 表现就是「每轮都要再点一次输入框」。
            现在生成期照常可打字（先把下一句备好），发送按钮那侧仍会变成「停止」。 */}
        <AutoTextarea
          className="bg-ink-900 border border-ink-700 rounded-md px-3 py-2 text-ink-100 outline-none focus:border-amber/50"
          textClass="text-13"
          minRows={3}
          maxHeight={200}
          placeholder={streaming || assistBusy
            ? (streaming ? 'Ta 还在说 —— 你可以先把下一句打在这儿' : '正在为你生成 —— 结果会填到这儿')
            : '说点什么…（Enter 发送，Shift+Enter 换行）'}
          value={input}
          inputRef={inputRef}
          onChange={setInput}
          onKeyDown={e => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
            e.preventDefault()
            void send()
          }}
        />
        <div className="mt-2 flex items-center justify-between">
          <span className="text-11 text-ink-500">
            本会话 {usedChars} 字
            <button
              type="button"
              onClick={() => setUsageOpen(true)}
              className="ml-2 text-amber/80 hover:text-amber underline decoration-dotted"
              title="按真实组装量一遍：角色卡 / 背景设定 / 记忆各占多少，留给对话历史多少"
            >
              用量明细
            </button>
          </span>
          <div className="flex gap-2">
            {streaming || assistBusy
              ? <Button variant="secondary" size="md" onClick={stop}>停止</Button>
              /* 🔴 2026-09-22 六维审计 F1：未配模型时**直接禁用并说明原因**，
                 而不是让作者点下去才看到 toast（send 里也有一道兜底提示）。 */
              : <Button variant="primary" size="md"
                  disabled={!input.trim() || !aiReady}
                  title={!aiReady
                    ? '还没配置可用的模型 —— 请先到「模型设置」里配好'
                    : (aiReadyLabel ? `发送（当前模型：${aiReadyLabel}）` : '发送')}
                  onClick={() => void send()}>发送</Button>}
          </div>
        </div>
        </>
        )}
      </div>
    </div>
  )
}
