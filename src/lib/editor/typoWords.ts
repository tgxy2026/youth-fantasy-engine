// ============ 错别字检测 ============
// 复用「敏感词检测」的交互骨架：内置常见中文错别字词典（含"建议改为"），
// 扫描正文返回命中与上下文，支持一键替换。

import { contextSnippet } from '@/lib/ai/contextSnippet'
import { scanPatternCounts } from '@/lib/editor/ahoCorasick'

export interface TypoHit {
  word: string
  suggest: string
  count: number
  context: string
}

/** 内置常见错别字 → 正确写法（仅收录高确定、低误报词条；参考出版编校规范与高频易错字表） */
const BUILTIN_TYPOS: { word: string; suggest: string }[] = [
  { word: '帐号', suggest: '账号' },
  { word: '布署', suggest: '部署' },
  { word: '安祥', suggest: '安详' },
  { word: '必竟', suggest: '毕竟' },
  { word: '凑和', suggest: '凑合' },
  { word: '穿流不息', suggest: '川流不息' },
  { word: '渡假', suggest: '度假' },
  { word: '防碍', suggest: '妨碍' },
  { word: '甘败下风', suggest: '甘拜下风' },
  { word: '鬼鬼崇崇', suggest: '鬼鬼祟祟' },
  { word: '汗流夹背', suggest: '汗流浃背' },
  { word: '既往不究', suggest: '既往不咎' },
  { word: '娇揉造作', suggest: '矫揉造作' },
  { word: '精萃', suggest: '精粹' },
  { word: '决对', suggest: '绝对' },
  { word: '可望而不可及', suggest: '可望而不可即' },
  { word: '老俩口', suggest: '老两口' },
  { word: '美仑美奂', suggest: '美轮美奂' },
  { word: '迫不急待', suggest: '迫不及待' },
  { word: '气慨', suggest: '气概' },
  { word: '入场卷', suggest: '入场券' },
  { word: '善长', suggest: '擅长' },
  { word: '水泻不通', suggest: '水泄不通' },
  { word: '松驰', suggest: '松弛' },
  { word: '贪脏枉法', suggest: '贪赃枉法' },
  { word: '谈笑风声', suggest: '谈笑风生' },
  { word: '天翻地复', suggest: '天翻地覆' },
  { word: '突如奇来', suggest: '突如其来' },
  { word: '无可耐何', suggest: '无可奈何' },
  { word: '喜笑严开', suggest: '喜笑颜开' },
  { word: '相形见拙', suggest: '相形见绌' },
  { word: '消声匿迹', suggest: '销声匿迹' },
  { word: '额首称庆', suggest: '额手称庆' },
  { word: '一愁莫展', suggest: '一筹莫展' },
  { word: '一如继往', suggest: '一如既往' },
  { word: '遗撼', suggest: '遗憾' },
  { word: '振撼', suggest: '震撼' },
  { word: '重迭', suggest: '重叠' },
  { word: '自抱自弃', suggest: '自暴自弃' },
  { word: '姿式', suggest: '姿势' },
  { word: '坐阵', suggest: '坐镇' },
  { word: '走头无路', suggest: '走投无路' },
  { word: '饮鸠止渴', suggest: '饮鸩止渴' },
  { word: '明火执杖', suggest: '明火执仗' },
  { word: '出奇致胜', suggest: '出奇制胜' },
  { word: '礼上往来', suggest: '礼尚往来' },
  { word: '不径而走', suggest: '不胫而走' },
  { word: '再接再励', suggest: '再接再厉' },
  // 4.1.7 扩充：出版编校与网文高频同音/形近错别字
  { word: '哀声叹气', suggest: '唉声叹气' },
  { word: '爱滋病', suggest: '艾滋病' },
  { word: '按步就班', suggest: '按部就班' },
  { word: '按耐不住', suggest: '按捺不住' },
  { word: '暗然神伤', suggest: '黯然神伤' },
  { word: '白头谐老', suggest: '白头偕老' },
  { word: '拔通电话', suggest: '拨通电话' },
  { word: '杯盘狼籍', suggest: '杯盘狼藉' },
  { word: '编篡', suggest: '编纂' },
  { word: '变本加利', suggest: '变本加厉' },
  { word: '表帅', suggest: '表率' },
  { word: '不假思所', suggest: '不假思索' },
  { word: '不可思意', suggest: '不可思议' },
  { word: '步步维坚', suggest: '步步维艰' },
  { word: '财政拔款', suggest: '财政拨款' },
  { word: '仓皇失错', suggest: '仓皇失措' },
  { word: '沧皇失措', suggest: '仓皇失措' },
  { word: '苍皇失措', suggest: '仓皇失措' },
  { word: '苍海桑田', suggest: '沧海桑田' },
  { word: '草管人命', suggest: '草菅人命' },
  { word: '草梅', suggest: '草莓' },
  { word: '沉缅', suggest: '沉湎' },
  { word: '惩前毙后', suggest: '惩前毖后' },
  { word: '粗旷', suggest: '粗犷' },
  { word: '大姆指', suggest: '大拇指' },
  { word: '打腊', suggest: '打蜡' },
  { word: '淡泊明智', suggest: '淡泊明志' },
  { word: '德高望众', suggest: '德高望重' },
  { word: '吊以轻心', suggest: '掉以轻心' },
  { word: '顶礼莫拜', suggest: '顶礼膜拜' },
  { word: '对薄公堂', suggest: '对簿公堂' },
  { word: '蜂涌而至', suggest: '蜂拥而至' },
  { word: '浮想连篇', suggest: '浮想联翩' },
  { word: '浮想连翩', suggest: '浮想联翩' },
  { word: '浮燥', suggest: '浮躁' },
  { word: '幅射', suggest: '辐射' },
  { word: '腹员辽阔', suggest: '幅员辽阔' },
  { word: '釜底抽新', suggest: '釜底抽薪' },
  { word: '各抒已见', suggest: '各抒己见' },
  { word: '孤注一志', suggest: '孤注一掷' },
  { word: '鬼鬼祟崇', suggest: '鬼鬼祟祟' },
  { word: '诡计多段', suggest: '诡计多端' },
  { word: '寒喧', suggest: '寒暄' },
  { word: '和蔼可青', suggest: '和蔼可亲' },
  { word: '合盘托出', suggest: '和盘托出' },
  { word: '黄梁美梦', suggest: '黄粱美梦' },
  { word: '黄梁一梦', suggest: '黄粱一梦' },
  { word: '火中取立', suggest: '火中取栗' },
  { word: '急燥', suggest: '急躁' },
  { word: '既使', suggest: '即使' },
  { word: '家俱', suggest: '家具' },
  { word: '竭泽而鱼', suggest: '竭泽而渔' },
  { word: '戒骄戒燥', suggest: '戒骄戒躁' },
  { word: '金榜提名', suggest: '金榜题名' },
  { word: '痉孪', suggest: '痉挛' },
  { word: '鸠占雀巢', suggest: '鸠占鹊巢' },
  { word: '刻不容媛', suggest: '刻不容缓' },
  { word: '滥芋充数', suggest: '滥竽充数' },
  { word: '雷历风行', suggest: '雷厉风行' },
  { word: '流言非语', suggest: '流言蜚语' },
  { word: '略胜一畴', suggest: '略胜一筹' },
  { word: '绿草如荫', suggest: '绿草如茵' },
  { word: '脉博', suggest: '脉搏' },
  { word: '名不符实', suggest: '名不副实' },
  { word: '名列前矛', suggest: '名列前茅' },
  { word: '墨守陈规', suggest: '墨守成规' },
  { word: '默守成规', suggest: '墨守成规' },
  { word: '披星载月', suggest: '披星戴月' },
  { word: '破啼为笑', suggest: '破涕为笑' },
  { word: '凭心而论', suggest: '平心而论' },
  { word: '气势凶凶', suggest: '气势汹汹' },
  { word: '迁徒', suggest: '迁徙' },
  { word: '磬竹难书', suggest: '罄竹难书' },
  { word: '清睐', suggest: '青睐' },
  { word: '驱之若鹜', suggest: '趋之若鹜' },
  { word: '趋之若骛', suggest: '趋之若鹜' },
  { word: '惹事生非', suggest: '惹是生非' },
  { word: '如火如茶', suggest: '如火如荼' },
  { word: '杀费苦心', suggest: '煞费苦心' },
  { word: '声名狼籍', suggest: '声名狼藉' },
  { word: '世外桃园', suggest: '世外桃源' },
  { word: '肆无忌弹', suggest: '肆无忌惮' },
  { word: '随声附合', suggest: '随声附和' },
  { word: '膛目结舌', suggest: '瞠目结舌' },
  { word: '提纲携领', suggest: '提纲挈领' },
  { word: '挖墙角', suggest: '挖墙脚' },
  { word: '完壁归赵', suggest: '完璧归赵' },
  { word: '妄自非薄', suggest: '妄自菲薄' },
  { word: '委屈求全', suggest: '委曲求全' },
  { word: '无精打彩', suggest: '无精打采' },
  { word: '细水常流', suggest: '细水长流' },
  { word: '相题并论', suggest: '相提并论' },
  { word: '渲泄', suggest: '宣泄' },
  { word: '一促而就', suggest: '一蹴而就' },
  { word: '一诺千斤', suggest: '一诺千金' },
  { word: '一如即往', suggest: '一如既往' },
  { word: '饮鸩止喝', suggest: '饮鸩止渴' },
  { word: '英雄倍出', suggest: '英雄辈出' },
  { word: '尤刃有余', suggest: '游刃有余' },
  { word: '尤如', suggest: '犹如' },
  { word: '原形必露', suggest: '原形毕露' },
  { word: '燥音', suggest: '噪音' },
  { word: '仗义直言', suggest: '仗义执言' },
  { word: '针贬时弊', suggest: '针砭时弊' },
  { word: '震聋发聩', suggest: '振聋发聩' },
  { word: '重蹈复辙', suggest: '重蹈覆辙' },
  { word: '中流柢柱', suggest: '中流砥柱' },
  { word: '珠丝马迹', suggest: '蛛丝马迹' },
  { word: '做月子', suggest: '坐月子' },
]

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 把一行上下文里的命中词高亮出来（供 UI 使用，不改写原文；Aho-Corasick 单趟扫描） */
export function scanTypos(text: string, dict?: { word: string; suggest: string }[]): TypoHit[] {
  if (!text) return []
  const list = dict ?? BUILTIN_TYPOS
  if (list.length === 0) return []
  const words: string[] = []
  const seen = new Set<string>()
  for (const item of list) {
    if (!item.word || seen.has(item.word)) continue
    seen.add(item.word)
    words.push(item.word)
  }
  if (words.length === 0) return []
  const byWord = new Map<string, { count: number; firstIndex: number }>()
  for (const h of scanPatternCounts(text, words)) {
    byWord.set(h.pattern, { count: h.count, firstIndex: h.firstIndex })
  }
  if (byWord.size === 0) return []
  const hits: TypoHit[] = []
  for (const { word, suggest } of list) {
    if (!word) continue
    const found = byWord.get(word)
    if (!found) continue
    hits.push({
      word,
      suggest,
      count: found.count,
      context: contextSnippet(text, found.firstIndex, word.length),
    })
  }
  return hits
}

/**
 * 一次性替换全部命中词。
 *
 * 🔴 必须按**词长降序**替换：先替短词会让「短词包含于长词」的长词残留
 * （如先替「地」再找不到「的地得」）—— 与 `sensitiveWords.replaceHits` 同一条纪律。
 * 2026-09-17 审计：这里原先漏了排序，属两份实现漂移，已补齐。
 */
export function replaceTypos(text: string, hits: TypoHit[]): string {
  if (!text || hits.length === 0) return text
  const map = new Map<string, string>()
  for (const h of hits) {
    if (h.word && !map.has(h.word)) map.set(h.word, h.suggest)
  }
  if (map.size === 0) return text
  if (map.size === 1) {
    const [word, suggest] = map.entries().next().value as [string, string]
    return text.split(word).join(suggest)
  }
  const sorted = [...map.keys()].sort((a, b) => b.length - a.length)
  const re = new RegExp(sorted.map(escapeRegExp).join('|'), 'g')
  return text.replace(re, m => map.get(m) ?? m)
}
