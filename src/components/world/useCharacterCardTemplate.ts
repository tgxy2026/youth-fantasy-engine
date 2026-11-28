import { useMemo } from 'react'
import type { TabDef, CardRecord } from '@/lib/types'
import type { TemplateField } from '@/lib/ai'
import { showToast } from '@/components/dialogs/dialogs'
import { moduleAliasTargets } from '@/components/sheets/FieldAliasButton'
import { buildFallbackCardGroups, supportsModuleCustomFields, useModuleCustomFields } from '@/lib/forms/customFields'
import { useFieldDisplayLabels } from '@/lib/templates/useFieldRenames'
import { useFieldGating } from '@/lib/templates/useFieldLabels'
import { cardNamePath, cardTabToTableTab } from '@/lib/storage/cardIO'
import { characterCardTargets, isCharacterCardTab } from '@/lib/world/cardMove'
import { characterProfileFields } from '@/lib/world/characterProfile'
import { useSheetTemplate, useAiWriteBasis } from '@/components/templates/useSheetTemplate'
import { resolveTemplateForTab } from '@/lib/templates/resolve'
import { cardGroupsOfTemplate } from '@/lib/templates/render'
import { pickValuesOfKeys } from '@/lib/templates/consumers'
import type { TemplateFieldType } from '@/lib/templates/types'
import { isTemplateTab } from '@/lib/templates/eligible'
import type { ResolvedAtlasField } from '@/lib/atlas/types'

/** 卡片渲染的统一模型（内置模块 / 模板分组都折算成它） */
export interface CardFieldView {
  key: string
  name: string
  label: string
  desc?: string
  example?: string
  type: TemplateFieldType
  options?: string[]
  customType?: ResolvedAtlasField['customType']
  atlasField?: ResolvedAtlasField
  source: 'builtin' | 'custom'
}

export interface CardGroupView {
  id: string
  label: string
  isBasic: boolean
  fields: CardFieldView[]
}

/** 角色卡 / 设定卡的模板解析、字段分组、AI 读写权限与导出虚表计算 */
export function useCharacterCardTemplate(
  tab: TabDef,
  draft: CardRecord | null,
  showFill: boolean,
  showFillExisting: boolean,
) {
  const isCharTab = tab.group === '角色管理'
  const moveTargets = useMemo(
    () => (isCharacterCardTab(tab.id) ? characterCardTargets(tab.id) : []),
    [tab.id],
  )
  const aliasTargets = useMemo(() => moduleAliasTargets(tab.modules), [tab])
  const aliasKeys = useMemo(() => aliasTargets.map(t => t.key), [aliasTargets])
  const aliasLabels = useFieldDisplayLabels(tab.id, aliasKeys)
  const cardPending = useFieldGating(tab.id).pending
  const { def: templateDef } = useSheetTemplate(tab, null)
  const canModuleCustomFields = !isTemplateTab(tab.id) && supportsModuleCustomFields(tab)
  const moduleCustomState = useModuleCustomFields(tab, canModuleCustomFields)
  const templateView = useMemo(
    () => (templateDef
      ? resolveTemplateForTab(tab, { def: templateDef, purpose: 'detail', ignoreAppliesTo: true })
      : null),
    [tab, templateDef],
  )

  const cardGroups = useMemo<CardGroupView[]>(() => {
    if (!templateDef || !templateView) {
      return buildFallbackCardGroups(tab, aliasLabels, moduleCustomState.activeFields)
    }
    return cardGroupsOfTemplate(tab, templateView).map(g => ({
      id: g.id,
      label: g.label,
      isBasic: g.isBasic,
      fields: g.fields.map(f => ({
        key: f.key,
        name: f.name || f.label,
        label: f.label,
        ...(f.desc ? { desc: f.desc } : {}),
        ...(f.example ? { example: f.example } : {}),
        type: f.type,
        ...(f.options ? { options: [...f.options] } : {}),
        ...(f.customType ? { customType: f.customType } : {}),
        ...(f.atlasField ? { atlasField: f.atlasField } : {}),
        source: f.source,
      })),
    }))
  }, [tab, templateDef, templateView, aliasLabels, moduleCustomState.activeFields])

  const fieldPermissions = useMemo(
    () => new Map(templateView?.fields.map(field => [field.sourceKey, field.permissions]) ?? []),
    [templateView],
  )

  const profileFields = useMemo(() => isCharTab ? characterProfileFields(
    templateView ?? resolveTemplateForTab(tab, { aliases: aliasLabels, purpose: 'detail' }),
    templateDef?.bindings, cardPending,
  ) : cardGroups.flatMap(group => group.fields.map(field => ({ sourceKey: field.key, label: field.label }))),
  [isCharTab, tab, templateView, templateDef, aliasLabels, cardPending, cardGroups])

  const exportTemplate = useMemo(
    () => (templateDef ? resolveTemplateForTab(tab, { def: templateDef, aliases: aliasLabels, purpose: 'export', ignoreAppliesTo: true }) : undefined),
    [tab, templateDef, aliasLabels],
  )
  const vtab = useMemo(() => cardTabToTableTab(tab, exportTemplate), [tab, exportTemplate])

  const cardFields = useMemo<TemplateField[]>(
    () => (templateDef
      ? cardGroups.flatMap(g => g.fields.map(f => ({
        key: f.key, label: f.label, desc: f.desc, example: f.example,
      })))
      : (tab.modules ?? []).flatMap(m => m.fields.map(f => ({
        key: `${m.name}::${f.name}`, label: f.name, desc: f.desc, example: f.example,
      })))),
    [tab, templateDef, cardGroups],
  )

  const cardAiFields = useMemo<TemplateField[]>(() => {
    const base = !templateDef
      ? cardFields
      : resolveTemplateForTab(tab, { def: templateDef, purpose: 'aiWrite', ignoreAppliesTo: true }).fields
        .map(f => ({
          key: f.sourceKey,
          label: f.label,
          ...(f.description ? { desc: f.description } : {}),
          ...(f.example ? { example: f.example } : {}),
        }))
    return cardPending.size ? base.filter(f => !cardPending.has(f.key)) : base
  }, [tab, templateDef, cardFields, cardPending])

  const cardAiReadKeys = useMemo<Set<string> | null>(() => {
    if (!templateDef) return null
    const tpl = resolveTemplateForTab(tab, { def: templateDef, purpose: 'aiRead', ignoreAppliesTo: true })
    return new Set(tpl.fields.filter(f => !cardPending.has(f.sourceKey)).map(f => f.sourceKey))
  }, [tab, templateDef, cardPending])

  const cardAiExisting = useMemo(() => {
    if (!draft) return undefined
    if (!cardAiReadKeys && !cardPending.size) return draft.data
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(draft.data)) {
      if (cardPending.has(k) || (cardAiReadKeys && !cardAiReadKeys.has(k))) continue
      out[k] = v
    }
    return out
  }, [draft, cardAiReadKeys, cardPending])

  const cardAiFillFields = useMemo<TemplateField[]>(() => {
    if (!cardAiReadKeys || !draft) return cardAiFields
    return cardAiFields.map(f =>
      !cardAiReadKeys.has(f.key) && (draft.data[f.key] ?? '').trim() ? { ...f, locked: true } : f)
  }, [cardAiFields, cardAiReadKeys, draft])

  const aiBasisRef = useAiWriteBasis(showFill || showFillExisting, templateDef?.semanticDigest ?? '')

  const acceptAiValues = (values: Record<string, string>): Record<string, string> | null => {
    if (templateDef && aiBasisRef.current && templateDef.semanticDigest !== aiBasisRef.current) {
      showToast('模板在生成期间改过（为避免写进已不存在的字段，本次结果已作废），请重新生成', 'error')
      return null
    }
    if (!templateDef) return values
    const { picked, dropped } = pickValuesOfKeys(values, cardAiFields.map(f => f.key))
    if (dropped > 0) showToast(`已忽略 ${dropped} 个当前模板中不可写的字段`, 'error')
    return picked
  }

  const nameStorageKey = useMemo(() => {
    if (templateDef) {
      const f = templateDef.fields.find(x => x.id === templateDef.nameFieldId)
      if (f) return f.sourceKey
    }
    return cardNamePath(tab)
  }, [templateDef, tab])

  return {
    isCharTab, moveTargets, aliasTargets, cardPending, templateDef,
    canModuleCustomFields, moduleCustomState, cardGroups, fieldPermissions,
    profileFields, exportTemplate, vtab, cardAiFields, cardAiExisting,
    cardAiFillFields, acceptAiValues, nameStorageKey,
  }
}
