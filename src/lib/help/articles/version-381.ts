// ============ 手册内容 · 3.8.1 版本变化（2026-11-30） ============
import type { HelpArticle } from '@/lib/help/types'

export const VERSION_381_ARTICLES: HelpArticle[] = [
  {
    id: 'whats-new-381',
    revision: 1,
    title: '3.8.1：作品信息与大纲页也有设定草稿箱了',
    summary: '把世界设定页下方的「设定草稿箱」推广到作品信息、全书总纲、分卷大纲、章节细纲四个页签：还没想好怎么填的零碎想法先落在草稿箱里，需要时一键让 AI 整理进上方字段。草稿箱不进 AI 上下文、不进设定集导出。',
    aliases: ['更新说明', '新功能', '3.8.1', '设定草稿箱', '草稿箱', '作品信息', '全书总纲', '分卷大纲', '章节细纲'],
    keywords: ['3.8.1', '设定草稿箱', '草稿箱', 'AI 整理到上方字段', '作品信息', '全书总纲', '分卷大纲', '章节细纲'],
    group: '快速开始',
    tabIds: ['positioning', 'master', 'volume-outline', 'chapter-outline'],
    availability: 'all',
    aiRequirement: 'none',
    sections: [
      {
        id: 'draft-box-everywhere',
        heading: '四个页签补齐设定草稿箱',
        body: [
          '「作品信息」「全书总纲」「分卷大纲」「章节细纲」四个页签的填写区下方，都新增了与世界设定页签一致的「设定草稿箱」：一段随内容自动增高的自由文本区，不要求格式，想到什么就先写进去。',
          '作品信息与全书总纲各有一份草稿箱；分卷大纲与章节细纲则是每一张卡各有一份，切换条目时各自独立保存，复制卡片时草稿也会一起复制。',
        ],
      },
      {
        id: 'draft-box-organize',
        heading: '需要时再整理成正式字段',
        body: [
          '草稿箱右上角的「AI 整理到上方字段」会读取这段草稿，把内容整理进当前页还没填的字段（已填的不会动），你可以逐条核对、修改后再采用；未接入模型时该按钮保持禁用，手动填写与保存不受影响。',
          '草稿内容与正式字段一起随本页保存（Ctrl+S 或「保存」按钮），切换页签 / 条目或离开页面时也会自动落库。',
        ],
      },
      {
        id: 'draft-box-privacy',
        heading: '边界：不发给 AI，也不进设定集导出',
        body: [
          '草稿箱里的内容在界面上明确标注「不发给 AI」：它不会进入 AI 上下文、不会进入语义检索召回，也不会出现在设定集 Markdown 导出里；只有你点「AI 整理到上方字段」时，这段草稿才会随本次请求发送。',
          '草稿箱内容不计入「已填 N 项」的进度统计，避免影响你对本页完成度的判断。',
        ],
      },
    ],
    related: ['whats-new-380'],
    actions: [
      { label: '打开作品信息', tabId: 'positioning' },
      { label: '打开全书总纲', tabId: 'master' },
    ],
    verifiedAgainst: '3.8.1',
    reviewedAt: '2026-11-30',
  },
]
