/**
 * AI 数据来源声明 · 类型（叶子模块，零运行时依赖）。
 *
 * 放在独立文件里，供 `aiDataSources.ts` 与各分域定义文件共同引用 ——
 * 定义文件若反过来从 `aiDataSources.ts` 取类型，会与聚合文件形成运行时/类型双环。
 */
export interface SourceBlock {
  /** 分组名（概括行用它），如「项目设定资料」 */
  group: string
  /** 展开明细时列出的具体条目；空数组表示这组无需展开 */
  items: string[]
  /** 该组的边界说明（可选），如「按预算裁剪，超出部分不发送」 */
  note?: string
}

export interface AIFeatureSources {
  /** 展示名，与界面上的入口名一致，便于按名字搜到 */
  label: string
  sources: SourceBlock[]
  /** 明确**不读**的内容（可选） */
  excludes?: string[]
}
