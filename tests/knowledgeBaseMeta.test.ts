// ============ 参考资料 · 元数据与 bundle 往返（4.0 · Phase D · D-5）============
//
// 钉住：
//   ① 标签 / 来源 / 备注归一（字符串或数组、去空、去重、超长截断、数量上限、畸形值过滤）；
//   ② 本地筛选（关键词 / 标签精确）；标签选项稳定去重；
//   ③ 导入带元数据落库；bundle 导出带元数据；还原保留元数据；旧包无元数据照常可还原；
//   ④ 畸形 bundle 元数据不导致还原失败（被归一或丢弃）；
//   ⑤ expectedOld 比较：旧备份缺元数据键不误报"已变化"；新备份元数据不符仍报错。
import {
  KB_TAG_MAX_COUNT, filterKbDocs, kbTagOptions, normalizeKbMeta, normalizeKbTags, pickKbMeta,
} from '../src/lib/search/kbMeta'
import {
  collectDocsForBundle, collectDocsForSafetyBackup, getDocText, importDoc, listDocs,
  restoreDocsFromBundle, setKbBackend, updateDocMeta,
  type KbBackend, type KbBundleDoc, type KbDoc,
} from '../src/lib/search/knowledgeBase'

let pass = 0, fail = 0
const ok = (name: string, cond: boolean, extra = '') => {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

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
  // ---------- ① 归一化 ----------
  {
    ok('标签字符串按逗号/顿号拆分', (normalizeKbTags('人物, 场景、设定') ?? []).join('|') === '人物|场景|设定')
    ok('标签去空并大小写去重', (normalizeKbTags(['Red', ' red ', '', 'BLUE']) ?? []).join('|') === 'Red|BLUE')
    ok('标签超长截到 24 字', (normalizeKbTags(['x'.repeat(40)]) ?? [''])[0].length === 24)
    const many = Array.from({ length: 20 }, (_, i) => `t${i}`)
    ok(`标签最多 ${KB_TAG_MAX_COUNT} 个`, (normalizeKbTags(many) ?? []).length === KB_TAG_MAX_COUNT)
    ok('非字符串标签被过滤', normalizeKbTags([123, null, {}, '好'])?.join('|') === '好')
    ok('全空标签返回 undefined', normalizeKbTags(['', '  ']) === undefined && normalizeKbTags(123) === undefined)

    const meta = normalizeKbMeta({ tags: '甲,乙', source: '  第12章 · 雪夜  ', note: 'n'.repeat(300) })
    ok('meta：来源 trimmed、备注截到 200', meta.source === '第12章 · 雪夜' && meta.note?.length === 200)
    ok('meta：畸形字段丢弃', normalizeKbMeta({ tags: 5, source: {}, note: [] }).tags === undefined
      && normalizeKbMeta({ tags: 5, source: {}, note: [] }).source === undefined)
    ok('pickKbMeta 只保留存在的字段', (() => {
      const m = pickKbMeta({ tags: ['a'], title: 'x' } as unknown as { tags?: string[] })
      return !!m.tags && !('source' in m) && !('note' in m)
    })())
  }

  // ---------- ② 过滤与标签选项 ----------
  {
    const docs = [
      { title: '人物设定集', tags: ['人物', '设定'], source: '第1-10章', note: '主角群' },
      { title: '地图笔记', tags: ['设定'], source: 'docx:地图.docx' },
      { title: '零散摘录', tags: ['摘录'] },
    ]
    ok('关键词命中标题', filterKbDocs(docs, { query: '地图' }).map(d => d.title).join(',') === '地图笔记')
    ok('关键词命中标签（大小写不敏感）', filterKbDocs(docs, { query: 'SET' }).length === 0
      && filterKbDocs([{ title: 'a', tags: ['Setting'] }], { query: 'set' }).length === 1)
    ok('关键词命中来源 / 备注', filterKbDocs(docs, { query: '来源' }).length === 0
      && filterKbDocs(docs, { query: 'docx' }).length === 1 && filterKbDocs(docs, { query: '主角群' }).length === 1)
    ok('标签精确筛选（大小写不敏感）', filterKbDocs(docs, { tag: '设定' }).length === 2
      && filterKbDocs(docs, { tag: '摘录' }).length === 1)
    ok('关键词 + 标签同时生效', filterKbDocs(docs, { query: '人物', tag: '设定' }).length === 1)
    ok('空筛选返回全部', filterKbDocs(docs, {}).length === 3)
    ok('标签选项稳定去重', kbTagOptions(docs).join(',') === '人物,设定,摘录')
  }

  // ---------- ③ 导入 / bundle 往返 ----------
  const kb = memKb()
  setKbBackend(kb)
  {
    const r1 = await importDoc({
      projectId: 'p1', title: '设定集', text: '第一段\n\n\n\n第二段', sourceType: 'paste',
      tags: ['人物', ' 设定 ', '人物'], source: '第1章 · 启程', note: '含主要角色',
    })
    ok('导入带元数据成功', r1.ok && r1.doc?.tags?.join('|') === '人物|设定' && r1.doc.source === '第1章 · 启程'
      && r1.doc.note === '含主要角色' && r1.doc.enabled === false)
    ok('粘贴未给来源时默认记为「粘贴」', (await importDoc({ projectId: 'p1', title: '随手笔记', text: '零散想法', sourceType: 'paste' })).doc?.source === '粘贴')
    const r3 = await importDoc({ projectId: 'p1', title: '旧式资料', text: '旧正文', sourceType: 'txt' })
    ok('无元数据的资料不写空 meta 键', r3.ok && r3.doc?.tags === undefined && r3.doc?.source === undefined && r3.doc?.note === undefined)
    await importDoc({ projectId: 'p1', title: '启用的资料', text: '正文内容', sourceType: 'md', enabled: true, tags: ['启用'] })

    const bundle = await collectDocsForBundle('p1')
    const b1 = bundle.find(b => b.title === '设定集')
    ok('bundle 导出带标签 / 来源 / 备注', !!b1 && b1.tags?.join('|') === '人物|设定' && b1.source === '第1章 · 启程' && b1.note === '含主要角色')
    const oldB = bundle.find(b => b.title === '旧式资料')
    ok('bundle 旧式资料不含 meta 键', !!oldB && !('tags' in oldB) && !('source' in oldB) && !('note' in oldB))
    const safety = await collectDocsForSafetyBackup('p1')
    ok('安全备份也带元数据', safety.find(b => b.title === '设定集')?.tags?.join('|') === '人物|设定')

    const restoredCount = await restoreDocsFromBundle('p2', bundle)
    const p2Docs = await listDocs('p2')
    ok('还原数量一致', restoredCount === bundle.length && p2Docs.length === bundle.length)
    const p2Set = p2Docs.find(d => d.title === '设定集')
    ok('还原保留标签 / 来源 / 备注', p2Set?.tags?.join('|') === '人物|设定' && p2Set.source === '第1章 · 启程' && p2Set.note === '含主要角色')
    ok('还原保留启用态', p2Docs.find(d => d.title === '启用的资料')?.enabled === true
      && p2Docs.find(d => d.title === '设定集')?.enabled === false)
    ok('还原保留正文（压缩空行后）', p2Set ? (await getDocText(p2Set.id)).includes('第一段') && (await getDocText(p2Set.id)).includes('第二段') : false)

    // 旧包（无元数据）照常还原
    const oldBundle: KbBundleDoc[] = [{ title: '旧资料', sourceType: 'txt', chars: 4, importedAt: 1, enabled: false, text: '旧内容1' }]
    const n = await restoreDocsFromBundle('p3', oldBundle)
    const p3 = (await listDocs('p3'))[0]
    ok('旧包无元数据可还原且不产生 meta', n === 1 && p3?.tags === undefined && p3?.source === undefined)

    // 畸形元数据容错
    const badBundle: KbBundleDoc[] = [{
      title: '畸形包', sourceType: 'paste', chars: 4, importedAt: 1, enabled: false, text: '内容四个',
      tags: ['好', 123 as unknown as string, '', 'x'.repeat(40)],
      source: 42 as unknown as string,
      note: 'n'.repeat(300),
    }]
    const m = await restoreDocsFromBundle('p4', badBundle)
    const p4 = (await listDocs('p4'))[0]
    ok('畸形元数据不阻断还原', m === 1 && !!p4)
    ok('畸形标签被清洗 / 截断', p4?.tags?.length === 2 && p4?.tags?.[1]?.length === 24)
    ok('畸形来源丢弃、备注截 200', p4?.source === undefined && p4?.note?.length === 200)

    // expectedOld 兼容：旧备份（无 meta 键）不因现在有标签而误报
    const p5Bundle = await collectDocsForBundle('p1')
    await restoreDocsFromBundle('p5', p5Bundle)
    const currentP5 = await collectDocsForBundle('p5')
    const legacyExpected: KbBundleDoc[] = currentP5.map(({ tags: _t, source: _s, note: _n, ...rest }) => rest)
    let legacyOk = true
    try { await restoreDocsFromBundle('p5', p5Bundle, legacyExpected) } catch { legacyOk = false }
    ok('旧式 expectedOld（缺 meta 键）比对通过（不被误判已变化）', legacyOk)

    // 新式 expectedOld 元数据不符 ⇒ 拒绝
    const wrongMeta: KbBundleDoc[] = p5Bundle.map(b => ({ ...b, tags: ['被改过的标签'] }))
    let rejected = ''
    try { await restoreDocsFromBundle('p5', p5Bundle, wrongMeta) } catch (e) { rejected = e instanceof Error ? e.message : String(e) }
    ok('新式 expectedOld 元数据不符仍报"已变化"', rejected.includes('已变化'), rejected)

    // 事后更新元数据（updateDocMeta）
    const p1Before = (await listDocs('p1')).find(d => d.title === '旧式资料')!
    const upRes = await updateDocMeta('p1', p1Before.id, {
      tags: '新标签1、新标签2', source: '第5章', note: '补充备注',
    })
    ok('updateDocMeta 可补填标签/来源/备注并推进 updatedAt',
      upRes.ok && upRes.doc?.tags?.join('|') === '新标签1|新标签2'
      && upRes.doc.source === '第5章' && upRes.doc.note === '补充备注'
      && (upRes.doc.updatedAt ?? 0) >= p1Before.importedAt)
    const cleared = await updateDocMeta('p1', p1Before.id, { tags: '', source: '', note: '' })
    ok('updateDocMeta 清空后移除对应元数据键',
      cleared.ok && cleared.doc?.tags === undefined && cleared.doc?.source === undefined && cleared.doc?.note === undefined)
    const reUp = await updateDocMeta('p1', p1Before.id, { tags: '再加', source: '第6章' })
    const bAfter = await collectDocsForBundle('p1')
    const nAfter = await restoreDocsFromBundle('p6', bAfter)
    const p6Restored = (await listDocs('p6')).find(d => d.title === '旧式资料')
    ok('updateDocMeta 后 bundle 导出/还原保持新元数据',
      reUp.ok && nAfter === bAfter.length && p6Restored?.tags?.join('|') === '再加' && p6Restored.source === '第6章')
    const missing = await updateDocMeta('p1', 'no-such-id', { tags: 'x' })
    ok('updateDocMeta 找不到文档返回 ok=false', !missing.ok && !!missing.error)
  }
  setKbBackend(null)

  console.log(`\nknowledgeBaseMeta: ${pass} passed, ${fail} failed`)
  if (fail) process.exit(1)
}

main()
