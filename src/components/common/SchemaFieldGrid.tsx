/**
 * schema 驱动的字段网格（按模块分组渲染字段输入框）。
 *
 * 从 `FormSheet` 抽出来（C10 · 2.4.2）—— 因为「世界设定 / 力量体系」改成**母子结构**后，
 * 母级表单与每个子世界表单要渲染的是**同一套字段**（同一个 `tab.modules`）。
 * 抽出来共用，就不会出现「母级能填、子级样式不一样」或「一边改了另一边没改」的漂移。
 *
 * 🔴 纯搬家：JSX 与 class 一字未改，只把 `setField` 换成外部传入的 `onFieldChange`。
 */
import { useMemo } from 'react'
import { Info } from 'lucide-react'
import AutoTextarea from '@/components/common/AutoTextarea'
import FieldDescription from '@/components/common/FieldDescription'
import AtlasCellInput from '@/components/atlas/AtlasCellInput'
import type { ResolvedAtlasField } from '@/lib/atlas/types'
import type { TabDef } from '@/lib/types'
import { useFieldDisplayLabels } from '@/lib/templates/useFieldRenames'
import { hasAiField } from '@/lib/ai/aiOrigin'
import { AiOriginBadge } from '@/components/common/AiOriginBadge'

interface Props {
  /** schema 的模块清单 */
  modules: NonNullable<TabDef['modules']>
  /** 字段值（键为 `模块名::字段名` 或 `cf_<uid>`） */
  data: Record<string, string>
  /** 字段改动回调（键为 `模块名::字段名` 或 `cf_<uid>`） */
  onFieldChange: (key: string, value: string) => void
  /**
   * 宽屏两列。
   * 开书定位 / 大纲规划 这类「字段多、屏幕宽」的页签开；嵌在窄栏里（如母级表单）时关掉。
   */
  twoColumn?: boolean
  /**
   * 所属页签 id：**传了才启用字段显示名**（2.7.3）。
   * 别名只改界面上这行字，取值仍走 `模块名::字段名` 这个存储键 —— 已填数据不受影响。
   */
  tabId?: string
  /** 3.7.6 · P1：本页启用的未归档自定义字段 */
  customFields?: ResolvedAtlasField[]
}

export default function SchemaFieldGrid({ modules, data, onFieldChange, twoColumn = false, tabId, customFields = [] }: Props) {
  /** 字段显示名（2.7.3）：母级表单、子世界、制度四页签都走这里，传 tabId 即自动生效 */
  const keys = useMemo(
    () => modules.flatMap(m => m.fields.map(f => `${m.name}::${f.name}`)),
    [modules],
  )
  const aliasLabels = useFieldDisplayLabels(tabId ?? '', keys)
  const moduleNames = useMemo(() => new Set(modules.map(m => m.name)), [modules])
  const customByMod = useMemo(() => {
    const map = new Map<string, ResolvedAtlasField[]>()
    for (const cf of customFields) {
      const target = moduleNames.has(cf.groupId) ? cf.groupId : '__extra__'
      const list = map.get(target)
      if (list) list.push(cf)
      else map.set(target, [cf])
    }
    return map
  }, [customFields, moduleNames])
  const extraFields = customByMod.get('__extra__') ?? []

  const renderCustomRow = (cf: ResolvedAtlasField) => {
    const val = data[cf.key] ?? ''
    const origin = hasAiField(data, cf.key)
    return (
      <div key={cf.key} className="px-3 py-3 grid grid-cols-1 @min-[32rem]/fields:grid-cols-[160px_minmax(0,1fr)] gap-2 @min-[32rem]/fields:gap-4 hover:bg-ink-800/30 transition-colors">
        <div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className="text-13 font-medium text-ink-100"
              title={cf.description || `自定义字段（存储键 ${cf.key}，改名不影响已填内容）`}
            >{cf.label}</span>
            {origin && <AiOriginBadge mode={origin} compact />}
          </div>
          {cf.description && <FieldDescription label={cf.label} description={cf.description} />}
        </div>
        <div>
          <AtlasCellInput
            field={cf}
            value={val}
            onChange={v => onFieldChange(cf.key, v)}
            autoGrow
          />
        </div>
      </div>
    )
  }
  return (
    /**
     * 3.7.5（Q-08）：网格改**多列流**（CSS columns），卡片高度按内容自然收尾。
     *
     * 原来用 `grid + items-start`，而每张卡又带 `h-full` ⇒ 短卡被拉到同行最高那张的高度，
     * 卡内尾部出现大片空白（方案①）；把 `h-full` 去掉又会露出页面背景（方案②），两种都难看。
     * 多列流让短卡下面**立刻接同列下一张**，既不拉伸也不露底色；DOM 顺序不变 ⇒
     * 键盘 Tab 与读屏仍按 一、二、三、四 走（主人已确认接受"报纸分栏"视觉）。
     */
    <div className={`@container/fields gap-5 ${twoColumn ? 'columns-1 xl:columns-2' : 'columns-1 2xl:columns-2'}`}>
      {modules.map(mod => {
        const modCustoms = customByMod.get(mod.name) ?? []
        return (
        <section key={mod.name} className="mb-5 break-inside-avoid bg-ink-850/95 rounded-xl border border-ink-700/75 overflow-hidden ws-surface">
          <div className="px-4 py-2.5 bg-ink-900/65 border-b border-ink-700/60 flex items-center gap-2">
            <span className="w-1 h-3.5 rounded-full bg-amber/70" />
            <h2 className="text-13 font-semibold text-ink-100">{mod.name}</h2>
            <span className="text-10 text-ink-500 ml-auto ws-num">{mod.fields.length + modCustoms.length} 项</span>
          </div>
          <div className="divide-y divide-ink-700/45">
            {mod.fields.map(field => {
              const key = `${mod.name}::${field.name}`
              const val = data[key] ?? ''
              return (
                <div key={key} className="px-3 py-3 grid grid-cols-1 @min-[32rem]/fields:grid-cols-[160px_minmax(0,1fr)] gap-2 @min-[32rem]/fields:gap-4 hover:bg-ink-800/30 transition-colors">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className="text-13 font-medium text-ink-100"
                        title={aliasLabels[key] === field.name ? undefined : `${field.name}（存储键不变，AI 按当前名称理解）`}
                      >{aliasLabels[key]}</span>
                      {hasAiField(data, key) && <AiOriginBadge mode={hasAiField(data, key)!} compact />}
                    </div>
                    <FieldDescription label={aliasLabels[key] ?? field.name} description={field.desc} help={field.help} />
                  </div>
                  <div>
                    <AutoTextarea
                      ariaLabel={aliasLabels[key] ?? field.name}
                      value={val}
                      onChange={v => onFieldChange(key, v)}
                      placeholder="点击填写…"
                      textClass="text-13"
                      minHeight={36}
                      maxHeight={0}
                    />
                    {!val && field.example && (
                      <div className="field-example flex items-start gap-1 mt-1">
                        <Info size={10} className="mt-0.5 shrink-0" />
                        <span>示例：{field.example}</span>
                      </div>
                    )}
                  </div>
                </div>
              )
            })}
            {modCustoms.map(renderCustomRow)}
          </div>
        </section>
        )
      })}
      {extraFields.length > 0 && (
        <section className="mb-5 break-inside-avoid bg-ink-850/95 rounded-xl border border-ink-700/75 overflow-hidden ws-surface">
          <div className="px-4 py-2.5 bg-ink-900/65 border-b border-ink-700/60 flex items-center gap-2">
            <span className="w-1 h-3.5 rounded-full bg-amber/70" />
            <h2 className="text-13 font-semibold text-ink-100">自定义字段</h2>
            <span className="text-10 text-ink-500 ml-auto ws-num">{extraFields.length} 项</span>
          </div>
          <div className="divide-y divide-ink-700/45">
            {extraFields.map(renderCustomRow)}
          </div>
        </section>
      )}
    </div>
  )
}
