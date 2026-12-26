/**
 * 酒馆模式 · 自由对话（tavern-free）
 *
 * 定位：**陪伴**。自建角色卡的长期对话 —— 记得住事、有时间流逝感、换场景可开新会话
 * （记忆按角色共享，不随会话走）。
 *
 * 【2026-09-14 第三轮改版：页面版式对齐「剧情推演」】
 *   · 页面上的**角色列表撤掉了** —— 选角色改由「＋ 新建对话」弹窗承担（位置槽位 + 搜索选角），
 *     左栏腾给**会话列表**，一屏能看到所有对话、点一下就切，不再挂在某个角色下面；
 *   · 因此会话列表是**全局的**（跨角色）：每条副行标出在场角色，否则分不清这是和谁聊的；
 *   · 「记忆 / 日常」依然是**角色级**的，所以打开会话时取**该会话第一个角色**作为主角色
 *     （`primary`）来读记忆、跑总结、推进日常 —— 多角色会话下这是唯一自洽的口径。
 *
 * 【无服务端带来的三个 UI 义务（方案 §11 明确要求，不能吞掉）】
 *   1. 总结「不即时」—— 只能回复后判阈值、或下次打开补算。界面必须显示
 *      「记忆更新于 X」，让作者知道记忆的时效边界。
 *   2. 会话超长后早期原文会从上下文消失 —— 原文仍在记录里可翻回，
 *      但预算条要显示占用，别让作者以为模型还记得。
 *   3. 记忆是**角色级**的：换会话不会重来，所以新建对话时要写清这一点。
 *
 * 遵守项目约定：弹窗用共享 Modal，按钮用 Button，禁 window.confirm（用 confirmDialog），
 * 提示用 showToast。
 *
 * 【3.8.4 · C5/F5 拆分】页头 / 对话区 / 右栏 / 弹窗各自成文件；
 * 本文件只保留布局与「无角色 / 未选会话」两种空态。
 */

import TavernEchoHints from '@/components/tavern/TavernEchoHints'
import { LoadingState } from '@/components/common/LoadingState'
import { useTavernFreeModel } from '@/components/tavern/useTavernFreeModel'
import TavernFreeSessionList from '@/components/tavern/TavernFreeSessionList'
import TavernFreeHeader from '@/components/tavern/TavernFreeHeader'
import TavernFreeChat from '@/components/tavern/TavernFreeChat'
import TavernFreeSidePanel from '@/components/tavern/TavernFreeSidePanel'
import TavernFreeDialogs from '@/components/tavern/TavernFreeDialogs'

export default function TavernFree() {
  // 状态与生命周期全在 model 里；子视图按职责各取所需。
  const model = useTavernFreeModel()
  const { loading, chars, session } = model

  if (loading) return <div className="page-enter"><LoadingState /></div>

  return (
    <div data-adaptive-conversation className="page-enter flex h-full flex-col overflow-hidden">
      {/* 顶部：只放「本场」的操作，导航（选/新建）都在左栏 */}
      <TavernFreeHeader model={model} />

      {/* 元指令速查：**必须留在 header 外面** —— 放进输入区的话，没有会话时那块不渲染，
          新用户就永远看不到「可以用「」指挥 Ta」这条。这里常驻可见。 */}
      <TavernEchoHints className="mt-3 shrink-0" />

      <div data-conversation-layout className="flex flex-1 min-h-0 gap-3 pt-3">
        {/* 左栏：会话列表（全局，跨角色 —— 页面不再有角色列表） */}
        <TavernFreeSessionList model={model} />

        {chars.length === 0 ? (
          <div className="flex flex-1 items-center justify-center rounded-lg border border-ink-700 bg-ink-850/60">
            <div className="text-center">
              <p className="text-13 text-ink-300">还没有角色可聊</p>
              <p className="mt-2 text-12 text-ink-500 leading-relaxed">
                先到「故事剧本」建一个<b className="text-ink-400">故事</b>（这个世界什么样），
                再到「角色卡片」建一张卡（它属于哪个故事）。
                <br />
                填好第 4 章「示例对话」，Ta 会立刻像那个人。建好后回到这里点「＋ 新建对话」。
              </p>
            </div>
          </div>
        ) : !session ? (
          <div className="flex flex-1 items-center justify-center rounded-lg border border-ink-700">
            <div className="text-center">
              <p className="text-13 text-ink-300">还没有选择对话</p>
              <p className="mt-2 text-12 text-ink-500 leading-relaxed">
                在列表中点一场继续，或「＋ 新建对话」开一场 —— 新建时要先选一个故事，
                再从这个故事的角色里挑人（可以单角色聊，也能让两三个角色同场）。
              </p>
            </div>
          </div>
        ) : (
          <>
            <TavernFreeChat model={model} />
            <TavernFreeSidePanel model={model} />
          </>
        )}
      </div>

      <TavernFreeDialogs model={model} />
    </div>
  )
}
