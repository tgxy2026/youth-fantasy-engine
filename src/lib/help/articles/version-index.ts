// 版本变化篇的聚合出口（2026-11-26 · 3.7.4）
//
// 🔴 为什么要有这个文件：版本变化内容按「一版一文件」拆（`version.ts` 已接近纯字面量
//    200 行闸，再加就超），而**消费方有两处、口径必须一致**：
//      · `registry.ts` → 拼进 HELP_ARTICLES，手册能搜到；
//      · `AboutPage.tsx` → 「近期版本更新说明」弹窗按这个顺序倒序展示。
//    两处各自去拼 `version.ts` + `version-373.ts` + `version-374.ts` 迟早漏一个
//    （3.7.3 当时就是在两处消费方之间差点脱节），所以统一从这里出口，以后加新版只改这一处。
import type { HelpArticle } from '@/lib/help/types'
import { VERSION_ARTICLES } from '@/lib/help/articles/version'
import { VERSION_374_ARTICLES } from '@/lib/help/articles/version-374'
import { VERSION_375_ARTICLES } from '@/lib/help/articles/version-375'
import { VERSION_376_ARTICLES } from '@/lib/help/articles/version-376'
import { VERSION_380_ARTICLES } from '@/lib/help/articles/version-380'
import { VERSION_381_ARTICLES } from '@/lib/help/articles/version-381'
import { VERSION_382_ARTICLES } from '@/lib/help/articles/version-382'
import { VERSION_383_ARTICLES } from '@/lib/help/articles/version-383'
import { VERSION_384_ARTICLES } from '@/lib/help/articles/version-384'
import { VERSION_385_ARTICLES } from '@/lib/help/articles/version-385'
import { VERSION_390_ARTICLES } from '@/lib/help/articles/version-390'
import { VERSION_391_ARTICLES } from '@/lib/help/articles/version-391'
import { VERSION_392_ARTICLES } from '@/lib/help/articles/version-392'
import { VERSION_393_ARTICLES } from '@/lib/help/articles/version-393'
import { VERSION_394_ARTICLES } from '@/lib/help/articles/version-394'
import { VERSION_395_ARTICLES } from '@/lib/help/articles/version-395'
import { VERSION_400_ARTICLES } from '@/lib/help/articles/version-400'
import { VERSION_401_ARTICLES } from '@/lib/help/articles/version-401'
import { VERSION_402_ARTICLES } from '@/lib/help/articles/version-402'
import { VERSION_403_ARTICLES } from '@/lib/help/articles/version-403'
import { VERSION_404_ARTICLES } from '@/lib/help/articles/version-404'
import { VERSION_405_ARTICLES } from '@/lib/help/articles/version-405'
import { VERSION_406_ARTICLES } from '@/lib/help/articles/version-406'
import { VERSION_410_ARTICLES } from '@/lib/help/articles/version-410'
import { VERSION_411_ARTICLES } from '@/lib/help/articles/version-411'
import { VERSION_412_ARTICLES } from '@/lib/help/articles/version-412'
import { VERSION_413_ARTICLES } from '@/lib/help/articles/version-413'
import { VERSION_414_ARTICLES } from '@/lib/help/articles/version-414'
import { VERSION_415_ARTICLES } from '@/lib/help/articles/version-415'
import { VERSION_416_ARTICLES } from '@/lib/help/articles/version-416'
import { VERSION_417_ARTICLES } from '@/lib/help/articles/version-417'
import { VERSION_418_ARTICLES } from '@/lib/help/articles/version-418'

/**
 * 全部版本变化篇（按版本号升序）。
 *
 * `VERSION_ARTICLES` 内部已含 `VERSION_373_ARTICLES`（version.ts 末尾拼接），
 * 这里不再重复列 3.7.3，在其后追加 3.7.4、3.7.5、3.7.6、3.8.0、3.8.1、3.8.2、3.8.3、3.8.4、3.8.5、3.9.0。
 */
export const ALL_VERSION_NOTES: HelpArticle[] = ([
  ...VERSION_ARTICLES,
  ...VERSION_374_ARTICLES,
  ...VERSION_375_ARTICLES,
  ...VERSION_376_ARTICLES,
  ...VERSION_380_ARTICLES,
  ...VERSION_381_ARTICLES,
  ...VERSION_382_ARTICLES,
  ...VERSION_383_ARTICLES,
  ...VERSION_384_ARTICLES,
  ...VERSION_385_ARTICLES,
  ...VERSION_390_ARTICLES,
  ...VERSION_391_ARTICLES,
  ...VERSION_392_ARTICLES,
  ...VERSION_393_ARTICLES,
  ...VERSION_394_ARTICLES,
  ...VERSION_395_ARTICLES,
  ...VERSION_400_ARTICLES,
  ...VERSION_401_ARTICLES,
  ...VERSION_402_ARTICLES,
  ...VERSION_403_ARTICLES,
  ...VERSION_404_ARTICLES,
  ...VERSION_405_ARTICLES,
  ...VERSION_406_ARTICLES,
  ...VERSION_410_ARTICLES,
  ...VERSION_411_ARTICLES,
  ...VERSION_412_ARTICLES,
  ...VERSION_413_ARTICLES,
  ...VERSION_414_ARTICLES,
  ...VERSION_415_ARTICLES,
  ...VERSION_416_ARTICLES,
  ...VERSION_417_ARTICLES,
  ...VERSION_418_ARTICLES,
] as HelpArticle[]).map(a => ({ ...a, group: '更新日志' as const, tabIds: a.tabIds.filter(id => id !== 'guide') }))
