// ============ 中文分词（**单一真源**）============
//
// 「CJK 拆成 单字 + 相邻二元；拉丁 / 数字按词」——全项目**只有这一份**实现。
//
// 🔴 为什么单独成文件、而不是留在 `search.ts` 里：
//    `search.ts` 要读库（`import './db'`），而「知识库」（`lib/knowledgeBase.ts`）
//    的关键词降级召回也要分词，却必须对 db **零依赖** —— 否则
//    `db/projects.ts` 的 `deleteProject` → `knowledgeBase` → `search` → `db` 就是环。
//    把纯函数抽到这里之后，三方（全文检索 / 语义召回粗筛 / 知识库降级）共用同一口径。
//
// 🔴 口径必须一致的理由：语义召回在算余弦**之前**要先用关键词把候选缩到几百条
//    （否则全库逐条点积，大库下每次召回都是毫秒级起步的开销）。那一步若与全文检索
//    用了不同分词，就会出现**「搜得到但召回不到」**这类最难查的不一致。

function isAsciiAlnum(c: number): boolean {
  return (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)
}

function isCjkChar(c: number): boolean {
  return (c >= 0x4e00 && c <= 0x9fff)
    || (c >= 0x3400 && c <= 0x4dbf)
    || (c >= 0x31a0 && c <= 0x33ff)
    || (c >= 0xf900 && c <= 0xfaff)
}

/**
 * 单趟 charCode 分词回调版（零中间数组分配，供全文检索建索引热路径直接消费）。
 * 口径与原正则 `/[a-z0-9]+/g` + `/[㐀-䶿ㆠ-㏿一-鿿豈-﫿]+/g` 严格一致。
 */
export function forEachToken(text: string, visit: (token: string) => void): void {
  if (!text) return
  const len = text.length
  let i = 0
  while (i < len) {
    const c = text.charCodeAt(i)
    if (isCjkChar(c)) {
      let prev = text[i]
      visit(prev)
      i++
      while (i < len && isCjkChar(text.charCodeAt(i))) {
        const curr = text[i]
        visit(curr)
        visit(prev + curr)
        prev = curr
        i++
      }
      continue
    }
    if (isAsciiAlnum(c)) {
      const start = i
      let hasUpper = c >= 0x41 && c <= 0x5a
      i++
      while (i < len) {
        const nc = text.charCodeAt(i)
        if (!isAsciiAlnum(nc)) break
        if (nc >= 0x41 && nc <= 0x5a) hasUpper = true
        i++
      }
      const word = text.slice(start, i)
      visit(hasUpper ? word.toLowerCase() : word)
      continue
    }
    i++
  }
}

/**
 * 分词：CJK 拆成 单字 + 相邻二元；拉丁 / 数字按词。
 *
 * 二元是为中文补的：单字召回率高但噪声大（「的」「了」到处都是），
 * 加上相邻二元之后，「剑修」这种词才能被当成一个整体参与打分。
 */
export function tokenize(text: string): string[] {
  if (!text) return []
  const tokens: string[] = []
  forEachToken(text, t => { tokens.push(t) })
  return tokens
}
