// 3.9.0 · Stage 3B / C2：正文 @ / [[ 实体补全（纯逻辑）
//
// 盯四件事：
//   ① 触发识别只认「光标前、非空白、未闭合」的 @ / [[，选字态一律不识别；
//   ② 候选过滤支持前缀/包含/别称，同名去重且最多 12 条；
//   ③ 替换结果只留实体标准名，正文里不残留 [[；
//   ④ 浮层按键语义：上下循环、Enter/Tab 插入、Escape 关闭。
import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import {
  applyMentionReplacement, canonicalMentionName, detectMention, filterMentionNames,
  mentionKeyAction, MAX_MENTION_CANDIDATES, type MentionName,
} from '@/lib/editor/mentionCore'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const NAMES: MentionName[] = [
  { name: '李白', type: 'character' },
  { name: '李太白', type: 'character', aliasOf: '李白' },
  { name: '李四', type: 'character' },
  { name: '王五', type: 'setting' },
  { name: '李白', type: 'setting' }, // 同名重复：必须去重
]

function main() {
  // ---------- ① 触发识别 ----------
  {
    const text = '张三说：@李'
    const m = detectMention(text, text.length)
    ok('① @ 触发：识别起点与查询词', !!m && m.trigger === '@' && m.start === text.indexOf('@') && m.query === '李', JSON.stringify(m))

    const b = '他走向[[长安'
    const bm = detectMention(b, b.length)
    ok('① [[ 触发：识别双括号与查询词', !!bm && bm.trigger === '[[' && bm.start === b.indexOf('[[') && bm.query === '长安', JSON.stringify(bm))

    ok('🔴 ① 中文选字期间绝不识别', detectMention(text, text.length, true) === null)
    ok('① 查询词出现空白后不再触发', detectMention('@李 白', 4) === null)
    ok('🔴 ① [[ 已闭合（出现 ]）后不再触发', detectMention('[[李白]', 5) === null)
    ok('① 查询词超过 20 字不再触发', detectMention(`@${'甲'.repeat(21)}`, 22) === null)
    ok('① 连敲两个 @ 不触发', detectMention('@@李', 3) === null)
    ok('① 光标不在末尾时只看光标前文本', detectMention('@李白啊', 3)?.query === '李白')
    ok('① 最近的触发符优先（[[ 在 @ 之后）', detectMention('@李[[长安', 6)?.trigger === '[[')
  }

  // ---------- ② 候选过滤 ----------
  {
    const all = filterMentionNames(NAMES, '')
    ok('② 空查询展示全部（去重后 4 条）', all.length === 4, all.map(x => x.name).join(','))
    ok('🔴 ② 同名只保留一条', all.filter(x => x.name === '李白').length === 1)

    const prefix = filterMentionNames(NAMES, '李')
    ok('② 前缀命中排在前面', prefix[0]?.name === '李白' || prefix[0]?.name === '李四', prefix.map(x => x.name).join(','))
    ok('② 按名称长度次排序（李白在 李太白 前）', prefix.indexOf(prefix.find(x => x.name === '李白')!) < prefix.indexOf(prefix.find(x => x.name === '李太白')!))

    const viaAlias = filterMentionNames(NAMES, '太白')
    ok('② 查询命中别称归属', viaAlias.length === 1 && viaAlias[0].name === '李太白' && viaAlias[0].aliasOf === '李白', JSON.stringify(viaAlias))

    const many: MentionName[] = Array.from({ length: 30 }, (_, i) => ({ name: `角色${String(i).padStart(2, '0')}`, type: 'character' as const }))
    ok(`② 最多展示 ${MAX_MENTION_CANDIDATES} 条`, filterMentionNames(many, '角色').length === 12)
  }

  // ---------- ③ 替换偏移与 [[ 残留 ----------
  {
    const text = '你好@李'
    const m = detectMention(text, text.length)!
    const r = applyMentionReplacement(text, m, '李白')
    ok('③ @ 替换后全文与光标正确', r.next === '你好李白' && r.caret === '你好李白'.length, JSON.stringify(r))

    const b = '他走向[[长安'
    const bm = detectMention(b, b.length)!
    const br = applyMentionReplacement(b, bm, '长安')
    ok('🔴 ③ [[ 替换后不残留双链符号', br.next === '他走向长安' && !br.next.includes('[['), br.next)

    const mid = '前@李后'
    const mm = detectMention(mid, 3)!
    const mr = applyMentionReplacement(mid, mm, '李白')
    ok('③ 只替换到光标为止，光标后的正文保留', mr.next === '前李白后', mr.next)

    ok('③ 别称插入时落正式名', canonicalMentionName({ name: '李太白', type: 'character', aliasOf: '李白' }) === '李白')
  }

  // ---------- ④ 按键语义 ----------
  {
    ok('④ ↓ 下移并循环', mentionKeyAction('ArrowDown', 2, 3).index === 0 && mentionKeyAction('ArrowDown', 0, 3).action === 'next')
    ok('④ ↑ 上移并循环', mentionKeyAction('ArrowUp', 0, 3).index === 2)
    ok('④ Enter / Tab 插入', mentionKeyAction('Enter', 1, 3).action === 'pick' && mentionKeyAction('Tab', 1, 3).action === 'pick')
    ok('🔴 ④ Escape 关闭', mentionKeyAction('Escape', 1, 3).action === 'close')
    ok('④ 普通字符不抢键', mentionKeyAction('a', 1, 3).action === null)
    ok('🔴 ④ 组合态下纯函数也拒绝插入', mentionKeyAction('Enter', 1, 3, true).action === null)
  }

  // ---------- ⑤ 接线纪律：hook 内显式 IME 守卫 ----------
  {
    const hook = readFileSync(path.join(process.cwd(), 'src/components/editor/useEditorMention.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    ok('🔴 ⑤ onKeyDown 显式包含 isComposing 早退', /if \(event\.nativeEvent\.isComposing\) return/.test(hook))
    ok('⑤ 插入走 execCommand 保留原生撤销栈', hook.includes("document.execCommand('insertText'"))
    const editorSrc = readFileSync(path.join(process.cwd(), 'src/components/editor/NovelEditor.tsx'), 'utf8')
    ok('🔴 ⑤ 不挂载原生 textarea input 监听（须随受控 onChange 批次更新防回写抹字）', !hook.includes("addEventListener('input'") && editorSrc.includes('mention.onInput('))
  }

  console.log(`\n———— editorMention：${pass} 通过 / ${fail} 失败 ————`)
  if (fail > 0) process.exitCode = 1
}

main()
