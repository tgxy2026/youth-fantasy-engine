/**
 * 行级 Diff 分块聚类与按块选择性合成（3.9.2 · Phase C3）。
 *
 * 复用 `textDiff.ts` 的 `diffLines` 输出，将连续的 `add` / `del` 行聚合成独立可勾选的
 * `DiffHunk`，并保证全选 === `after`、全不选 === `before`。
 */
import { diffLines, type DiffLine } from '@/lib/editor/textDiff'

export type DiffSegment =
  | { kind: 'same'; lines: string[] }
  | { kind: 'hunk'; hunk: DiffHunk }

export interface DiffHunk {
  id: string
  index: number
  delLines: string[]
  addLines: string[]
}

export interface HunkedDiff {
  segments: DiffSegment[]
  hunks: DiffHunk[]
}

export function buildDiffHunks(before: string, after: string): HunkedDiff {
  const lines: DiffLine[] = diffLines(before, after)
  const segments: DiffSegment[] = []
  const hunks: DiffHunk[] = []

  let sameBuf: string[] = []
  let delBuf: string[] = []
  let addBuf: string[] = []

  const flushSame = () => {
    if (sameBuf.length === 0) return
    segments.push({ kind: 'same', lines: sameBuf })
    sameBuf = []
  }

  const flushHunk = () => {
    if (delBuf.length === 0 && addBuf.length === 0) return
    const hunk: DiffHunk = {
      id: `hunk-${hunks.length + 1}`,
      index: hunks.length + 1,
      delLines: delBuf,
      addLines: addBuf,
    }
    hunks.push(hunk)
    segments.push({ kind: 'hunk', hunk })
    delBuf = []
    addBuf = []
  }

  for (const line of lines) {
    if (line.kind === 'same') {
      flushHunk()
      sameBuf.push(line.text)
    } else if (line.kind === 'del') {
      flushSame()
      delBuf.push(line.text)
    } else {
      flushSame()
      addBuf.push(line.text)
    }
  }
  flushHunk()
  flushSame()

  return { segments, hunks }
}

/**
 * 按选中的 `acceptedIds` 合成最终文本：
 * - 选中某块 → 写入该块 `addLines`；
 * - 未选中某块 → 保留该块 `delLines`。
 */
export function applySelectedHunks(
  segments: readonly DiffSegment[],
  acceptedIds: ReadonlySet<string>,
): string {
  const out: string[] = []
  for (const seg of segments) {
    if (seg.kind === 'same') {
      out.push(...seg.lines)
    } else {
      const picked = acceptedIds.has(seg.hunk.id)
      out.push(...(picked ? seg.hunk.addLines : seg.hunk.delLines))
    }
  }
  return out.join('\n')
}
