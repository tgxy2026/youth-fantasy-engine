/**
 * AI 数据来源声明 · 颉文姬（编辑助手）各模式。
 *
 * 从 `aiDataSources.ts` 拆出（2026-12-06 · 800 行软上限）：只做声明，聚合与全局口径说明仍在
 * 主文件里。维护约定不变 —— 改 prompt 的数据来源时必须同步改这里并跑 `tests/aiDataSources.test.ts`。
 */
import type { AIFeatureSources } from '@/lib/ai/aiDataSourcesTypes'
import { CORE_TABLES } from '@/lib/ai/aiDataSourcesConstants'

export const JIWENJI_SOURCES: Record<string, AIFeatureSources> = {
  'jiewenji-panel': {
    label: '颉文姬（各模式总览）',
    sources: [
      { group: '本章正文', items: ['校对 / 诊断 / 编辑意见 / OOC / 续写方向 / 续写 / 爽点毒点 / 黄金三章 / 写作简报'], note: '诊断模式可改喂「本章压缩摘要」省 token；续写只带本章正文末尾约 3000 字做衔接' },
      { group: '项目设定资料', items: CORE_TABLES, note: '各模式预算 6000~10000 字不等（OOC 读角色卡最全）；都带叙事锚点 —— 「只带到本章为止」' },
      { group: '《写作规范》', items: ['文风体检全表（每字段截 200 字）', '选区改稿：全表', '续写：勾「写作规范」时读全表'], note: '只在「文风体检」「选区改稿」与续写（勾选时）读' },
      { group: '设定补登模式（例外）', items: ['AI 只读本章正文'], note: '「是否已登记」由程序读全部设定表精确比对，「不把设定表发给 AI」，所以它不会编造' },
    ],
  },
  'jiewenji-proofread': {
    label: '颉文姬 · 校对（文字层 / 逻辑层）',
    sources: [
      { group: '本章正文', items: [], note: '两块都只读本章正文；文字层不注入设定资料（更快）' },
      { group: '项目设定资料（仅逻辑层）', items: CORE_TABLES, note: '约 6000 字预算，带锚点（只到本章）' },
    ],
  },
  'jiewenji-diagnosis': {
    label: '颉文姬 · 综合诊断',
    sources: [
      { group: '本章正文（或本章压缩摘要）', items: [], note: '由你在面板上选"喂全文还是喂摘要"' },
      { group: '项目设定资料', items: CORE_TABLES, note: '约 8000 字预算，带锚点（只到本章）' },
    ],
  },
  'jiewenji-rewrite': {
    label: '颉文姬 · 选区改稿',
    sources: [
      { group: '你选中的那一段', items: [] },
      { group: '《写作规范》', items: ['各字段各截前 200 字'] },
      { group: '你的改写指令', items: [] },
    ],
    excludes: ['设定表与其它章节 —— 改稿只看这一段 + 写作规范'],
  },
  'jiewenji-review': {
    label: '颉文姬 · 章节编辑意见',
    sources: [
      { group: '本章正文', items: [] },
      { group: '项目设定资料', items: CORE_TABLES, note: '约 8000 字预算，带锚点（只到本章）' },
    ],
  },
  'jiewenji-ooc': {
    label: '颉文姬 · OOC 人设检查',
    sources: [
      { group: '本章正文', items: [] },
      { group: '角色卡与设定资料', items: ['主要角色', '次要角色', 'NPC角色', '角色关系', '世界设定', '名词术语'], note: '约 10000 字预算 —— 颉文姬各模式里「读角色卡最全」的一项' },
    ],
  },
  'jiewenji-advice': {
    label: '颉文姬 · 续写方向',
    sources: [
      { group: '本章正文', items: [] },
      { group: '项目设定资料', items: CORE_TABLES, note: '约 8000 字预算，带锚点（只到本章）' },
    ],
  },
  'jiewenji-continue': {
    label: '颉文姬 · 续写',
    sources: [
      { group: '本章正文末尾', items: [], note: '接着往下写；只带末尾约 3000 字做衔接，不是整章' },
      { group: '你勾选的章节素材', items: ['本章及前 N 章摘要', '前 N 章正文（取每章末尾，最吃预算）'], note: 'N 可调（正文最多 5 章）；勾得越多越可能超预算，超出的会在提示里注明' },
      { group: '你勾选的设定资料', items: ['本章细纲', '主要角色', '写作规范', '世界设定', '分卷大纲', '全书总纲', '伏笔追踪', '写作文风', '爽点节奏'], note: '只带你勾的项；按上下文预算裁剪，装不下的不发送' },
      // 🔴 3.0：原先写「书名 / 类型 / 简介 / 体量」—— 类型（题材）已默认不再注入，
      //    与 AI_OVERVIEW_NOTE 同口径；这里再列一次会让人以为续写是例外。
      { group: '作品概览', items: [], note: '书名 / 简介 / 体量（几乎不占预算，固定附带；题材默认不在其中）' },
    ],
    excludes: ['未勾选的设定表一律不读', '《写作进度》整表（纯码字流水，对生成正文无参考价值）'],
  },
  'jiewenji-pleasure': {
    label: '颉文姬 · 爽点 / 毒点',
    sources: [
      { group: '本章正文', items: [] },
      { group: '项目设定资料', items: CORE_TABLES, note: '约 8000 字预算，带锚点（只到本章）' },
    ],
  },
  'jiewenji-opening': {
    label: '颉文姬 · 黄金三章',
    sources: [
      { group: '开头三章正文', items: [] },
      { group: '项目设定资料', items: CORE_TABLES, note: '约 8000 字预算，带锚点（只到本章）' },
    ],
  },
  'jiewenji-brief': {
    label: '颉文姬 · 本章写作简报',
    sources: [
      { group: '本章正文', items: [] },
      { group: '项目设定资料', items: ['未回收伏笔', '出场角色状态（这两项是程序汇总的派生数据，不是某张表）', '世界设定', '名词术语'], note: '约 8000 字预算，带锚点（只到本章）' },
    ],
  },
  'jiewenji-ledger': {
    label: '颉文姬 · 设定补登',
    sources: [
      { group: '本章正文', items: [], note: 'AI 只负责"从正文里抽出专名实体"' },
      { group: '已登记条目（程序比对，不发给 AI）', items: ['全部设定表的名称与别称'], note: '"是否已登记"由程序精确比对，AI 不会凭空编造' },
    ],
  },
  /**
   * 3.6.0 补登记（2026-11-18 审计 P7 抓到）：章后整理原先把本章正文发给模型，
   * 却没有登记、界面上也没有「本次会读」—— 与其它 AI 入口的透明口径不一致。
   * 🔴 这里只写**真的发出去**的东西：四类比对（伏笔表 / 关系表 / 角色卡）与「是否已登记」
   *    都在本机库读，一个字段都不发给模型；两次调用都是「同一份本章正文 + 章节标题」。
   */
  'jiewenji-post': {
    label: '颉文姬 · 章后整理（事实 / 伏笔 / 关系 / 人物状态）',
    sources: [
      { group: '本章正文', items: [], note: '只读当前章正文与章名；本章没有正文时整章跳过，不会调用模型' },
    ],
    excludes: [
      '伏笔表 / 关系表 / 角色卡 / 设定表只在本机比对，不发给模型',
      '同一份正文会调用两次（变化抽取 + 设定实体抽取），都只带本章',
    ],
  },
}
