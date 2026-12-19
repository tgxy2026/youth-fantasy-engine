/**
 * AI 插图工坊 · 提示词编译（4.0 · Phase E，纯函数）
 *
 * 三段式：不可变身份（角色卡勾选字段） + 可变场景（当前场景/摘要/手填） + 固定风格（作者自建）。
 * 🔴 安全口径：
 *   · 只取作者显式勾选的字段；未勾选内容一律不混入；
 *   · `__` 内部字段（草稿箱等）永不取；
 *   · D 级（终结 / 弃用）行整体不取（复用 `isPrunedForAI`）；
 *   · 按后端分叉：SD 系可含权重语法，OpenAI 类只用自然语言 + 结构化分节。
 */
import { isPrunedForAI } from '@/lib/ai/secrecy'
import type { IllustrationBackendKind, PromptField } from '@/lib/illustration/types'

export const DEFAULT_NEGATIVE = '文字，水印，签名，边框，多余肢体，畸形手指'
/** 默认勾选的身份字段（外观相关；其余字段作者可手动勾） */
export const APPEARANCE_FIELD_RE =
  /姓名|外貌|外观|服饰|服装|衣着|发型|发色|瞳|眼睛|眼神|标志|装备|法宝|饰品|年龄|性别|种族|身份|体型|肤色|气质|特征|伤疤|纹|身高/

/** 把角色卡 / 条目行转成可勾选字段（跳过 `__` 内部键与空值；D 级行整体跳过） */
export function cardPromptFields(data: Record<string, string> | undefined | null): PromptField[] {
  if (!data || typeof data !== 'object') return []
  if (isPrunedForAI(data)) return []
  const out: PromptField[] = []
  for (const [key, raw] of Object.entries(data)) {
    if (!key || key.startsWith('__')) continue
    const value = String(raw ?? '').trim()
    if (!value) continue
    const label = key.includes('::') ? key.slice(key.lastIndexOf('::') + 2) : key
    if (!label || label.startsWith('__')) continue
    out.push({ key, label, value: value.slice(0, 400) })
  }
  return out
}

/** 默认勾选：只勾外观相关字段；作者可在面板里改 */
export function defaultCheckedKeys(fields: readonly PromptField[]): string[] {
  return fields.filter(f => APPEARANCE_FIELD_RE.test(f.label) && f.label !== '保密等级').map(f => f.key)
}

/** 字段是否允许进入提示词（防御性复检：__ / 空值 / 保密等级 D） */
export function isSafePromptField(f: PromptField): boolean {
  if (!f || !f.key || f.key.startsWith('__')) return false
  if (f.label.startsWith('__')) return false
  if (!String(f.value ?? '').trim()) return false
  if (f.label === '保密等级' && String(f.value).trim().toUpperCase() === 'D') return false
  return true
}

export interface CompilePromptInput {
  backend: IllustrationBackendKind
  /** 身份字段（完整列表）与作者勾选键集合；省略 checked 视为全不选 */
  identity?: readonly PromptField[]
  checkedKeys?: ReadonlySet<string> | readonly string[]
  scene?: string
  style?: string
  negative?: string
}

export interface CompiledPrompt {
  positive: string
  negative: string
  sections: { label: string; text: string }[]
  warnings: string[]
}

function hasChecked(checked: ReadonlySet<string> | readonly string[] | undefined, key: string): boolean {
  if (!checked) return false
  return Array.isArray(checked) ? checked.includes(key) : (checked as ReadonlySet<string>).has(key)
}

/** 编译最终提示词（SD 系：逗号连接；OpenAI 类：自然语言分节） */
export function compilePrompt(input: CompilePromptInput): CompiledPrompt {
  const warnings: string[] = []
  const identityText = (input.identity ?? [])
    .filter(f => hasChecked(input.checkedKeys, f.key) && isSafePromptField(f))
    .map(f => `${f.label}：${String(f.value).trim()}`)
    .join('；')
  const sceneText = String(input.scene ?? '').trim()
  const styleText = String(input.style ?? '').trim()
  const sections: { label: string; text: string }[] = []
  if (identityText) sections.push({ label: '身份', text: identityText })
  if (sceneText) sections.push({ label: '场景', text: sceneText })
  if (styleText) sections.push({ label: '风格', text: styleText })

  let positive: string
  if (input.backend === 'openai') {
    positive = sections.map(s => `${s.label}：${s.text}`).join('\n')
    if (/(\([^)]*:\s*\d+(?:\.\d+)?\))/.test(positive)) {
      warnings.push('检测到 SD 权重语法 (xxx:1.2)：OpenAI 类后端通常不识别，建议改成自然语言描述')
    }
  } else {
    positive = sections.map(s => s.text).join(', ')
  }
  if (positive.length > 1500) warnings.push('提示词较长：部分后端会截断，建议精简描述')

  const negative = String(input.negative ?? '').trim() || DEFAULT_NEGATIVE
  return { positive, negative, sections, warnings }
}
