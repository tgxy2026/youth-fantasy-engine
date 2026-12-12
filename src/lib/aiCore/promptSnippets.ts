/**
 * AI 提示词公共规范片段（集中维护编号 JSON 键、纯 JSON 输出与缺省兜底规则，避免多文件漂移）。
 */

export const FIELD_NUMBER_JSON_KEY_RULE =
  '严格按字段清单返回，使用给定的编号作为 JSON key（如 {"1":"...","2":"..."}）。'

export const EMPTY_FIELD_FALLBACK_RULE =
  '某字段确实无从补全时给一个合理占位或留空字符串 ""，不要编造明显荒谬的内容。'

export const JSON_OBJECT_STRICT_TAIL =
  '不要任何解释、不要 Markdown 代码块标记、不要多余文字。'

export const JSON_ARRAY_STRICT_TAIL =
  '不要任何解释说明、不要 markdown 代码块标记。'
