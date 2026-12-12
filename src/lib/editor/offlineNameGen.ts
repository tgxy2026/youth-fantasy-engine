/**
 * 零依赖离线随手取名生成器（3.9.2 · Phase C4）。
 * 支持玄幻 / 都市 / 西幻三题材，支持人名、地点、宗门势力、功法道具四类，自动避开已有实体重名。
 */
import { NAME_GENRE_DATA, type NameCategory, type NameGenre } from '@/data/namePool'

function pickRandom<T>(arr: readonly T[], rng: () => number): T {
  return arr[Math.floor(rng() * arr.length)]
}

export function generateOfflineNames(opts: {
  genre: NameGenre
  category: NameCategory
  count?: number
  existingNames?: ReadonlySet<string>
  rng?: () => number
}): string[] {
  const count = Math.max(1, Math.min(20, opts.count ?? 6))
  const pool = NAME_GENRE_DATA[opts.genre]
  const rng = opts.rng ?? Math.random
  const taken = opts.existingNames ?? new Set<string>()
  const out: string[] = []
  const seen = new Set<string>()

  let attempts = 0
  const maxAttempts = count * 18
  while (out.length < count && attempts < maxAttempts) {
    attempts++
    let candidate = ''
    if (opts.category === 'person') {
      const surname = pickRandom(pool.surnames, rng)
      const given = rng() < 0.5 ? pickRandom(pool.givenMale, rng) : pickRandom(pool.givenFemale, rng)
      candidate = opts.genre === 'western' ? `${given}·${surname}` : `${surname}${given}`
    } else if (opts.category === 'place') {
      candidate = `${pickRandom(pool.placeHead, rng)}${pickRandom(pool.placeTail, rng)}`
    } else if (opts.category === 'sectOrOrg') {
      candidate = `${pickRandom(pool.orgHead, rng)}${pickRandom(pool.orgTail, rng)}`
    } else {
      candidate = `${pickRandom(pool.skillHead, rng)}${pickRandom(pool.skillTail, rng)}`
    }

    if (!candidate || seen.has(candidate) || taken.has(candidate)) continue
    seen.add(candidate)
    out.push(candidate)
  }
  return out
}
