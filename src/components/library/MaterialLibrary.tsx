import { PANEL_CLS } from '@/components/common/Panel'
import { useState, useMemo } from 'react'
import { usePersistedEnum } from '@/lib/settings/uiPrefs'
import { BookOpen, ChevronDown, ChevronUp, Database, Feather, Search, X } from 'lucide-react'
import { Button } from '@/components/common/Button'
import HelpPopover from '@/components/common/HelpPopover'
import { PAGE_DESCRIPTION_CLASS, PAGE_HEADER_STICKY_CLASS, PAGE_TITLE_CLASS } from '@/components/common/PageHeader'
import {
  type MaterialCategory,
  type Block,
  type CharType,
  type ComboItem,
  type RoleItem,
  type TagGroup,
  type AttrItem,
  type ToolboxSection,
} from '@/lib/search/materialRef'
import rawMaterialCategories from '@/data/materialData.json'

const MATERIAL_CATEGORIES = rawMaterialCategories as unknown as MaterialCategory[]
import KnowledgeBasePanel from '@/components/library/KnowledgeBasePanel'
import ProseLibraryPanel from '@/components/prose/ProseLibraryPanel'

export default function MaterialLibrary() {
  /** 4.1.1：页内三段 —— 内置参考（只读）/ 我的资料（项目级参考资料，给 AI 读）/ 语料库（个人描写语料，仅桌面版）；偏好持久化到 uiPrefs */
  const [segment, setSegment] = usePersistedEnum<'builtin' | 'mine' | 'prose'>('material-library-segment', ['builtin', 'mine', 'prose'], 'builtin')
  const [filtersOpen, setFiltersOpen] = useState(true)
  const [catId, setCatId] = useState(MATERIAL_CATEGORIES[0].id)
  const cat = MATERIAL_CATEGORIES.find(c => c.id === catId) ?? MATERIAL_CATEGORIES[0]
  const [blockId, setBlockId] = useState(cat.blocks[0].id)
  const activeBlock = cat.blocks.find(b => b.id === blockId) ?? cat.blocks[0]

  return (
    <div className="w-full page-enter">
      <header data-guide="page-header" className={`${PAGE_HEADER_STICKY_CLASS} mb-5`}>
        <div className="flex items-center gap-2">
          <h1 className={PAGE_TITLE_CLASS}>素材资料</h1>
          <HelpPopover title="素材资料怎么用" side="right">
            {'这一页分成三段，顶部按钮可切换：\n\n· 内置参考（只读研读）：五类素材 —— 人物设计 / 故事结构 / 世界框架 / 情绪爽点 / 描写笔法；上方切换分类，左侧选条目，右侧读全文；内置素材不能编辑，也不会写入项目数据。\n· 我的资料（给 AI 读）：项目级参考资料，可导入 txt / md / docx 或粘贴，支持标签 / 来源；默认不启用，勾选「启用」后才按片段召回进 AI 上下文；正文摘录也能从这里或正文选区存进来。\n· 语料库（描写语料）：个人长期收藏的描写笔法卡片（场景 / 人物 / 心理 / 对话 / 动作 / 转场 / 句式），全局共用一份、仅 Electron 桌面版可用。数据只存引擎外的本地目录，不进作品数据、导出包与云同步；页内可直接浏览正文、搜索筛选、让本地模型摘候选并逐张审核入库；写作时按动作按需召回（整章润色 / 扩写 / 改写、颉文姬选区改稿、AI 伴写），只借手法不照抄；总开关默认关。\n\n· 想沉淀属于自己作品的设定，请用「世界构建」「创作管理」下的正式表格（它们会进 AI 上下文）。'}
          </HelpPopover>
        </div>
        <p className={PAGE_DESCRIPTION_CLASS}>
          {segment === 'prose'
            ? '个人描写语料库：直接浏览卡片正文、AI 整理候选、审核入库；写作时按动作召回给 AI 参考（仅桌面版）。'
            : segment === 'mine'
              ? '项目级参考资料：导入 / 粘贴 / 摘录，按需启用召回给 AI 读。'
              : '人物 / 结构 / 世界 / 爽点 / 描写五类内置参考，只读研读。'}
        </p>
      </header>

      {/* 4.0 · D-5：页内两段（内置参考 / 我的资料）；4.1.1 增加第三段「语料库」（从模型设置迁入），不新增顶级页签 */}
      <div className="flex gap-1 flex-wrap mb-3" role="tablist" aria-label="素材资料分区">
        <Button
          variant="toggle"
          shape="pill"
          size="sm"
          selected={segment === 'builtin'}
          onClick={() => setSegment('builtin')}
        >
          <BookOpen size={12} /> 内置参考（只读研读）
        </Button>
        <Button
          variant="toggle"
          shape="pill"
          size="sm"
          selected={segment === 'mine'}
          onClick={() => setSegment('mine')}
        >
          <Database size={12} /> 我的资料（给 AI 读）
        </Button>
        <Button
          variant="toggle"
          shape="pill"
          size="sm"
          selected={segment === 'prose'}
          onClick={() => setSegment('prose')}
        >
          <Feather size={12} /> 语料库（描写语料）
        </Button>
      </div>

      {segment === 'prose' ? (
        <ProseLibraryPanel />
      ) : segment === 'mine' ? (
        <KnowledgeBasePanel flat />
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ink-700/70 bg-ink-900/40 px-3 py-1.5 text-11">
            <span className="text-ink-400">
              当前分类：<b className="text-ink-100 font-medium">{cat.name}</b> · {activeBlock.title}
            </span>
            <Button
              variant="secondary"
              size="xs"
              onClick={() => setFiltersOpen(v => !v)}
            >
              {filtersOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              {filtersOpen ? '收起筛选' : '展开筛选'}
            </Button>
          </div>
          {filtersOpen && (
            <>
              {/* 分类子页签：点开素材资料后出现，类似灵感工具下的子页签（灵感启发 / 检查工具 / 素材资料） */}
              <div className="flex gap-1 flex-wrap mb-3">
                {MATERIAL_CATEGORIES.map(c => (
                  <Button
                    key={c.id}
                    variant="toggle"
                    shape="pill"
                    size="sm"
                    selected={c.id === catId}
                    onClick={() => { setCatId(c.id); setBlockId(c.blocks[0].id) }}
                  >
                    {c.name}
                  </Button>
                ))}
              </div>

              {/* 板块页签（分类内） */}
              <div className="flex gap-1 flex-wrap mb-4">
                {cat.blocks.map(b => (
                  <Button
                    key={b.id}
                    variant="toggle"
                    size="sm"
                    selected={b.id === activeBlock.id}
                    onClick={() => setBlockId(b.id)}
                  >
                    {b.title}
                  </Button>
                ))}
              </div>
            </>
          )}

          <div className={PANEL_CLS}>
            <BlockView block={activeBlock} />
          </div>
        </>
      )}
    </div>
  )
}

function BlockView({ block }: { block: Block }) {
  return renderBlock(block)
}

function renderBlock(block: Block) {
  switch (block.kind) {
    // 🔴 这里**不再需要 any 断言**：`Block` 是按 kind 的判别联合，switch 之后 TS 自动窄化 data
    case 'charGrid': return <CharGrid types={block.data} />
    case 'list': return <NumberedList items={block.data} />
    case 'combo': return <ComboList items={block.data} />
    case 'table': return <TableView data={block.data} />
    case 'tagGroups': return <TagGroups groups={block.data} />
    case 'attrs': return <AttrList items={block.data} />
    case 'roles': return <RoleList items={block.data} />
    case 'groupedList': return <GroupedList data={block.data} />
    case 'toolbox': return <Toolbox sections={block.data} />
    case 'mixed': return <MixedView blocks={block.data} />
    default: return <div className="text-ink-400 text-13">未知板块类型</div>
  }
}

/* ---------- 复合页签：内部多个子区块，各自保留原生排版 ---------- */
function MixedView({ blocks }: { blocks: Block[] }) {
  return (
    <div className="space-y-6">
      {blocks.map((b, i) => (
        <div key={b.id ?? i}>
          <div className="text-13 font-semibold text-ink-100 mb-3 pb-1.5 border-b border-ink-700">{b.title}</div>
          {renderBlock(b)}
        </div>
      ))}
    </div>
  )
}

/* ---------- 性格类型卡片网格 ---------- */
function CharGrid({ types }: { types: CharType[] }) {
  const [gender, setGender] = useState<'all' | '女' | '男'>('all')
  const [q, setQ] = useState('')
  const [expanded, setExpanded] = useState<string | null>(null)

  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase()
    return types.filter(t => {
      if (gender !== 'all' && t.gender !== gender) return false
      if (!kw) return true
      const hay = [t.name, t.tagline, ...t.fit, ...t.dims.map(d => d.value + d.label)]
        .join(' ').toLowerCase()
      return hay.includes(kw)
    })
  }, [types, gender, q])

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 mb-4">
        <div className="flex gap-1">
          {(['all', '女', '男'] as const).map(g => (
            <Button
              key={g}
              variant="toggle"
              shape="pill"
              size="sm"
              selected={gender === g}
              onClick={() => setGender(g)}
            >
              {g === 'all' ? '全部' : g}
            </Button>
          ))}
        </div>
        <div className="relative ml-auto" style={{ minWidth: 220 }}>
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-500 pointer-events-none" />
          <input
            value={q}
            onChange={e => setQ(e.target.value)}
            placeholder="搜索类型名 / 适配定位 / 关键词…"
            aria-label="搜索性格类型"
            className="w-full pl-8 pr-7 py-1.5 rounded-lg bg-ink-950 border border-ink-700 text-ink-200 text-12 outline-none focus:border-amber placeholder:text-ink-600"
          />
          {q && (
            <button
              type="button"
              onClick={() => setQ('')}
              title="清空搜索"
              aria-label="清空搜索"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-500 hover:text-ink-200 transition-colors"
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      {filtered.length === 0 && (
        <div className="rounded-lg border border-dashed border-ink-700 bg-ink-900/40 text-center text-ink-400 text-13 py-10 space-y-2">
          <div>没有匹配「{q}」的性格类型</div>
          <Button variant="secondary" size="xs" onClick={() => { setQ(''); setGender('all') }}>
            清空搜索
          </Button>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
        {filtered.map(t => {
          const open = expanded === t.id
          return (
            <div
              key={t.id}
              className="bg-ink-800 border border-ink-700 rounded-lg overflow-hidden"
            >
              <button
                onClick={() => setExpanded(open ? null : t.id)}
                className="w-full text-left px-3.5 py-3 flex items-start justify-between gap-2 hover:bg-ink-700/40 transition-colors"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-13 font-semibold text-ink-50">{t.name}</span>
                    <span className="text-10 px-1.5 py-0.5 rounded bg-ink-700 text-ink-300">{t.gender}</span>
                  </div>
                  <div className="text-11 text-ink-400 mt-0.5">{t.tagline}</div>
                </div>
                <ChevronDown
                  size={15}
                  className={`shrink-0 text-ink-500 transition-transform duration-200 mt-1 ${open ? '' : '-rotate-90'}`}
                />
              </button>

              <div className="flex flex-wrap gap-1 px-3.5 pb-2.5">
                {t.fit.map(f => (
                  <span key={f} className="text-10 px-1.5 py-0.5 rounded bg-amber/10 text-amber border border-amber/20">
                    {f}
                  </span>
                ))}
              </div>

              {open && (
                <div className="px-3.5 pb-3.5 pt-1 border-t border-ink-700">
                  {t.dims.map(d => (
                    <div key={d.label} className="flex gap-2.5 py-1.5">
                      <span className="w-[68px] shrink-0 text-11 text-amber/90 font-medium">{d.label}</span>
                      <span className="text-12 leading-relaxed text-ink-200">{d.value}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>
      <div className="mt-3 text-11 text-ink-500">
        共 {types.length} 个类型 · 当前显示 {filtered.length} 个 · 点卡片展开 9 维详情
      </div>
    </div>
  )
}

/* ---------- 编号列表 ---------- */
function NumberedList({ items }: { items: string[] }) {
  return (
    <ol className="space-y-2.5">
      {items.map((it, i) => (
        <li key={i} className="flex gap-3">
          <span className="shrink-0 w-5 h-5 rounded-full bg-amber/15 text-amber text-11 flex items-center justify-center mt-0.5">
            {i + 1}
          </span>
          <span className="text-13 leading-relaxed text-ink-200">{it}</span>
        </li>
      ))}
    </ol>
  )
}

/* ---------- 混搭组合 ---------- */
function ComboList({ items }: { items: ComboItem[] }) {
  return (
    <div className="space-y-2">
      {items.map((it, i) => (
        <div key={i} className="flex items-center gap-2 text-13 bg-ink-800 border border-ink-700 rounded-lg px-3.5 py-2.5">
          <span className="px-2 py-0.5 rounded bg-ink-700 text-ink-100">{it.a}</span>
          <span className="text-ink-500">×</span>
          <span className="px-2 py-0.5 rounded bg-ink-700 text-ink-100">{it.b}</span>
          <span className="text-ink-500">=</span>
          <span className="px-2 py-0.5 rounded bg-amber/10 text-amber border border-amber/20">{it.result}</span>
        </div>
      ))}
    </div>
  )
}

/* ---------- 表格 ----------
 * 列式标准（素材资料全局统一）：
 *  - 采用 table-fixed 布局，列宽由首行/colgroup 决定，不再随内容浮动；
 *  - 首列（键/标签列）统一锁定 160px 定宽，保证所有表格首列视觉对齐、不再参差；
 *  - 其余列均分剩余宽度（table-fixed 下未指定宽度的列等分剩余空间）。 */
function TableView({ data }: { data: { head: string[]; rows: string[][] } }) {
  const restCols = Math.max(data.head.length - 1, 0)
  return (
    <div className="overflow-x-auto">
      <table className="w-full table-fixed border-collapse text-12">
        <colgroup>
          <col style={{ width: '160px' }} />
          {Array.from({ length: restCols }).map((_, i) => (
            <col key={i} />
          ))}
        </colgroup>
        <thead>
          <tr className="bg-ink-800">
            {data.head.map((h, i) => (
              <th key={i} className={`text-left font-medium text-ink-200 px-3 py-2 border-b border-ink-700 ${i === 0 ? 'whitespace-nowrap' : ''}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.rows.map((r, ri) => (
            <tr key={ri} className={`hover:bg-ink-800/60 ${ri % 2 === 1 ? 'bg-ink-800/30' : ''}`}>
              {r.map((c, ci) => (
                <td key={ci} className={`px-3 py-2 border-b border-ink-700/60 align-top break-words ${ci === 0 ? 'text-ink-100 font-medium' : 'text-ink-300'}`}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/* ---------- 标签分组云 ---------- */
function TagGroups({ groups }: { groups: TagGroup[] }) {
  return (
    <div className="space-y-4">
      {groups.map(g => (
        <div key={g.group}>
          <div className="text-12 font-medium text-ink-100 mb-2">{g.group}</div>
          <div className="flex flex-wrap gap-1.5">
            {g.tags.map(t => (
              <span key={t} className="text-12 px-2.5 py-1 rounded-full bg-ink-800 border border-ink-700 text-ink-200">
                {t}
              </span>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

/* ---------- 萌属性 ---------- */
function AttrList({ items }: { items: AttrItem[] }) {
  return (
    <div className="space-y-3">
      {items.map((it, i) => (
        <div key={i} className="bg-ink-800 border border-ink-700 rounded-lg px-3.5 py-3">
          <div className="text-13 font-semibold text-amber mb-1">{it.name}</div>
          <div className="text-12 leading-relaxed text-ink-200">{it.desc}</div>
        </div>
      ))}
    </div>
  )
}

/* ---------- 故事功能角色 ---------- */
function RoleList({ items }: { items: RoleItem[] }) {
  return (
    <div className="space-y-3">
      {items.map((it, i) => (
        <div key={i} className="flex gap-3">
          <span className="shrink-0 w-5 h-5 rounded-full bg-amber/15 text-amber text-11 flex items-center justify-center mt-0.5">
            {i + 1}
          </span>
          <div>
            <div className="text-13 font-semibold text-ink-100">{it.name}</div>
            <div className="text-12 leading-relaxed text-ink-300 mt-0.5">{it.desc}</div>
          </div>
        </div>
      ))}
    </div>
  )
}

/* ---------- 分组列表（补充类型） ---------- */
function GroupedList({ data }: { data: { groups: { title: string; items: { name: string; text: string }[] }[] } }) {
  return (
    <div className="space-y-5">
      {data.groups.map(g => (
        <div key={g.title}>
          <div className="text-12 font-medium text-ink-100 mb-2 pb-1 border-b border-ink-700">{g.title}</div>
          <div className="space-y-2.5">
            {g.items.map((it, i) => (
              <div key={i} className="flex gap-2">
                <span className="shrink-0 text-12 font-medium text-amber w-[7.5rem]">{it.name}</span>
                <span className="text-12 leading-relaxed text-ink-200">{it.text}</span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

/* ---------- 工具箱 ---------- */
function Toolbox({ sections }: { sections: ToolboxSection[] }) {
  return (
    <div className="space-y-5">
      {sections.map((s, i) => (
        <div key={i}>
          <div className="text-13 font-semibold text-ink-100 mb-2">{s.title}</div>
          {s.formula && (
            <div className="bg-amber/10 border border-amber/25 rounded-lg px-3.5 py-2.5 text-12 leading-relaxed text-amber mb-2">
              {s.formula}
            </div>
          )}
          {s.example && (
            <div className="text-12 leading-relaxed text-ink-300 mb-2 pl-3 border-l-2 border-ink-700">
              例：{s.example}
            </div>
          )}
          {s.items && (
            <div className="space-y-2">
              {s.items.map((it, j) => (
                <div key={j} className="flex gap-2 text-12 leading-relaxed text-ink-200">
                  {it.label
                    ? <span className="shrink-0 text-ink-100 font-medium w-[6.5rem]">{it.label}</span>
                    : <span className="shrink-0 text-amber/80">·</span>}
                  <span>{it.text}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
