// ============ 正文选区摘录（4.0 · Phase D · D-2）============
//
// 钉住：
//   ① 纯函数：选区归一、类型建议、来源文案、灵感字段（只写真实列、不猜名称）、近似查重、KB 上限预检；
//   ② 落库：存为灵感素材（自动编号、状态未用、重复只提示仍保存）；存为参考资料（enabled:false、来源/标签落库、超限拒绝/超长标记）；
//   ③ 界面闸：选区条接入「存为」、菜单独立组件（不塞 NovelEditor）、有错误提示且失败不丢选区。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { __resetMockStores } from './mock-memory'
import * as db from '../src/lib/db'
import { createDemoProject } from '../src/lib/app/seedData'
import {
  IDEA_CAPTURE_TYPES, defaultKbCaptureTitle, findCaptureDuplicatePeers, formatCaptureSource,
  kbCapturePrecheck, normalizeSelection, planIdeaCapture, suggestIdeaType,
} from '../src/lib/editor/selectionCapture'
import {
  loadCaptureContext, saveSelectionAsIdea, saveSelectionAsKb,
} from '../src/lib/editor/selectionCaptureOps'
import { KB_MAX_CHARS, KB_MAX_DOCS, listDocs, setKbBackend, type KbBackend, type KbDoc } from '../src/lib/search/knowledgeBase'

let pass = 0, fail = 0
const ok = (name: string, cond: boolean, extra = '') => {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}
const read = (p: string) => readFileSync(path.join(process.cwd(), p), 'utf8').replaceAll('\r\n', '\n')

function memKb(): KbBackend & { docs: KbDoc[]; bodies: Map<string, string> } {
  const docs: KbDoc[] = []
  const bodies = new Map<string, string>()
  return {
    docs, bodies,
    async list(projectId) { return docs.filter(d => d.projectId === projectId).map(d => ({ ...d })) },
    async put(doc) { const i = docs.findIndex(d => d.id === doc.id); if (i >= 0) docs[i] = doc; else docs.push(doc) },
    async del(id) { const i = docs.findIndex(d => d.id === id); if (i >= 0) docs.splice(i, 1) },
    async getBody(id) { return bodies.get(id) ?? '' },
    async putBody(id, text) { bodies.set(id, text) },
    async delBody(id) { bodies.delete(id) },
    async clearProject(projectId) {
      for (let i = docs.length - 1; i >= 0; i--) if (docs[i].projectId === projectId) { bodies.delete(docs[i].id); docs.splice(i, 1) }
    },
  }
}

async function main() {
  __resetMockStores()

  // ---------- ① 纯函数 ----------
  {
    ok('选区归一：CRLF→LF 并去首尾空白', normalizeSelection('  第一行\r\n第二行  \n') === '第一行\n第二行')
    ok('空选区归一为空串', normalizeSelection('   \n ') === '')
    ok('短句建议为金句', suggestIdeaType('他袖中藏着一枚会说话的铜钱') === '金句')
    ok('带引号的长段也建议为金句', suggestIdeaType('“' + '长'.repeat(60) + '”') === '金句')
    ok('长叙述建议为场景', suggestIdeaType('雨夜的码头，'.repeat(20)) === '场景')

    ok('来源：《书名》第 N 章 · 章名',
      formatCaptureSource({ bookTitle: '雾港', chapterNo: 12, chapterTitle: '雪夜' }) === '《雾港》第 12 章 · 雪夜')
    ok('来源：无章名时不拖尾', formatCaptureSource({ bookTitle: '雾港', chapterNo: 3 }) === '《雾港》第 3 章')
    ok('来源：无书无章时用章名', formatCaptureSource({ chapterTitle: '序章' }) === '序章')
    ok('来源：全空有兜底文案', formatCaptureSource({}) === '未标注来源')

    const cols = ['编号', '内容', '类型', '来源/出处', '适用卷/章节', '状态', '备注']
    const p1 = planIdeaCapture({ text: '  他捡起铜钱  ', type: '场景', source: '《雾港》第 1 章', columns: cols })
    ok('灵感字段：内容归一 + 类型 + 来源 + 状态未用',
      p1.ok && p1.fields['内容'] === '他捡起铜钱' && p1.fields['类型'] === '场景'
      && p1.fields['来源/出处'] === '《雾港》第 1 章' && p1.fields['状态'] === '未用')
    ok('灵感字段不手拼编号', !('编号' in p1.fields))
    ok('空文本拒绝', !planIdeaCapture({ text: '  ', source: '', columns: cols }).ok)
    ok('缺内容列拒绝', !planIdeaCapture({ text: 'x', source: '', columns: ['编号', '类型'] }).ok)
    ok('非法类型回落到建议类型',
      planIdeaCapture({ text: '短句', type: '乱写', source: '', columns: cols }).fields['类型'] === '金句')
    ok('只写存在的列（无「来源/出处」列就不写）',
      !('来源/出处' in planIdeaCapture({ text: 'x', source: 's', columns: ['内容', '状态'] }).fields))

    const peers = findCaptureDuplicatePeers('他在雨里捡到一枚会说话的铜钱', [
      { id: 'a', code: 'IDEA0001', text: '他在雨夜里捡到一枚会说话的铜钱。' },
      { id: 'b', code: 'IDEA0002', text: '宗门大比的规则要改' },
      { id: 'c', code: '', text: '他在雨里捡到一枚会说话的铜钱' },
    ])
    ok('近似重复返回既有编号', peers.includes('IDEA0001'))
    ok('逐字相同返回无编号行号', peers.includes('第 3 行'))
    ok('不相干不报重复', !peers.includes('IDEA0002'))
    ok('短文本只按逐字相同判重', findCaptureDuplicatePeers('雪', [{ id: 'a', code: 'IDEA0001', text: '雨' }]).length === 0)
    ok('空文本不报重复', findCaptureDuplicatePeers('  ', [{ id: 'a', code: 'IDEA0001', text: '' }]).length === 0)

    ok('KB 预检：空文本拒绝', !kbCapturePrecheck({ docCount: 0, textLength: 0 }).ok)
    ok('KB 预检：达到篇数上限拒绝',
      (() => { const r = kbCapturePrecheck({ docCount: KB_MAX_DOCS, textLength: 10 }); return !r.ok && !!r.error?.includes(String(KB_MAX_DOCS)) })())
    ok('KB 预检：超长标记 truncated', kbCapturePrecheck({ docCount: 0, textLength: KB_MAX_CHARS + 1 }).truncated === true)
    ok('KB 预检：正常不标 truncated', (() => { const r = kbCapturePrecheck({ docCount: 0, textLength: 10 }); return r.ok && !r.truncated })())
    ok('KB 默认标题带摘录后缀', defaultKbCaptureTitle('第 2 章 · 雪夜') === '第 2 章 · 雪夜 摘录')
    ok('灵感类型清单与 schema 一致（含 金句/场景）', IDEA_CAPTURE_TYPES.includes('金句') && IDEA_CAPTURE_TYPES.includes('场景'))
  }

  // ---------- ② 落库 ----------
  const pid = await createDemoProject()
  db.setCurrentProject(pid)
  {
    const ctx = await loadCaptureContext(pid, null)
    ok('loadCaptureContext 读出项目名', !!ctx.projectId && typeof ctx.sourceLabel === 'string' && ctx.sourceLabel.length > 0, ctx.sourceLabel)
    const chapters = await db.getAllChapters()
    if (chapters.length > 0) {
      const c2 = await loadCaptureContext(pid, chapters[0].id)
      ok('带章节时来源含章序与标题', c2.chapterNo >= 1 && c2.chapterTitle.length >= 0 && c2.sourceLabel.includes('第'), c2.sourceLabel)
    }
    const ghost = await loadCaptureContext(pid, 'no-such-chapter')
    ok('找不到章节时降级不抛', ghost.chapterNo === 0)

    const r1 = await saveSelectionAsIdea({ projectId: pid, text: '  他袖中藏着一枚会说话的铜钱  ', type: '金句', source: '《测试书》第 1 章 · 启程' })
    ok('存为灵感素材成功并自动编号', r1.ok && /^IDEA\d{4}$/.test(r1.code ?? ''), JSON.stringify(r1))
    const rows1 = await db.getTableRowsFor(pid, 'ideas')
    const saved = rows1.find(r => r.data['编号'] === r1.code)
    ok('灵感行字段写入（内容/类型/来源/状态）', !!saved && saved.data['内容'] === '他袖中藏着一枚会说话的铜钱'
      && saved.data['类型'] === '金句' && saved.data['来源/出处'] === '《测试书》第 1 章 · 启程' && saved.data['状态'] === '未用', JSON.stringify(saved?.data))

    const r2 = await saveSelectionAsIdea({ projectId: pid, text: '他袖中藏着一枚会说话的铜钱', type: '金句', source: '另一来源' })
    ok('重复保存仍成功（只提示不拦截）', r2.ok && !!r2.code && r2.code !== r1.code)
    ok('重复保存回报近似既有条目', (r2.dupPeers ?? []).includes(r1.code ?? ''), JSON.stringify(r2.dupPeers))
    const rEmpty = await saveSelectionAsIdea({ projectId: pid, text: '   ', source: '' })
    ok('空选区不写行', !rEmpty.ok && (await db.getTableRowsFor(pid, 'ideas')).length === rows1.length + 1)
  }
  {
    const kb = memKb(); setKbBackend(kb)
    const text = '这是从正文里摘出来的一段参考说明。'
    const r = await saveSelectionAsKb({ projectId: pid, text: `  ${text}  `, title: '第 2 章 · 雪夜 摘录', source: '《测试书》第 2 章 · 雪夜', tags: '人物, 场景' })
    ok('存为参考资料成功', r.ok && !!r.docId, JSON.stringify(r))
    const docs = await listDocs(pid)
    const doc = docs.find(d => d.id === r.docId)
    ok('参考资料默认未启用', doc?.enabled === false)
    ok('参考资料保存来源与标签', doc?.source === '《测试书》第 2 章 · 雪夜' && (doc?.tags ?? []).join(',') === '人物,场景'
      && doc?.note === undefined, JSON.stringify(doc && { source: doc.source, tags: doc.tags }))
    ok('参考资料标题写入', doc?.title === '第 2 章 · 雪夜 摘录')
    ok('参考资料走 paste 类型（不扩枚举）', doc?.sourceType === 'paste')
    const rEmpty = await saveSelectionAsKb({ projectId: pid, text: ' ', source: 'x' })
    ok('空选区不入参考资料', !rEmpty.ok)
    const rLimit = await saveSelectionAsKb({ projectId: 'no-such-project', text, source: 'x' })
    ok('其他项目也能保存（按 projectId 隔离）', rLimit.ok)

    // 超长：标记截断并如实告知
    const longText = '字'.repeat(KB_MAX_CHARS + 10)
    const rLong = await saveSelectionAsKb({ projectId: 'p-long', text: longText, source: '长段' })
    ok('超长摘录标记 truncated', rLong.ok && rLong.truncated === true)
    const longDoc = (await listDocs('p-long'))[0]
    ok('超长摘录按上限截断落库', longDoc?.chars === KB_MAX_CHARS, String(longDoc?.chars))
    setKbBackend(null)
  }

  // ---------- ③ 界面与接线闸 ----------
  {
    const bar = read('src/components/editor/EditorSelectionBar.tsx')
    const menu = read('src/components/editor/SelectionCaptureMenu.tsx')
    const editor = read('src/components/editor/NovelEditor.tsx')
    ok('选区条有「存为」入口并渲染独立菜单', bar.includes('SelectionCaptureMenu') && bar.includes('存为') && bar.includes('chapterId'))
    ok('菜单两项齐全（灵感素材 / 参考资料）', menu.includes('灵感素材') && menu.includes('参考资料'))
    ok('菜单错误用 role=alert 播报', menu.includes('role="alert"'))
    ok('菜单阻止 mousedown 冒泡（否则外层 preventDefault 会让输入框无法聚焦）', menu.includes('onMouseDown={e => e.stopPropagation()}'))
    ok('菜单写明参考资料默认未启用', menu.includes('默认不启用'))
    ok('菜单未塞进 NovelEditor（只传 chapterId）', !editor.includes('SelectionCaptureMenu') && editor.includes('chapterId={active.id}'))
    ok('选区条不破坏 IME：组合期由既有选区 hook 关闭', read('src/components/editor/useEditorSelectionBar.ts').includes('composingRef'))
  }

  console.log(`\nselectionCapture: ${pass} passed, ${fail} failed`)
  if (fail) process.exit(1)
}

main()
