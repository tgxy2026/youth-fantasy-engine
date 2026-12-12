/**
 * 章节外置附属数据（批注 / 废稿 / 节拍）的统一 `settingsKV` 读写底座（3.9.2 · B4 / C1）。
 *
 * 🔴 三条可靠性红线：
 *   ① 读失败必须向外抛出（由界面置为 `failed` 态并停用写入口），绝不返回空默认值导致覆盖原数据；
 *   ② 同一存储键强制串行化读-改-写，杜绝连点并发相互踩踏；
 *   ③ 全链路绑定 `projectId` 与可选 `OwnedOperation`，防止切项目/换账号迟到回执串写。
 */
import * as db from '@/lib/db'
import type { OwnedOperation } from '@/lib/storage/ownedOperation'

const keyChains = new Map<string, Promise<unknown>>()

export function runSerializedForKey<T>(key: string, task: () => Promise<T>): Promise<T> {
  const prev = keyChains.get(key) ?? Promise.resolve()
  const next = prev.then(task, task)
  const tail = next.then(() => undefined, () => undefined)
  keyChains.set(key, tail)
  void tail.finally(() => {
    if (keyChains.get(key) === tail) keyChains.delete(key)
  })
  return next
}

export async function readNormalizedChapterSetting<T>(
  projectId: string,
  key: string,
  normalize: (raw: unknown, projectId: string) => T,
  owner?: OwnedOperation,
): Promise<T> {
  if (owner) owner.assertCurrent()
  const raw = await db.getSettingFor<unknown>(projectId, key, null, owner)
  return normalize(raw, projectId)
}

export async function mutateChapterSetting<T>(
  projectId: string,
  key: string,
  normalize: (raw: unknown, projectId: string) => T,
  mutator: (current: T) => T,
  owner?: OwnedOperation,
): Promise<T> {
  return runSerializedForKey(`${projectId}:${key}`, async () => {
    if (owner) owner.assertCurrent()
    const raw = await db.getSettingFor<unknown>(projectId, key, null, owner)
    const current = normalize(raw, projectId)
    const next = mutator(current)
    if (owner) owner.assertCurrent()
    await db.setSettingFor(projectId, key, next, owner)
    return next
  })
}
