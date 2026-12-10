// 3.9.0 · 单文件 HTML 设定百科（C3）测试：转义、零外链、D/__ 过滤、别名与自定义字段。
import * as db from '@/lib/db'
import { buildSettingBibleHtml, collectSettingBible, escapeHtml, safeJsonForScript } from '../src/lib/storage/htmlBibleExporter'
import { __resetMockStores, memoryOps } from './mock-memory'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const projectId = 'p-bible'

async function seed() {
  __resetMockStores()
  const now = Date.now()
  await memoryOps.put('projects', { id: projectId, name: '百科测试书', genre: '幻想', intro: '', projectType: 'full', createdAt: now, updatedAt: now })
  await memoryOps.put('formData', {
    tabId: `${projectId}::worldbase`,
    data: { '世界::背景': '苍梧<script>alert(1)</script>', __draft: '世界内部草稿哨兵' },
  })
  await memoryOps.put('cardRecords', {
    id: 'card-visible', projectId, tabId: 'char-main', name: '林舟', order: 0, createdAt: now,
    data: {
      '一、基础信息::姓名': '林舟',
      '一、基础信息::保密等级': 'B',
      __draft: '卡片内部草稿哨兵',
      secret: 'sk-哨兵',
      'cf_预算': '1000',
    },
  })
  await memoryOps.put('cardRecords', {
    id: 'card-pruned', projectId, tabId: 'char-main', name: '弃用角色', order: 1, createdAt: now,
    data: { '一、基础信息::姓名': '弃用角色', '一、基础信息::保密等级': 'D' },
  })
  await memoryOps.put('tableRows', {
    id: 'rel-1', projectId, tabId: 'relations', order: 0,
    data: { 人物A: '林舟', 人物B: '苏晚', 关系类型: '同门', 内部字段: '不该导出哨兵' },
  })
  await memoryOps.put('tableRows', {
    id: 'fs-1', projectId, tabId: 'foreshadow', order: 0,
    data: { 编号: 'F0001', 伏笔内容: '<img src=x onerror=alert(1)>', 重要度: '全书级', 状态: '未回收' },
  })
  await memoryOps.put('tableRows', {
    id: 'fs-d', projectId, tabId: 'foreshadow', order: 1,
    data: { 编号: 'F0002', 伏笔内容: '弃用伏笔哨兵', 保密等级: 'D' },
  })
  // 字段别名：关系表「人物A / 人物B」显示名
  await memoryOps.put('settingsKV', { key: `${projectId}::fieldAlias::relations`, value: { 人物A: '甲方', 人物B: '乙方' } })
  db.setCurrentProject(projectId)
}

async function main() {
  await seed()

  ok('escapeHtml 转义标签与引号', escapeHtml('<a href="x">\'&\'</a>') === '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;')
  ok('safeJsonForScript 不让 </script> 提前闭合', !safeJsonForScript({ x: '</script><script>alert(1)</script>' }).includes('</script>'))
  ok('safeJsonForScript 转义 <', safeJsonForScript({ x: '</script>' }).includes('\\u003c'))

  const bible = await collectSettingBible('百科测试书')
  ok('结构化百科含多个板块', bible.sections.length >= 3, bible.sections.map(s => s.title).join(','))
  ok('结构化百科剔除 D 级与内部字段',
    !JSON.stringify(bible).includes('弃用角色')
    && !JSON.stringify(bible).includes('弃用伏笔哨兵')
    && !JSON.stringify(bible).includes('世界内部草稿哨兵')
    && !JSON.stringify(bible).includes('卡片内部草稿哨兵')
    && !JSON.stringify(bible).includes('sk-哨兵')
    && !JSON.stringify(bible).includes('不该导出哨兵'))

  const html = await buildSettingBibleHtml('百科测试书')
  ok('输出为完整 HTML 文档', html.startsWith('<!DOCTYPE html>') && html.includes('<html lang="zh-CN">') && html.includes('</html>'))
  ok('用户文本被 HTML 转义', html.includes('苍梧&lt;script&gt;alert(1)&lt;/script&gt;') && !html.includes('<script>alert(1)</script>'))
  ok('XSS 属性载荷被转义', html.includes('&lt;img src=x onerror=alert(1)&gt;') && !html.includes('<img src=x onerror='))
  ok('只有程序自身的 </script> 闭合标签', (html.match(/<\/script>/g) ?? []).length === 1, String((html.match(/<\/script>/g) ?? []).length))
  ok('排除 D 级 / __ 内部字段 / 疑似密钥', !html.includes('弃用角色') && !html.includes('弃用伏笔哨兵') && !html.includes('世界内部草稿哨兵') && !html.includes('卡片内部草稿哨兵') && !html.includes('sk-哨兵') && !html.includes('不该导出哨兵'))
  ok('字段别名生效', html.includes('甲方') && html.includes('乙方') && html.includes('同门'))
  ok('自定义字段（cf_）按标签与值导出', html.includes('预算') && html.includes('1000'))
  ok('章节化目录与搜索框存在', html.includes('aria-label="分类目录"') && html.includes('id="q"') && html.includes('data-search='))
  ok('零外链依赖（无 http / link / 外部 src）', !html.includes('http://') && !html.includes('https://') && !html.includes('<link ') && !/<(?:img|script|link)[^>]*\ssrc=/i.test(html))
  ok('含浅色 / 深色与打印样式', html.includes('prefers-color-scheme:dark') && html.includes('@media print'))

  console.log(`\nhtmlBibleExporter: ${pass} passed, ${fail} failed`)
  if (fail > 0) process.exitCode = 1
}

void main()
