/**
 * 制度四页签（政治 / 经济 / 信仰 / 司法）的「**并列结构**」面板（2.7.2 · 主人定案）
 *
 * ## 与 WorldSetSheet 的关系
 * 两者**共用同一套存储与机制**（`cardRecords` 的 `<tabId>-sub` + `worldSubActive::<tabId>` 活跃态
 * + 每条一份草稿箱），差别只有一处，但那一处是本质的：
 *
 * | | WorldSetSheet（母子） | 本组件（并列） |
 * |---|---|---|
 * | 左列第一行 | 「全书统一（母级）」——图钉死、不可删、永远发 AI | **没有这一行** |
 * | 条目身份 | 母级的子级 | **平铺的一条**，彼此无隶属 |
 * | 母级 formData | 读写 `db.getFormData(tabId)` | **完全不碰**（本结构没有母级） |
 * | 「新增」按钮 | 新增子世界 / 新增子体系 | **「新增」**（条目不再从属于什么） |
 * | AI 段标题 | `〖全书统一〗` ＋ `〖子世界（活跃 x/y）〗` | 只有 `〖政权（活跃 x/y）〗`（无「全书统一」层） |
 *
 * 🔴 **为什么单独建组件而不是给 WorldSetSheet 加个 prop**：
 *   母级那一层渗透在**读取、保存、切层、卸载落库、右列头部、AI 段拼接**六处，
 *   塞布尔开关会得到一个到处 `if (hasMain)` 的组件 —— 比复制一份更难读也更容易漏。
 *   机制共用（存储 / 活跃态 / 草稿箱 / 数值锁定都已参数化），复制的只有**界面骨架**。
 *
 * ## 保留的能力（主人明确要求）
 * · **活跃开关**：每条一个圆点，「活跃 / 已完结」控制是否发给 AI（并列下同样有用 ——
 *   「已完结的政权不再发 AI」这条能力不因扁平化而消失）。
 * · **草稿箱**：每条一份，切条 / 卸载前自动落库。
 * · **数值字段锁定**：power 页的数值锁定逻辑对本结构无意义（制度页本就无 numeric 字段），故不接。
 * · **AI 补全 / AI 数据源说明**：都在，照挂。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, Globe2, Layers, Pencil, Plus, Save, Sparkles, Trash2 } from 'lucide-react'
import type { CardRecord, TabDef } from '@/lib/types'
import * as db from '@/lib/db'
import { uid } from '@/lib/app/id'
import { activeKeyOf, FREE_DRAFT_KEY, splitActive, subTabIdOf } from '@/lib/world/worldSets'
import { addButtonLabel, modulesFor, subItemLabel, getActivePack, type GenrePack } from '@/lib/schemaTemplates/index'
import SettingDraftBox from '@/components/common/SettingDraftBox'
import HelpPopover from '@/components/common/HelpPopover'
import { Z } from '@/lib/app/zLayer'
import { PAGE_DESCRIPTION_CLASS, PAGE_HEADER_STICKY_CLASS, PAGE_TITLE_CLASS, pageSummary } from '@/components/common/PageHeader'
import PromptModal from '@/components/dialogs/PromptModal'
import SchemaFieldGrid from '@/components/common/SchemaFieldGrid'
import { AiOriginSummaryPill, confirmClearAiOrigin, useAiOriginGuard } from '@/components/common/AiOriginBadge'
import { clearAiField, clearAllAiOrigin, countAiFields, hasAiField, mergeAiValuesWithOrigin } from '@/lib/ai/aiOrigin'
import type { AiModeTag } from '@/lib/types'
import FieldAliasButton, { moduleAliasTargets } from '@/components/sheets/FieldAliasButton'
import ModuleFieldManagerButton from '@/components/sheets/ModuleFieldManager'
import { supportsModuleCustomFields, useModuleCustomFields } from '@/lib/forms/customFields'
import { buildSiblingContext } from '@/lib/creative/interview'
import AITemplateFill from '@/components/ai/AITemplateFill'
import AIDataSourceNote from '@/components/ai/AIDataSourceNote'
import { LoadingState } from '@/components/common/LoadingState'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { Button } from '@/components/common/Button'
import { useFrozenDetailScroll } from '@/components/common/useFrozenDetailScroll'
import { useAgentWorldSetSync } from '@/components/sheets/useAgentWorldSetSync'
import { cardLeaseKey, registerFormEditor, waitForAgentForm } from '@/lib/agentHost/formLease'
import { captureStorageWriteOwner } from '@/lib/storage/writeOwner'
import { useWritingReady } from '@/lib/agentHost/useWritingReady'
import { useSaveHotkey } from '@/lib/app/useSaveHotkey'
import type { TemplateField } from '@/lib/ai'

/**
 * 新建时的输入框举例 + 气泡里的举例句，按题材变化（模块级常量，避免每次渲染重建）。
 */
const EXAMPLES_BY_PACK: Partial<Record<GenrePack, Record<string, [string, string]>>> = {
  //  [输入框举例, 气泡举例句]
  东方修真: {
    politics: ['大燕 / 魏 / 蜀', '比如建「魏」「蜀」「吴」，各自写自己的权力结构。'],
    economy: ['江南商会 / 北境盐业', '比如建「江南商会」「北境盐业」，各自写自己的生意与盘子。'],
    belief: ['正一教 / 影宗', '比如建「正一教」「影宗」，各自写自己的教义与组织。'],
    justice: ['大魏律 / 宗族法', '比如建「大魏律」「某宗族法」，各自写自己那套规矩。'],
  },
  历史古代: {
    politics: ['大燕 / 魏 / 蜀', '比如建「魏」「蜀」「吴」，各自写自己的权力结构。'],
    economy: ['江南商会 / 北境盐业', '比如建「江南商会」「北境盐业」，各自写自己的生意与盘子。'],
    belief: ['正一教 / 影宗', '比如建「正一教」「影宗」，各自写自己的教义与组织。'],
    justice: ['大魏律 / 宗族法', '比如建「大魏律」「某宗族法」，各自写自己那套规矩。'],
  },
  西方奇幻: {
    politics: ['王国 / 自由城邦 / 部落', '比如建「维瑟王国」「灰港城邦」，各自写自己的权力结构。'],
    economy: ['王室商队 / 灰港商会', '比如建「王室商队」「灰港商会」，各自写自己的买卖与盘子。'],
    belief: ['光明教会 / 德鲁伊团', '比如建「光明教会」「德鲁伊团」，各自写自己的教义与组织。'],
    justice: ['王国法 / 教区法', '比如建「王国法」「教区法」，各自写自己那套规矩。'],
  },
  武侠江湖: {
    politics: ['朝廷 / 江湖门派 / 帮会', '比如建「朝廷」「华山派」「漕帮」，各自写自己的权力结构。'],
    economy: ['漕帮 / 药商行会', '比如建「漕帮」「药商行会」，各自写自己的买卖与盘子。'],
    belief: ['道门 / 佛宗 / 民间神祇', '比如建「道门」「佛宗」，各自写自己的教义与组织。'],
    justice: ['大明律 / 武林规矩', '比如建「大明律」「武林规矩」，各自写自己那套规矩。'],
  },
  都市现实: {
    politics: ['市议会 / 巨头财阀 / 選委会', '比如建「市议会」「瑞康财阀」，各自写自己的权力结构。'],
    economy: ['瑞康集团 / 城南小商户', '比如建「瑞康集团」「城南小商户」，各自写自己的买卖与盘子。'],
    belief: ['主流教会 / 民间信仰 / 无神论社群', '比如建「第一教会」「数据教派」，各自写自己的教义与组织。'],
    justice: ['联邦法 / 公司合规条例', '比如建「联邦法」「平台条例」，各自写自己那套规矩。'],
  },
  都市异能: {
    politics: ['异能管理局 / 三大财阀', '比如建「异能管理局」「曜石财阀」，各自写自己的权力结构。'],
    economy: ['曜石集团 / 地下钱庄', '比如建「曜石集团」「地下钱庄」，各自写自己的买卖与盘子。'],
    belief: ['异能协会 / 民间祟神', '比如建「异能协会」「祟神教」，各自写自己的教义与组织。'],
    justice: ['异能特法 / 普通人刑法', '比如建「异能特法」「刑法典」，各自写自己那套规矩。'],
  },
  科幻末世: {
    politics: ['联交所 / 巨型企业城邦 / 军事管制区', '比如建「联交所」「方舟城邦」，各自写自己的权力结构。'],
    economy: ['回收站经济 / 合成食品配给', '比如建「回收站联盟」「合成食品厂」，各自写自己的供给与盘子。'],
    belief: ['数据教 / 机械弥赛亚会', '比如建「数据教」「弥赛亚会」，各自写自己的教义与组织。'],
    justice: ['联统法 / 殖民法 / 企业自治法', '比如建「联统法」「方舟法」，各自写自己那套规矩。'],
  },
  悬疑灵异: {
    politics: ['市局 / 家族 / 隐秘组织', '比如建「市局」「陈家」「观澜会」，各自写自己的权力结构。'],
    economy: ['旧货行 / 典当 / 地方小吃', '比如建「荣昌旧货行」「巷口小吃」，各自写自己的买卖与盘子。'],
    belief: ['城隍庙 / 西方教会 / 无形契', '比如建「城隍庙」「圣心堂」，各自写自己的教义与组织。'],
    justice: ['刑法 / 宗族家规 / 镇规', '比如建「刑法」「陈家家规」，各自写自己那套规矩。'],
  },
  游戏竞技: {
    politics: ['俱乐部联盟 / 赛事委员会', '比如建「联赛委员会」「电竞俱乐部联盟」，各自写自己的权力结构。'],
    economy: ['赞助商 / 转会市场 / 直播平台', '比如建「星火赞助」「转会市场」，各自写自己的盘子。'],
    belief: ['粉丝社群 / 战队文化 / 竞技信仰', '比如建「粉丝社群」「老战队传统」，各自写自己的教义与组织。'],
    justice: ['赛事规则 / 仲裁条例', '比如建「联赛规则」「仲裁条例」，各自写自己那套规矩。'],
  },
  女频言情: {
    politics: ['家族 / 公司 / 豪门', '比如建「林家」「盛宏集团」，各自写自己的权力结构。'],
    economy: ['家族生意 / 独立小店', '比如建「林家生意」「自己的小店」，各自写自己的买卖与盘子。'],
    belief: ['家风 / 传统 / 个人信念', '比如建「林家家风」「独立信仰」，各自写自己的教义与组织。'],
    justice: ['家规 / 公司制度 / 法律', '比如建「林家家规」「集团制度」，各自写自己那套规矩。'],
  },
}

const GENERIC_EXAMPLE: Record<string, [string, string]> = {
  politics: ['第一个政权 / 邦国', '比如建「第一个政权」「另一个邦国」，各自写自己的权力结构。'],
  economy: ['第一个地区 / 行业', '比如建「第一个地区」「另一个行业」，各自写自己的经济运转。'],
  belief: ['第一个教派 / 神系', '比如建「第一个教派」「另一个神系」，各自写自己的信仰体系。'],
  justice: ['第一套律法 / 地区', '比如建「第一套律法」「另一个地区」，各自写自己那套规矩。'],
}

export default function ParallelSetSheet({ tab }: { tab: TabDef }) {
  const pidRef = useRef(db.getCurrentProjectId())
  const [storageOwner] = useState(() => captureStorageWriteOwner(pidRef.current))
  const [subs, setSubs] = useState<CardRecord[]>([])
  useAgentWorldSetSync(tab.id, setSubs)
  const [activeIds, setActiveIds] = useState<string[]>([])
  /** 当前选中的条目 id（空串 = 还没选，界面给一个引导态） */
  const [sel, setSel] = useState('')
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [loading, setLoading] = useState(true)
  const [naming, setNaming] = useState<'new' | 'rename' | ''>('')
  const [showFill, setShowFill] = useState(false)
  // 3.8.1：AI 整理（把这一条的设定草稿箱整理进上方未填字段；与世界设定页签同口径）
  const [showOrganize, setShowOrganize] = useState(false)
  // 🔴 2.7.2：题材改在**新建项目**时选，页签内不再提供切换 ⇒ 不需要 setState，
  //    `getActivePack()` 读一次即可（App 打开项目时会按 `Project.genre` 设好全局值）。
  const pack = getActivePack()
  // 🔴 useAIReady() 返回的是 `{ ready, label }` **对象**，不是布尔 ——
  //    写成 `const aiReady = useAIReady()` 会让 `disabled={!aiReady}` 恒为 false（对象恒真值），
  //    没配模型也能点开弹窗、走进内部才炸。全仓 27 处调用点都是解构写法，别写回。
  const { ready: writingReady, blockedHint } = useWritingReady()

  /** 条目总称（政治页→「政权」、经济→「行业」…）—— 用于列表标题、AI 段标题、帮助文案 */
  const subLabel = subItemLabel(tab.id, pack)
  const addLabel = addButtonLabel(tab.id)
  const [phName, phSentence] =
    EXAMPLES_BY_PACK[pack]?.[tab.id] ?? GENERIC_EXAMPLE[tab.id] ?? ['', '']
  /** 新建时的输入框举例（按题材 + 页签给，避免笼统的「名称」或错题材的例子） */
  const namePlaceholder = phName ? `例：${phName}` : ''
  /** 问号气泡里的举例句（同样按题材走） */
  const itemExample = phSentence

  // 包一层 useMemo：模块随题材包变，依赖 [tab.id, pack]（不是 `tab.modules` —— 那是个 getter，每次读都是活值）
  // 🔴 `?? []` 兜底：`modulesFor` 返回 `FormModule[] | undefined`（页面下方另有「没有可填字段」的空态）
  const modules = useMemo(() => modulesFor(tab.id, pack) ?? [], [tab.id, pack])
  const canCustomFields = supportsModuleCustomFields(tab)
  const customState = useModuleCustomFields(tab, canCustomFields)
  /** AI 补全用的字段模板（key = `模块::字段`，与表单落库的键同名） */
  const templates = useMemo<TemplateField[]>(
    () => modules.flatMap(m => m.fields.map(f => ({
      key: `${m.name}::${f.name}`,
      label: f.name,
      desc: f.desc,
      example: f.example,
    }))),
    [modules],
  )

  const load = useCallback(async () => {
    await waitForAgentForm(pidRef.current, cardLeaseKey(subTabIdOf(tab.id)))
    if (!storageOwner.current()) return
    const [s, a] = await Promise.all([
      db.getCardRecordsFor(pidRef.current, subTabIdOf(tab.id)),
      db.getSettingFor<string[]>(pidRef.current, activeKeyOf(tab.id), []),
    ])
    if (!storageOwner.current()) return
    setSubs(s)
    setActiveIds(Array.isArray(a) ? a.filter(id => typeof id === 'string') : [])
    // 4.1.2 (G-03)：有条目且未选过时默认选中第 1 条，避免首屏大面积空白
    setSel(prev => {
      if (prev && s.some(x => x.id === prev)) return prev
      const first = s[0]
      if (first) {
        setDraft({ ...(first.data ?? {}) })
        setDirty(false)
        return first.id
      }
      setDraft({})
      setDirty(false)
      return ''
    })
    setLoading(false)
  }, [tab.id, storageOwner])
  useEffect(() => { void load() }, [load])

  /**
   * 🔴 离开页签时把未保存的草稿落库（与 WorldSetSheet / FormSheet 同一范式）。
   * 这里比母子版更必要 —— 制度页签动辄三四条，作者填一条、切页签是常态。
   */
  const dirtyRef = useRef(dirty)
  const draftRef = useRef(draft)
  const selRef = useRef(sel)
  /** 右栏冻结（3.3.1 回归修复）：切子项时右栏停在原处，不跳回顶部 */
  const detailScrollRef = useRef<HTMLDivElement>(null)
  useFrozenDetailScroll(detailScrollRef, sel)
  const subsRef = useRef(subs)
  useEffect(() => { dirtyRef.current = dirty }, [dirty])
  useEffect(() => { draftRef.current = draft }, [draft])
  useEffect(() => { selRef.current = sel }, [sel])
  useEffect(() => { subsRef.current = subs }, [subs])
  useLayoutEffect(() => {
    setLoading(true)
    const owner = storageOwner
    const pid = pidRef.current
    const unregister = registerFormEditor(pid, cardLeaseKey(subTabIdOf(tab.id)))
    return () => {
      if (dirtyRef.current && owner.current()) {
        const sub = subsRef.current.find(item => item.id === selRef.current)
        if (sub) void db.saveSubSetFor(pid, tab.id, { ...sub, data: draftRef.current })
          .catch(() => showToast('离开前保存设定失败，请回到原页面核对草稿', 'error'))
      }
      unregister()
    }
  }, [tab.id, storageOwner])

  const selSub = useMemo(() => subs.find(s => s.id === sel), [subs, sel])
  /** 其它活跃条目的已填摘要（2026-10-03）—— 补全当前这条时可勾选带进对话上下文 */
  const siblingCtx = useMemo(
    () => buildSiblingContext(
      subs.filter(s => s.id !== sel && activeIds.includes(s.id)).map(s => ({ name: s.name, data: s.data })),
      { itemLabel: '制度' },
    ),
    [subs, activeIds, sel],
  )
  // 活跃列表里可能残留已删除条目的 id（跨设备删除）⇒ 一律经 splitActive 过滤后再用
  const { active } = useMemo(() => splitActive(subs, activeIds), [subs, activeIds])

  /** 把当前条目的草稿落库（切条 / 点保存 / 卸载前都走它；返回是否成功以拦截切走丢稿） */
  const flush = useCallback(async (silent = false): Promise<boolean> => {
    if (!dirty || !selSub) return true
    setSaving(true)
    try {
      await db.saveSubSet(tab.id, { ...selSub, data: draft })
      setSubs(prev => prev.map(s => (s.id === sel ? { ...s, data: draft } : s)))
      setDirty(false)
      if (!silent) { setSaved(true); setTimeout(() => setSaved(false), 1500) }
      return true
    } catch {
      showToast('保存失败，请重试', 'error')
      return false
    } finally {
      setSaving(false)
    }
  }, [dirty, selSub, sel, draft, tab.id])

  // 🔴 Ctrl/Cmd+S 保存当前条目（2.7.3 补：与 WorldSetSheet 同一批漏挂）
  useSaveHotkey(() => void flush(), dirty)

  const originGuard = useAiOriginGuard()
  const fieldLabelOf = (key: string) => templates.find(t => t.key === key)?.label || key.replace(/^.*::/, '')

  const applyAiValues = (values: Record<string, string>, mode: AiModeTag = 'api') => {
    const merged = mergeAiValuesWithOrigin(draftRef.current, values, mode)
    if (!merged.keys.length) return
    const scope = sel || 'sub'
    for (const k of merged.keys) originGuard.resetSessionKey(`parallelset:${tab.id}:${scope}:${k}`)
    draftRef.current = merged.data
    setDraft(merged.data)
    setDirty(true)
  }

  const setField = (key: string, value: string) => {
    const prev = draftRef.current
    if (prev[key] === value) return
    const origin = hasAiField(prev, key)
    if (origin) {
      originGuard.schedulePrompt({
        sessionKey: `parallelset:${tab.id}:${sel || 'sub'}:${key}`,
        fieldLabel: fieldLabelOf(key),
        mode: origin,
        onConfirmRemove: () => {
          const cleaned = clearAiField(draftRef.current, key)
          draftRef.current = cleaned
          setDraft(cleaned)
          setDirty(true)
        },
      })
    }
    setDraft(curr => ({ ...curr, [key]: value }))
    setDirty(true)
  }

  const selectSub = async (id: string): Promise<boolean> => {
    if (id === sel) return true
    if (!(await flush(true))) return false  // 🔴 保存失败不得切走或覆写草稿，否则刚改的字会静默丢失
    setSel(id)
    setDraft(subs.find(s => s.id === id)?.data ?? {})
    setDirty(false)
    return true
  }

  /** 新建一条（并列结构：没有母级，创建后即选中并可编辑） */
  const addSub = async (name: string) => {
    const n = name.trim()
    if (!n) return
    if (!(await flush(true))) return
    const rec: CardRecord = { id: uid(), projectId: '', tabId: '', name: n, data: {}, order: subs.length } as CardRecord
    try {
      await db.saveSubSet(tab.id, rec)
      await db.setSubActive(tab.id, rec.id, true)   // 新建即活跃
    } catch (e) {
      showToast(`新增失败：${e instanceof Error ? e.message : String(e)}`, 'error', 8000)
      return
    }
    setSubs(prev => [...prev, rec])
    setActiveIds(await db.getActiveSubIds(tab.id))
    setSel(rec.id)
    setDraft({})
    setDirty(false)
    showToast(`已新增「${n}」（已设为活跃，会一起发给 AI）`, 'success')
  }

  const renameSub = async (name: string) => {
    const n = name.trim()
    if (!n || !selSub) return
    try {
      await db.saveSubSet(tab.id, { ...selSub, name: n })
      setSubs(prev => prev.map(s => (s.id === selSub.id ? { ...s, name: n } : s)))
      showToast(`已改名为「${n}」`, 'success')
    } catch (e) {
      showToast(`改名失败：${e instanceof Error ? e.message : String(e)}`, 'error', 8000)
    }
  }

  /**
   * 删除一条。@param targetId 要删的条目 id —— 行内按钮必须传进来，
   *   否则会删掉「当前选中项」而不是用户点的那一行（点 A 删 B，且不可撤销）。
   */
  const delSub = async (targetId?: string) => {
    const id = targetId ?? sel
    const target = subs.find(s => s.id === id)
    if (!target) return
    const ok = await confirmDialog({
      title: `删除「${target.name}」`,
      message: [
        `删掉之后这一条的设定内容也会一起没了，且无法撤销。`,
        `（如果只是想让它不再发给 AI，把它标成「已完结」就够了 —— 内容还留着。）`,
      ].join('\n'),
      danger: true,
    })
    if (!ok) return
    // 只在删的是当前选中项时才 flush（它的草稿即将随这条一起消失）
    if (id === sel) await flush(true)
    try {
      await db.deleteSubSet(tab.id, id)
    } catch (e) {
      // 🔴 删除不可撤销，失败必须让作者知道 —— 静默 escape 会让他以为删掉了（内容其实还在）
      showToast(`删除失败：${e instanceof Error ? e.message : String(e)}`, 'error', 8000)
      return
    }
    const rest = await db.getSubSets(tab.id)
    setSubs(rest)
    setActiveIds(await db.getActiveSubIds(tab.id))
    const nextSel = id === sel ? (rest[0]?.id ?? '') : sel
    setSel(nextSel)
    setDraft(rest.find(s => s.id === nextSel)?.data ?? {})
    setDirty(false)
    showToast(`已删除「${target.name}」`, 'success')
  }

  const toggleActive = async (id: string, on: boolean) => {
    try {
      await db.setSubActive(tab.id, id, on)
      setActiveIds(await db.getActiveSubIds(tab.id))
    } catch (e) {
      showToast(`更新启用状态失败：${e instanceof Error ? e.message : String(e)}`, 'error', 8000)
    }
  }

  /**
   * 「从《世界设定》新建」（2.7.2 · 由原「同步子项清单」改名并改语义）。
   *
   * 🔴 改名理由：原按钮做的是**双向对齐**（名称/顺序/活跃态都跟着基准走），
   *   而那套语义依赖「母级 + 子项」的层级感。改成并列后，页签之间的层级关系没了，
   *   「对齐」变成一个容易误伤的批量操作（会把作者手动排的顺序改回去）。
   *   现在的定位更清晰：**只补缺**（把《世界设定》里有的条目在这里建出空壳，内容各填各的），
   *   绝不改动已存在的条目，也不覆盖活跃态。
   */
  const createFromWorldbase = async () => {
    try {
      const base = await db.getSubSets('worldbase').catch(() => [] as CardRecord[])
      if (!base.length) {
        showToast('《世界设定》还没有子项 —— 先在那里把清单建好，再来新建', 'info')
        return
      }
      const byName = new Map(subs.map(s => [s.name, s]))
      let created = 0
      for (const b of base) {
        if (byName.has(b.name)) continue          // 同名已存在 ⇒ 绝不动它
        const rec = { id: uid(), projectId: '', tabId: '', name: b.name, data: {}, order: subs.length + created } as CardRecord
        await db.saveSubSet(tab.id, rec)
        byName.set(b.name, rec)
        created++
      }
      setSubs(await db.getSubSets(tab.id))
      setActiveIds(await db.getActiveSubIds(tab.id))
      showToast(
        created > 0
          ? `已从《世界设定》新建 ${created} 个条目（内容还是空的，逐个填）`
          : '这里的条目都齐了，没有需要新建的',
        'success',
      )
    } catch (e) {
      showToast(`从《世界设定》新建失败：${e instanceof Error ? e.message : String(e)}`, 'error', 8000)
    }
  }

  if (loading) return <LoadingState />
  if (!modules.length) return <div className="p-8 text-13 text-ink-400">这个页签没有可填的字段。</div>

  return (
    // 🔴 2026-10-17：根容器锁高 + 恒双栏独立滚动 —— 与 WorldSetSheet / MasterDetail 同范式
    //    （主人 3.1.2 要求主从双栏全局一致：左栏条目自滚、右栏表单自滚，页头按钮常驻）。
    <div data-adaptive-master="parallel" className="page-enter flex h-full flex-col overflow-hidden">
      <header className={`${PAGE_HEADER_STICKY_CLASS} mb-4`} style={{ zIndex: Z.pageBase }}>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className={PAGE_TITLE_CLASS}>{tab.name}</h1>
          <HelpPopover title={`${tab.name} · 怎么用`} width="24rem" size={14}>
            {`这个页签是「并列」结构 —— 没有「全书统一」那一层，直接一条一条建：\n\n`
              + `· 点下面的「${addLabel}」新建一条，每条一个名称 + 一份表单。`
              + `${itemExample}各自写各自的。\n`
              + `· 每条有一个开关：「活跃」（当前故事聚焦在它）或「已完结」（写过、不再聚焦）。\n`
              + `· 只有活跃的条目才会发给 AI。已完结的留在库里随时可查，但不再占用模型的注意力 —— `
              + `多条设定就不会互相打架。\n`
              + `· 左列点一下切换编辑对象，右列表单顶部标着你现在在填哪一条。\n\n`
              + `📌 字段说明与示例会随你在新建项目时选的「作品题材」变化（现在这套是「${pack}」）。\n\n`
              + `${tab.description ?? ''}\n\n`
              /* 🔴 2.7.2：把 INSTITUTION_META.tips 真正显示出来（此前它挂在 TabDef 上却没人读） */
              + (tab.tips ?? []).map(t => `${t}\n`).join('\n')}
            <AIDataSourceNote feature={tab.id} />
          </HelpPopover>
          <div className="ml-auto flex items-center gap-2">
            <FieldAliasButton
              tabId={tab.id}
              tabName={tab.name}
              intro="给这一页的字段起你自己看得懂的名字（每一条用的是同一套字段）。"
              targets={moduleAliasTargets(modules)}
            />
            {canCustomFields && (
              <ModuleFieldManagerButton
                tab={tab}
                config={customState.config}
                readOnly={customState.newerFormat}
                onSave={customState.saveConfig}
              />
            )}
            {/* 🔴 2026-10-03：保存 + AI 补全从右栏底部挪到页头 —— 开书定位组四个页签的右上角取向必须一致
                （世界设定 / 力量体系早已在页头，制度四页签此前压在右栏最底部，同组不同形）。 */}
            <Button variant="toggle" selected={dirty} disabled={!selSub || !dirty || saving}
              onClick={() => void flush()} className="flex items-center gap-1.5 px-3.5 h-9 rounded-lg text-13 font-medium hover:bg-amber/25"
              title={!selSub ? '先从左列选一条来编辑' : dirty ? '保存（先落库再切换条目，不怕丢）' : '无未保存的改动'}
            >
              <Save size={13} /> {saving ? '保存中…' : saved ? <><Check size={13} /> 已保存</> : '保存'}
            </Button>
            <Button variant="secondary" onClick={() => setShowFill(true)} disabled={!writingReady || !selSub}
              className="flex items-center gap-1.5 px-3.5 h-9 rounded-lg text-13 font-medium disabled:opacity-40"
              title={!selSub ? '先从左列选一条来编辑' : writingReady ? '提供粗略设定，让 AI 补全当前这一条未填的字段' : blockedHint}
            >
              <Sparkles size={12} /> AI 补全
            </Button>
            {/* AI 来源汇总胶囊：统一固定在工具栏最右侧 */}
            {countAiFields(draft) > 0 && (
              <AiOriginSummaryPill
                count={countAiFields(draft)}
                onClearAll={() => confirmClearAiOrigin({
                  title: '清除当前条目全部 AI 标识',
                  targetLabel: '当前条目',
                  count: countAiFields(draft),
                  toastText: '已清除当前条目 AI 标识（请保存生效）',
                  onConfirmed: () => {
                    const cleaned = clearAllAiOrigin(draftRef.current)
                    draftRef.current = cleaned
                    setDraft(cleaned)
                    setDirty(true)
                  },
                })}
              />
            )}
          </div>
        </div>
        <p className={PAGE_DESCRIPTION_CLASS} title={tab.description}>{pageSummary(tab.description, `「${tab.name}」：一条一条建，只有活跃条目会发给 AI。`)}</p>
      </header>

      {/* 🔴 2026-10-17：恒双栏 + 锁高（同 WorldSetSheet，见那边注释）—— 两栏各自独立滚动 */}
      <div className="flex flex-1 min-h-0 gap-4">
        {/* ---------- 左列：条目列表（🔴 没有母级行，第一行就是列表标题）---------- */}
        <div className="w-56 shrink-0 rounded-xl border border-ink-700 bg-ink-850/40 overflow-hidden flex flex-col min-h-0">
          <div className="px-3 py-2 text-10 text-ink-500 border-b border-ink-700 flex items-center gap-1">
            {subLabel}
            <span className="text-ink-600">（{subs.length}）</span>
            <span className="ml-auto text-ink-600">活跃 {active.length}</span>
          </div>

          <button onClick={() => void createFromWorldbase()}
            title="把《世界设定》里已有的条目名在这里建出空壳（只补缺，已有同名条目不动；内容各自填）"
            data-touch-target="1"
            className="w-full flex items-center gap-1.5 px-3 py-1.5 text-10 text-ink-400 hover:bg-ink-800 border-b border-ink-700 transition-colors"
          >
            <Layers size={11} /> 从《世界设定》新建
          </button>

          {/* 唯一滚动区：flex-1 + min-h-0 吃满左栏剩余高度（🔴 min-h-0 不能删） */}
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
            {subs.length === 0 && (
              <div className="px-3 py-3 text-11 text-ink-600 leading-relaxed">
                还没有{subLabel}。<br />点下面的「{addLabel}」建第一条。
              </div>
            )}
            {subs.map(s => {
              const on = activeIds.includes(s.id)
              const isSel = sel === s.id
              return (
                <div key={s.id}
                  className={`group flex items-center gap-1.5 px-3 py-2 text-12 transition-colors ${
                    isSel ? 'bg-ink-800 text-ink-100' : 'text-ink-300 hover:bg-ink-800/60'
                  }`}
                >
                  {/* 活跃开关（点它切状态；点名字切编辑对象） */}
                  <button
                    onClick={() => void toggleActive(s.id, !on)}
                    title={on ? '活跃中（点一下标为已完结，AI 就不再读它）' : '已完结（点一下改为活跃）'}
                    className={`shrink-0 w-3 h-3 rounded-full border transition-colors ${
                      on ? 'bg-amber border-amber' : 'border-ink-500 hover:border-amber'
                    }`}
                  />
                  <button onClick={() => void selectSub(s.id)}
                    title={`编辑「${s.name}」（${on ? '活跃 · 会发给 AI' : '已完结 · 不发给 AI'}）`}
                    className="flex-1 min-w-0 text-left"
                  >
                    <span className="block truncate">{s.name}</span>
                  </button>
                  {/* U-4 · 2.6.0：hover 显形的一组行内小按钮（对齐 SelectRow 的做法）。
                      🔴 3.3.4 · P1：两个键视觉只有 15×15（裸 button，绕过 Button 体系、没有热区），
                      是全站最小的危险命中区。粗指针下改由 `data-touch-row` 给真实 44×44 盒子
                      并常显（触摸没有 hover）；隐形热区在 15px 间距下会互相覆盖，反而让
                      「删除」抢走「改名」的点击。 */}
                  <span data-touch-row className="ml-auto flex shrink-0 items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                    {/* 🔴 必须先切到本行再动作：这两个按钮在 map 里，闭包里有 s，
                        但 setNaming / delSub 作用于「当前选中项」。不传 id ⇒ 点 A 行删掉 B 行，
                        且删除不可撤销。2026-10-02 六维审计 P0。 */}
                    <button onClick={() => { void selectSub(s.id).then(ok => { if (ok) setNaming('rename') }) }}
                      title={`改名「${s.name}」`}
                      className="rounded p-0.5 text-ink-500 hover:text-ink-200"
                    >
                      <Pencil size={11} />
                    </button>
                    <button onClick={() => void delSub(s.id)}
                      title={`删除「${s.name}」`}
                      className="rounded p-0.5 text-ink-500 hover:text-danger"
                    >
                      <Trash2 size={11} />
                    </button>
                  </span>
                </div>
              )
            })}
          </div>

          <button onClick={() => setNaming('new')}
            data-touch-target="1"
            className="w-full shrink-0 flex items-center gap-1.5 px-3 py-2.5 text-12 text-ink-300 hover:bg-ink-800 border-t border-ink-700 transition-colors"
          >
            <Plus size={12} /> {addLabel}
          </button>
        </div>

        {/* ---------- 右列：当前条目的表单（独立滚动） ---------- */}
        <div className="flex-1 min-w-0 min-h-0 overflow-y-auto overscroll-contain pr-1" ref={detailScrollRef} data-set-detail>
          {!selSub ? (
            /* 🔴 空态盒撑满右栏并居中（2026-10-17 全局视觉巡检）：原来只有 `py-8`，
               盒高约 80px 贴在最上方，下方留 500px+ 空白 —— 政治架构 / 经济基础 /
               宗教信仰 / 司法制度 四页签都这样。父容器已 `flex-1 min-h-0 overflow-y-auto`
               （高度确定），空态是唯一子元素 ⇒ `h-full` 安全；选中小条目后走 else 分支不受影响。
               与 OPT-009 跑团互动空态同一招。 */
            <div className="h-full flex items-center justify-center">
              <div className="rounded-xl border border-ink-700 bg-ink-850/40 px-6 py-8 text-center text-12 leading-relaxed text-ink-500 max-w-md">
                左边点一条来编辑，或点「{addLabel}」新建一条。
              </div>
            </div>
          ) : (
            <>
              <div className="mb-3 flex items-center gap-2 rounded-lg border border-ink-600 bg-ink-800/40 px-3 py-2">
                <Globe2 size={12} className="text-ink-300" />
                <span className="text-12 text-ink-200">正在填：{selSub.name}</span>
                {!activeIds.includes(selSub.id) && (
                  <span className="rounded border border-ink-600 px-1 text-11 text-ink-400">已完结 · 不发 AI</span>
                )}
                <span className="ml-auto flex items-center gap-1.5">
                  <Button size="xs" variant="secondary"
                    onClick={() => setNaming('rename')}
                    title="给这一条改名"
                  >
                    <Pencil size={11} /> 改名
                  </Button>
                  <Button size="xs" variant="danger"
                    onClick={() => void delSub()}
                    title="删除这一条"
                  >
                    <Trash2 size={11} /> 删除
                  </Button>
                </span>
              </div>

              <SchemaFieldGrid modules={modules} data={draft} onFieldChange={setField} tabId={tab.id} customFields={customState.activeFields} />

              {/* ---------- 设定草稿箱（每条一份，3.8.1 起与其它页签共用同一块 UI） ---------- */}
              <SettingDraftBox
                className="mt-4"
                value={draft[FREE_DRAFT_KEY] ?? ''}
                onChange={v => setField(FREE_DRAFT_KEY, v)}
                placeholder={`随手记点还没想好怎么归类的${subLabel}设定…`}
                help={`还没想好上面那些字段怎么填时，先把想法堆在这儿 —— 一句话、一大段、杂乱无章都行，不做任何格式要求，框子会跟着文字一路长高。\n\n`
                  + `· 这块内容「不发给 AI」：它只是你自己的落档处，不会进模型上下文、也不会进设定集导出。\n`
                  + `· 想让它变成真正的设定 → 点「AI 整理到上方字段」：AI 读这段草稿，把内容整理进上面还没填的字段（已填的不动），你可以逐条改完再采用。\n`
                  + `· 每个${subLabel}各有一份草稿箱，切条时各自独立保存。\n`
                  + `· 整理进字段之后，那份内容才会被 AI 读到 —— 所以「填了草稿箱但 AI 不知道」是正常的。\n`}
                onOrganize={() => setShowOrganize(true)}
                organizeDisabled={!writingReady || (draft[FREE_DRAFT_KEY] ?? '').trim().length === 0}
                organizeTitle={writingReady
                  ? ((draft[FREE_DRAFT_KEY] ?? '').trim().length === 0 ? '先在草稿箱里写点什么，再让 AI 整理' : '让 AI 读这段草稿，整理进上方未填的字段')
                  : blockedHint}
              />

            </>
          )}
        </div>
      </div>

      {/* AI 补全（弹窗式：与 WorldSetSheet 同款用法） */}
      {showFill && selSub && (
        <AITemplateFill
          fields={templates}
          tabId={tab.id}
          existing={draft}
          extraContextGroups={siblingCtx ? [{
            key: 'siblings',
            label: `其它活跃制度（${activeIds.filter(id => id !== sel).length} 个）`,
            hint: '多条制度之间最容易撞车 —— 勾上它，AI 会照着兄弟条目已有的设定来问',
            text: siblingCtx,
          }] : []}
          title={`AI 补全 · 「${selSub.name}」`}
          sketchPlaceholder={`例如：这是一个${subLabel}，它的权力结构、关键人物、与相邻${subLabel}的关系……`}
          onSubmit={(values, mode = 'api') => {
            // 与 FormSheet 同款：只采纳非空值（AI 没填的字段保持原样），并记 AI 来源
            applyAiValues(values, mode)
            setShowFill(false)
          }}
          onClose={() => setShowFill(false)}
        />
      )}

      {/* 3.8.1：AI 整理 —— 读这一条的草稿箱，整理进未填字段（已填的不动）。
          🔴 传 initialSketch 就不再传 draftScope（两处同质文本会让作者不知道改哪一处）。 */}
      {showOrganize && selSub && (
        <AITemplateFill
          fields={templates}
          tabId={tab.id}
          existing={draft}
          initialSketch={draft[FREE_DRAFT_KEY] ?? ''}
          sketchLabel="待整理的草稿（来自草稿箱，可随手改）"
          title={`AI 整理 · 「${selSub.name}」`}
          onSubmit={(values, mode = 'api') => {
            applyAiValues(values, mode)
            setShowOrganize(false)
          }}
          onClose={() => setShowOrganize(false)}
        />
      )}

      <PromptModal
        open={naming !== ''}
        title={naming === 'rename' ? `给「${selSub?.name ?? ''}」改名` : addLabel}
        label="名称"
        defaultValue={naming === 'rename' ? selSub?.name ?? '' : ''}
        placeholder={namePlaceholder}
        onSubmit={name => {
          // ⚠️ PromptModal 自己不关弹窗，必须在这里关（漏了会挡住后续点击）
          const mode = naming
          setNaming('')
          if (mode === 'rename') void renameSub(name)
          else void addSub(name)
        }}
        onCancel={() => setNaming('')}
    />
    </div>
  )
}
